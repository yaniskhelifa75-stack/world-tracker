// Client: subscribes to the SSE stream and renders tiles, the curve, and the wire.

const tiles = new Map(); // instrument id -> cached DOM refs

// ------------------------------------------------------------ formatting

function fmtNum(v, dp = 2) {
  if (!Number.isFinite(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

function fmtChange(q) {
  if (!Number.isFinite(q.changePct)) return { text: '—', cls: 'flat', abs: '' };
  const sign = q.changePct > 0 ? '+' : '';
  // A yield or a spread moves in basis points; everything else in its own units.
  const abs = Number.isFinite(q.change)
    ? (q.unit === '%'
        ? `${q.change > 0 ? '+' : ''}${(q.change * 100).toFixed(0)}bp`
        : `${q.change > 0 ? '+' : ''}${fmtNum(q.change, q.dp ?? 2)}`)
    : '';
  return {
    text: `${sign}${q.changePct.toFixed(2)}%`,
    cls: q.changePct > 0 ? 'up' : q.changePct < 0 ? 'down' : 'flat',
    abs,
  };
}

// The badge is the honest part of the dashboard: it says how good this number is.
function provenance(q) {
  switch (q.source) {
    case 'binance': return { text: 'LIVE', cls: 'live', title: 'Binance websocket, real-time' };
    case 'metals':  return { text: 'SPOT', cls: 'live',
                             title: 'gold-api.com live spot · change is measured from the first tick of this session' };
    case 'yahoo':   return { text: 'DLY', cls: 'delayed', title: 'Yahoo Finance, ~15 minutes delayed' };
    case 'fred':    return { text: q.asOf?.slice(5) || 'EOD', cls: 'eod', title: `FRED official close, ${q.asOf}` };
    case 'ecb':     return { text: q.asOf?.slice(5) || 'ECB', cls: 'eod', title: `ECB daily fixing, ${q.asOf}` };
    default:        return { text: 'n/a', cls: 'none', title: 'No source currently available' };
  }
}

function sparkPath(values, w = 170, h = 26) {
  const v = (values || []).filter(Number.isFinite);
  if (v.length < 2) return null;
  const min = Math.min(...v);
  const max = Math.max(...v);
  const span = max - min || 1;
  const pad = 2;
  return v.map((val, i) => {
    const x = (i / (v.length - 1)) * w;
    const y = h - pad - ((val - min) / span) * (h - pad * 2);
    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}

// ------------------------------------------------------------ tiles

function tileFor(q, container) {
  let t = tiles.get(q.id);
  if (t) {
    if (t.el.parentElement !== container) container.appendChild(t.el);
    return t;
  }

  const el = document.createElement('div');
  el.className = 'tile';
  el.innerHTML = `
    <div class="head">
      <span class="label"></span>
      <span class="badge"></span>
    </div>
    <div class="price">—</div>
    <div class="chg"><span class="pct"></span><span class="abs"></span></div>
    <svg class="spark" viewBox="0 0 170 26" preserveAspectRatio="none">
      <path fill="none" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"></path>
    </svg>`;
  container.appendChild(el);

  t = {
    el,
    price: null,
    label: el.querySelector('.label'),
    badge: el.querySelector('.badge'),
    priceEl: el.querySelector('.price'),
    pct: el.querySelector('.pct'),
    abs: el.querySelector('.abs'),
    path: el.querySelector('.spark path'),
  };
  tiles.set(q.id, t);
  return t;
}

function renderQuote(q, forcedHost) {
  const container = forcedHost ||
    document.querySelector(`.grid[data-group="${q.group}"]`);
  if (!container) return;

  const t = tileFor(q, container);
  t.label.textContent = q.label;

  const prov = provenance(q);
  t.badge.textContent = prov.text;
  t.badge.className = `badge ${prov.cls}`;
  t.badge.title = prov.title;

  if (!Number.isFinite(q.price)) {
    t.el.classList.add('empty');
    t.priceEl.textContent = 'no data';
    t.pct.textContent = '';
    t.abs.textContent = '';
    return;
  }
  t.el.classList.remove('empty');

  const chg = fmtChange(q);
  const prefix = q.unit === '$' ? '$' : '';
  const suffix = q.unit === '%' ? '%' : '';
  t.priceEl.textContent = `${prefix}${fmtNum(q.price, q.dp ?? 2)}${suffix}`;

  // A widening credit spread or a spiking VIX is risk-off — colour it like a fall.
  const dirCls = q.invert
    ? (chg.cls === 'up' ? 'down' : chg.cls === 'down' ? 'up' : 'flat')
    : chg.cls;

  t.pct.className = `pct ${dirCls}`;
  t.pct.textContent = chg.text;
  t.abs.textContent = chg.abs;

  const d = sparkPath(q.spark);
  if (d) {
    t.path.setAttribute('d', d);
    t.path.setAttribute('stroke', `var(--${dirCls === 'up' ? 'up' : dirCls === 'down' ? 'down' : 'dim'})`);
  }

  if (Number.isFinite(t.price) && q.price !== t.price) {
    const cls = q.price > t.price ? 'flash-up' : 'flash-down';
    t.el.classList.add(cls);
    clearTimeout(t.timer);
    t.timer = setTimeout(() => t.el.classList.remove('flash-up', 'flash-down'), 450);
  }
  t.price = q.price;
}

const renderMacro = (list) => {
  const host = document.getElementById('macro');
  for (const m of list) renderQuote(m, host);
};

// ------------------------------------------------------------ yield curve

function renderCurve(curve) {
  if (!curve?.points?.length) return;
  document.getElementById('curve-asof').textContent = `as of ${curve.asOf}`;

  const W = 720, H = 230;
  const m = { t: 14, r: 16, b: 26, l: 42 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;

  const pts = curve.points.filter((p) => Number.isFinite(p.yield));
  const all = pts.flatMap((p) => [p.yield, p.prior]).filter(Number.isFinite);
  const lo = Math.floor(Math.min(...all) * 4) / 4 - 0.1;
  const hi = Math.ceil(Math.max(...all) * 4) / 4 + 0.1;

  // Log scale on tenor, so the short end isn't crushed against the axis.
  const xs = (years) => {
    const a = Math.log(1 / 12), b = Math.log(30);
    return m.l + ((Math.log(years) - a) / (b - a)) * iw;
  };
  const ys = (y) => m.t + ih - ((y - lo) / (hi - lo)) * ih;

  const line = (key) => pts
    .filter((p) => Number.isFinite(p[key]))
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xs(p.years).toFixed(1)},${ys(p[key]).toFixed(1)}`)
    .join(' ');

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const val = lo + ((hi - lo) / 4) * i;
    grid += `<line class="curve-grid" x1="${m.l}" y1="${ys(val).toFixed(1)}" x2="${W - m.r}" y2="${ys(val).toFixed(1)}"/>
             <text class="curve-label" x="${m.l - 6}" y="${(ys(val) + 3).toFixed(1)}" text-anchor="end">${val.toFixed(2)}</text>`;
  }

  document.getElementById('curve').innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      ${grid}
      <path class="curve-prior" d="${line('prior')}"/>
      <path class="curve-line" d="${line('yield')}"/>
      ${pts.map((p) => `
        <circle class="curve-pt" cx="${xs(p.years).toFixed(1)}" cy="${ys(p.yield).toFixed(1)}" r="2.5">
          <title>${p.label}: ${p.yield.toFixed(2)}%</title>
        </circle>
        <text class="curve-label" x="${xs(p.years).toFixed(1)}" y="${H - 8}" text-anchor="middle">${p.label}</text>`).join('')}
    </svg>`;
}

// ------------------------------------------------------------ wire

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeUrl(u) {
  try {
    const parsed = new URL(u);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '#';
  } catch { return '#'; }
}

function renderNews(items) {
  document.getElementById('wire').innerHTML = items.map((n) => {
    const t = n.seen
      ? new Date(n.seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '—';
    return `<li>
      <span class="time">${t}</span>
      <span class="src">${escapeHtml(n.domain || '')}</span>
      <a href="${escapeHtml(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.title)}</a>
    </li>`;
  }).join('');
}

// ------------------------------------------------------------ status bar

function renderSources(sources) {
  document.getElementById('sources').innerHTML = Object.entries(sources)
    .map(([name, s]) => `<span class="src ${s.ok ? 'ok' : 'bad'}" title="${escapeHtml(s.detail || '')}">
        <i></i>${escapeHtml(name)}
      </span>`).join('');
}

const MARKETS = [
  { city: 'NEW YORK',  tz: 'America/New_York', open: 570, close: 960 },
  { city: 'LONDON',    tz: 'Europe/London',    open: 480, close: 990 },
  { city: 'FRANKFURT', tz: 'Europe/Berlin',    open: 540, close: 1050 },
  { city: 'TOKYO',     tz: 'Asia/Tokyo',       open: 540, close: 900 },
  { city: 'HONG KONG', tz: 'Asia/Hong_Kong',   open: 570, close: 960 },
];

function renderClocks() {
  const now = new Date();
  document.getElementById('clocks').innerHTML = MARKETS.map((mk) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: mk.tz, hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
    }).formatToParts(now);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const mins = Number(get('hour')) * 60 + Number(get('minute'));
    const open = !['Sat', 'Sun'].includes(get('weekday')) && mins >= mk.open && mins < mk.close;
    return `<div class="clock ${open ? 'open' : ''}">
      <div class="city">${mk.city}${open ? ' ●' : ''}</div>
      <div class="time">${get('hour')}:${get('minute')}</div>
    </div>`;
  }).join('');
}

// ------------------------------------------------------------ connection

function setConn(status, label) {
  document.getElementById('conn-dot').className = `dot ${status}`;
  document.getElementById('conn-label').textContent = label;
}

let retry = 1000;

function connect() {
  const es = new EventSource('/api/stream');

  es.addEventListener('open', () => { retry = 1000; setConn('live', 'live'); });

  es.addEventListener('snapshot', (e) => {
    const s = JSON.parse(e.data);
    Object.values(s.quotes || {}).forEach((q) => renderQuote(q));
    renderMacro(Object.values(s.macro || {}));
    if (s.curve) renderCurve(s.curve);
    if (s.news?.length) renderNews(s.news);
    renderSources(s.sources || {});
  });

  es.addEventListener('quotes',  (e) => JSON.parse(e.data).forEach((q) => renderQuote(q)));
  es.addEventListener('macro',   (e) => renderMacro(JSON.parse(e.data)));
  es.addEventListener('curve',   (e) => renderCurve(JSON.parse(e.data)));
  es.addEventListener('news',    (e) => renderNews(JSON.parse(e.data)));
  es.addEventListener('sources', (e) => renderSources(JSON.parse(e.data)));

  es.addEventListener('error', () => {
    setConn('dead', 'reconnecting…');
    es.close();
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 20000);
  });
}

renderClocks();
setInterval(renderClocks, 15000);
connect();
