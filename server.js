// world-tracker — a live global markets dashboard.
// Zero dependencies: Node 22+ ships fetch, WebSocket, and everything else this needs.
//
//   ingestion workers -> tiered readings -> resolver -> SSE fan-out -> browser
//
// Every source is free and needs no API key:
//   Binance   crypto spot                                     websocket, real-time
//   Yahoo     indices, FX, commodities, benchmark yields       polled, ~15min delayed
//   FRED      index closes, curve, credit spreads, policy       polled, daily
//   ECB       official FX fixings (via frankfurter.dev)         polled, daily
//   GDELT     worldwide news wire                               polled
//
// Yahoo rate-limits aggressively and is treated as an optional upgrade layer, never
// a dependency: each instrument resolves to the best tier that currently has data,
// and the UI labels which one it used.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INSTRUMENTS, BY_ID, YAHOO_SET, FRED_SET, ECB_SET, BINANCE_SET, METALS_SET,
  MACRO, CURVE, TIER,
} from './instruments.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 7373;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36';

const SPARK_POINTS = 60;
const YAHOO_MAX_AGE = 6 * 3600_000; // beyond this, an intraday print is not "intraday"

// ---------------------------------------------------------------- state

// readings[instrumentId][sourceName] = { price, prevClose, change, changePct, spark, asOf, ts }
const readings = Object.fromEntries(INSTRUMENTS.map((i) => [i.id, {}]));

const state = {
  macro: {},
  curve: null,
  news: [],
  sources: {},
};

const clients = new Set();

function broadcast(event, payload) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try { res.write(frame); } catch { clients.delete(res); }
  }
}

function markSource(name, ok, detail = '') {
  state.sources[name] = { ...(state.sources[name] || {}), ok, detail, [ok ? 'lastOk' : 'lastErr']: Date.now() };
  broadcast('sources', state.sources);
}

// ---------------------------------------------------------------- resolver

// Pick the best available reading for an instrument: lowest tier number wins, except
// that a stale intraday print loses to a fresh official close.
function resolve(id) {
  const def = BY_ID[id];
  const bySource = readings[id];
  const candidates = Object.entries(bySource)
    .filter(([, r]) => r && Number.isFinite(r.price))
    .filter(([name, r]) => !(name === 'yahoo' && Date.now() - r.ts > YAHOO_MAX_AGE))
    .sort((a, b) => TIER[a[0]] - TIER[b[0]]);

  if (!candidates.length) return null;
  const [source, r] = candidates[0];
  return { ...def, ...r, source, tier: TIER[source] };
}

// The client tracks its own previous price to decide the tick flash, so this only
// needs to ship whatever currently resolves.
function publish(ids) {
  const out = ids.map(resolve).filter(Boolean);
  if (out.length) broadcast('quotes', out);
  return out;
}

function allQuotes() {
  const out = {};
  for (const i of INSTRUMENTS) {
    const q = resolve(i.id);
    if (q) out[i.id] = q;
    else out[i.id] = { ...i, price: null, source: null }; // render an empty tile, not a hole
  }
  return out;
}

// ---------------------------------------------------------------- fetch helpers

// Retry transient network faults (timeouts, resets) but never an HTTP status — a 429
// means back off, and retrying it immediately only digs the hole deeper.
async function withRetry(fn, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (err.status) throw err;
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function request(url, timeout, as) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json,text/plain,*/*' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return as === 'json' ? res.json() : res.text();
}

const getJSON = (url, timeout = 20000) => withRetry(() => request(url, timeout, 'json'));
const getText = (url, timeout = 20000) => withRetry(() => request(url, timeout, 'text'));

// fetch() hard-codes a 10s connect timeout that AbortSignal.timeout cannot extend, and
// GDELT routinely needs ~20s to answer. This path lets slow hosts have the time they need.
function slowGetJSON(url, timeout = 45000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': UA, accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          const err = new Error(`HTTP ${res.statusCode}`);
          err.status = res.statusCode;
          return reject(err);
        }
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('bad JSON')); }
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error(`timeout after ${timeout}ms`)));
    req.on('error', reject);
  });
}

function downsample(arr, n = SPARK_POINTS) {
  const clean = arr.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (clean.length <= n) return clean;
  const step = clean.length / n;
  const out = [];
  for (let i = 0; i < n; i++) out.push(clean[Math.floor(i * step)]);
  out[out.length - 1] = clean[clean.length - 1];
  return out;
}

// Run tasks with bounded concurrency so we stay a polite client.
async function pool(items, limit, worker) {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      try { await worker(item); } catch (err) { console.error('[pool]', err.message); }
    }
  });
  await Promise.all(runners);
}

// ---------------------------------------------------------------- Yahoo (tier 2)

let yahooDelay = 60_000;
let yahooNextAt = 0;
let yahooHost = 0;

async function pollYahoo() {
  const symbols = YAHOO_SET.map((d) => encodeURIComponent(d.yahoo)).join(',');
  const host = ['query1', 'query2'][yahooHost % 2];
  const url = `https://${host}.finance.yahoo.com/v8/finance/spark?symbols=${symbols}&range=1d&interval=5m`;

  try {
    const data = await getJSON(url);
    const touched = [];
    for (const def of YAHOO_SET) {
      const raw = data[def.yahoo];
      if (!raw || !Array.isArray(raw.close)) continue;
      const closes = raw.close.filter((v) => typeof v === 'number');
      const price = closes[closes.length - 1];
      if (!Number.isFinite(price)) continue;

      const prev = raw.chartPreviousClose ?? raw.previousClose ?? closes[0];
      readings[def.id].yahoo = {
        price,
        prevClose: prev,
        change: Number.isFinite(prev) ? price - prev : null,
        changePct: Number.isFinite(prev) && prev !== 0 ? ((price - prev) / prev) * 100 : null,
        spark: downsample(raw.close),
        asOf: null,
        ts: Date.now(),
      };
      touched.push(def.id);
    }
    publish(touched);
    yahooDelay = 60_000;
    markSource('yahoo', true, `${touched.length} intraday instruments`);
  } catch (err) {
    // 429 is the normal failure here. Back off hard and let the daily tiers carry the board.
    yahooHost++;
    yahooDelay = Math.min(yahooDelay * 2, 30 * 60_000);
    const why = err.status === 429 ? 'rate-limited' : err.message;
    markSource('yahoo', false, `${why} · retry in ${Math.round(yahooDelay / 1000)}s`);
    console.error('[yahoo]', why);
  } finally {
    yahooNextAt = Date.now() + yahooDelay;
  }
}

// ---------------------------------------------------------------- FRED (tier 3)

async function fredSeries(id) {
  const csv = await getText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`);
  const out = [];
  for (const line of csv.trim().split('\n').slice(1)) {
    const [date, cell] = line.split(',');
    // FRED marks market holidays with "." or an empty cell. Number("") is 0, not NaN,
    // so an empty cell would otherwise plot as a genuine crash to zero.
    const raw = (cell ?? '').trim();
    if (!raw || raw === '.') continue;
    const v = Number(raw);
    if (Number.isFinite(v)) out.push({ date: date.trim(), value: v });
  }
  return out;
}

function toReading(obs, { window = 90 } = {}) {
  const last = obs[obs.length - 1];
  const prior = obs[obs.length - 2];
  return {
    price: last.value,
    prevClose: prior?.value ?? null,
    change: prior ? last.value - prior.value : null,
    changePct: prior && prior.value !== 0
      ? ((last.value - prior.value) / Math.abs(prior.value)) * 100 : null,
    spark: downsample(obs.slice(-window).map((o) => o.value)),
    asOf: last.date,
    ts: Date.now(),
  };
}

async function pollFred() {
  const touched = [];
  let ok = 0;

  await pool(FRED_SET, 3, async (def) => {
    const obs = await fredSeries(def.fred);
    if (!obs.length) return;
    readings[def.id].fred = toReading(obs);
    touched.push(def.id);
    ok++;
  });

  publish(touched);
  markSource('fred', ok > 0, `${ok}/${FRED_SET.length} instrument series`);
}

async function pollMacro() {
  const updated = [];
  await pool(MACRO, 3, async (def) => {
    const obs = await fredSeries(def.series);
    if (!obs.length) return;
    state.macro[def.id] = { ...def, ...toReading(obs, { window: 260 }), source: 'fred' };
    updated.push(state.macro[def.id]);
  });
  if (updated.length) broadcast('macro', updated);
  markSource('macro', updated.length > 0, `${updated.length}/${MACRO.length} series`);
}

async function pollCurve() {
  const points = [];
  let asOf = null;

  await pool(CURVE, 3, async (p) => {
    const obs = await fredSeries(p.series);
    if (!obs.length) return;
    const last = obs[obs.length - 1];
    const monthAgo = obs[Math.max(0, obs.length - 22)];
    points.push({ label: p.label, years: p.years, yield: last.value, prior: monthAgo?.value ?? null });
    if (!asOf || last.date > asOf) asOf = last.date;
  });

  if (points.length >= 3) {
    points.sort((a, b) => a.years - b.years);
    state.curve = { asOf, points };
    broadcast('curve', state.curve);
    markSource('curve', true, `${points.length} tenors @ ${asOf}`);
  } else {
    markSource('curve', false, 'insufficient tenors');
  }
}

// ---------------------------------------------------------------- ECB FX (tier 3)

async function pollECB() {
  const symbols = [...new Set(ECB_SET.map((d) => d.ecb))].join(',');
  const start = new Date(Date.now() - 120 * 86400_000).toISOString().slice(0, 10);
  try {
    // 120 days across six currencies is a chunky response; give it room.
    const data = await getJSON(`https://api.frankfurter.dev/v1/${start}..?base=USD&symbols=${symbols}`, 30000);
    const dates = Object.keys(data.rates || {}).sort();
    if (!dates.length) throw new Error('empty series');

    const touched = [];
    for (const def of ECB_SET) {
      const series = dates
        .map((d) => data.rates[d]?.[def.ecb])
        .filter(Number.isFinite)
        .map((v) => (def.invertEcb ? 1 / v : v));
      if (series.length < 2) continue;

      const obs = series.map((value, i) => ({ date: dates[i], value }));
      readings[def.id].ecb = { ...toReading(obs, { window: 120 }), asOf: dates[dates.length - 1] };
      touched.push(def.id);
    }
    publish(touched);
    markSource('ecb', touched.length > 0, `${touched.length} pairs @ ${dates[dates.length - 1]}`);
  } catch (err) {
    markSource('ecb', false, err.message);
    console.error('[ecb]', err.message);
  }
}

// ---------------------------------------------------------------- Binance (tier 1)

let binanceWS = null;
let binanceBackoff = 1000;

async function seedCrypto() {
  await pool(BINANCE_SET, 2, async (def) => {
    const kl = await getJSON(
      `https://api.binance.com/api/v3/klines?symbol=${def.binance.toUpperCase()}&interval=5m&limit=${SPARK_POINTS}`
    );
    const closes = kl.map((k) => Number(k[4])).filter(Number.isFinite);
    if (!closes.length) return;
    readings[def.id].binance = {
      price: closes[closes.length - 1],
      prevClose: closes[0],
      change: closes[closes.length - 1] - closes[0],
      changePct: ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100,
      spark: closes,
      ts: Date.now(),
    };
  });
  publish(BINANCE_SET.map((d) => d.id));
}

function connectBinance() {
  const streams = BINANCE_SET.map((d) => `${d.binance}@ticker`).join('/');
  const ws = new WebSocket(`wss://stream.binance.com:9443/stream?streams=${streams}`);
  binanceWS = ws;

  ws.addEventListener('open', () => {
    binanceBackoff = 1000;
    markSource('binance', true, 'websocket connected');
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    const d = msg?.data;
    if (!d?.s) return;

    const def = BINANCE_SET.find((c) => c.binance.toUpperCase() === d.s);
    if (!def) return;

    const price = Number(d.c);
    if (!Number.isFinite(price)) return;

    const prevR = readings[def.id].binance || {};
    const spark = prevR.spark ? [...prevR.spark] : [];
    // Append to the sparkline at most twice a minute so it stays a chart, not a firehose.
    const rollSpark = !prevR.lastSpark || Date.now() - prevR.lastSpark > 30_000;
    if (rollSpark) {
      spark.push(price);
      if (spark.length > SPARK_POINTS) spark.shift();
    }

    readings[def.id].binance = {
      price,
      prevClose: Number(d.o),
      change: price - Number(d.o),
      changePct: Number(d.P),
      high: Number(d.h),
      low: Number(d.l),
      spark,
      lastSpark: rollSpark ? Date.now() : prevR.lastSpark,
      ts: Date.now(),
    };
    publish([def.id]);
  });

  const retry = () => {
    if (binanceWS !== ws) return;
    markSource('binance', false, 'reconnecting');
    setTimeout(connectBinance, binanceBackoff);
    binanceBackoff = Math.min(binanceBackoff * 2, 60_000);
  };
  ws.addEventListener('close', retry);
  ws.addEventListener('error', () => { try { ws.close(); } catch { /* already closing */ } });
}

// ---------------------------------------------------------------- metals (tier 1)

// gold-api.com serves live spot for the precious metals and copper, one symbol per
// request, with no history — so sparklines here accumulate over the session.
async function pollMetals() {
  let ok = 0;
  const touched = [];

  await pool(METALS_SET, 2, async (def) => {
    const d = await getJSON(`https://api.gold-api.com/price/${def.metals}`, 12000);
    const price = Number(d?.price);
    if (!Number.isFinite(price)) return;

    const prevR = readings[def.id].metals || {};
    // First reading of the session becomes the baseline the day's change is measured from.
    const base = Number.isFinite(prevR.prevClose) ? prevR.prevClose : price;
    const spark = prevR.spark ? [...prevR.spark] : [];
    spark.push(price);
    if (spark.length > SPARK_POINTS) spark.shift();

    readings[def.id].metals = {
      price,
      prevClose: base,
      change: price - base,
      changePct: base !== 0 ? ((price - base) / base) * 100 : null,
      spark,
      sessionBased: true, // change is vs. first tick seen, not yesterday's close
      ts: Date.now(),
    };
    touched.push(def.id);
    ok++;
  });

  publish(touched);
  markSource('metals', ok > 0, `${ok}/${METALS_SET.length} spot prices`);
}

// ---------------------------------------------------------------- GDELT wire

const WIRE_QUERY =
  '(central bank OR inflation OR "interest rates" OR recession OR sanctions OR OPEC OR tariff OR "stock market")';

// GDELT asks for no more than one request every 5 seconds and answers 429 if pushed.
const NEWS_CADENCE = 15 * 60_000;
let newsDelay = NEWS_CADENCE;
let newsFailures = 0;
let newsNextAt = 0;

async function pollNews() {
  try {
    const url = 'https://api.gdeltproject.org/api/v2/doc/doc?query=' +
      encodeURIComponent(`${WIRE_QUERY} sourcelang:english`) +
      '&mode=ArtList&maxrecords=40&format=json&sort=datedesc';
    const data = await slowGetJSON(url);

    const seen = new Set();
    const items = (data.articles || [])
      .filter((a) => {
        const key = a.title?.trim().toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 25)
      .map((a) => ({
        title: a.title,
        url: a.url,
        domain: a.domain,
        country: a.sourcecountry,
        seen: parseGdeltDate(a.seendate),
      }));

    if (items.length) {
      state.news = items;
      broadcast('news', items);
      newsFailures = 0;
      newsDelay = NEWS_CADENCE;
      markSource('gdelt', true, `${items.length} headlines`);
    }
  } catch (err) {
    // Retry sooner than the normal cadence, then climb if the failures persist.
    newsFailures++;
    newsDelay = Math.min(120_000 * 2 ** (newsFailures - 1), 30 * 60_000);
    const why = err.status === 429 ? 'rate-limited' : err.message;
    markSource('gdelt', false, `${why} · retry in ${Math.round(newsDelay / 60_000)}m`);
    console.error('[gdelt]', why);
  } finally {
    newsNextAt = Date.now() + newsDelay;
  }
}

// GDELT stamps look like 20260811T191500Z
function parseGdeltDate(s) {
  if (!s || s.length < 15) return null;
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

// ---------------------------------------------------------------- HTTP

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function snapshot() {
  return {
    quotes: allQuotes(),
    macro: state.macro,
    curve: state.curve,
    news: state.news,
    sources: state.sources,
    now: Date.now(),
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/api/snapshot') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(snapshot()));
    return;
  }

  if (url.pathname === '/api/stream') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);

    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* cleaned up on close */ }
    }, 20_000);

    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  const file = url.pathname === '/' ? '/index.html' : url.pathname;
  const full = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
  fs.readFile(full, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(buf);
  });
});

// ---------------------------------------------------------------- boot

const guard = (fn) => () => Promise.resolve(fn()).catch((e) => console.error('[poller]', e.message));

server.listen(PORT, () => {
  console.log(`\n  world-tracker -> http://localhost:${PORT}\n`);

  // Daily tiers first: they always work, so the board is populated within seconds.
  guard(pollFred)();
  guard(pollECB)();
  guard(pollMacro)();
  guard(pollCurve)();
  guard(pollMetals)();
  // pollNews and pollYahoo are left to the self-scheduling loop below; calling them
  // here too would fire each twice within 5s and trip the rate limiters immediately.
  seedCrypto().then(connectBinance).catch((e) => console.error('[binance]', e.message));

  setInterval(guard(pollFred), 30 * 60_000);
  setInterval(guard(pollECB), 60 * 60_000);
  setInterval(guard(pollMacro), 30 * 60_000);
  setInterval(guard(pollCurve), 60 * 60_000);
  setInterval(guard(pollMetals), 60_000);

  // Yahoo and GDELT self-schedule so each can back off on its own clock after a 429.
  setInterval(() => {
    if (Date.now() >= yahooNextAt) guard(pollYahoo)();
    if (Date.now() >= newsNextAt) guard(pollNews)();
  }, 5_000);
});

process.on('SIGINT', () => {
  try { binanceWS?.close(); } catch { /* noop */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
});
