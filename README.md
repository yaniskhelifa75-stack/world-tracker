# world-tracker

A live global-markets dashboard. Zero npm dependencies, zero API keys, one command to run.

```bash
node server.js
```

Then open <http://localhost:7373>. Requires Node 22+ (it uses the built-in `fetch` and `WebSocket`).

---

## What it shows

Equity indices, government bond yields, FX, commodities, crypto, and volatility as a dense
tile grid; the US Treasury curve drawn against where it sat a month ago; a macro and credit
panel (HY and IG spreads, the 10Y–2Y and 10Y–3M slopes, SOFR, breakeven inflation, the
Chicago Fed financial-conditions index); and a worldwide news wire.

The top bar carries market clocks for New York, London, Frankfurt, Tokyo, and Hong Kong,
each marked when that exchange is open, plus a health light for every data source.

## How it works

```
ingestion workers ──> tiered readings ──> resolver ──> SSE ──> browser
```

Each worker owns one upstream source, normalizes what it gets, and writes a reading keyed
by instrument and source. Nothing renders directly from a worker.

The **resolver** is the interesting part. Every instrument can be fed by several sources at
different quality tiers, and the resolver picks the best one that currently has data:

| Tier | Source | Freshness |
|------|--------|-----------|
| 1 | Binance websocket, gold-api spot | real-time |
| 2 | Yahoo Finance | ~15 min delayed |
| 3 | FRED, ECB | previous official close |

So when Yahoo is available the S&P tile shows a delayed intraday print; when Yahoo
rate-limits, the same tile falls back to the FRED official close rather than going blank —
and the badge in its corner changes to say so. An intraday print older than six hours stops
counting as intraday and loses to a fresh daily close.

Every tile is labelled with its provenance: `LIVE`, `SPOT`, `DLY`, or the date of the close
it is showing. That badge is the honest part of the dashboard — it tells you how much the
number under it is actually worth.

## Sources

All free, all keyless.

| Source | Provides | Cadence |
|--------|----------|---------|
| Binance | BTC, ETH, SOL, XRP | websocket, real-time |
| gold-api.com | gold, silver, platinum, palladium, copper | polled 60s, live spot |
| Yahoo Finance | indices, FX, commodities, benchmark yields | polled, ~15 min delayed |
| FRED (St. Louis Fed) | index closes, Treasury curve, credit spreads, policy rates | polled, daily |
| ECB via frankfurter.dev | official FX fixings | polled, daily |
| GDELT | worldwide news wire | polled 15 min |

## Known limits

**Yahoo rate-limits hard**, especially from datacenter and VPN IPs, answering `429` for
long stretches. Nothing depends on it: instruments it uniquely covers (European and Asian
indices, Russell 2000, VSTOXX, MOVE, wheat) show `no data` when it is unavailable, and
everything else falls back a tier. From a normal home connection it generally works.

**FRED FX series lag about a week** (they follow the Fed's weekly H.10 release), which is
why FX resolves through the ECB daily fixing instead.

**Metals carry no history**, so their sparklines build up over the session and their change
percentage is measured from the first tick after startup rather than yesterday's close.

**GDELT is slow**, often ~20 seconds per response. Node's `fetch` hard-codes a 10-second
connect timeout that `AbortSignal.timeout` cannot extend, so that one source goes through
`node:https` instead. It also enforces one request per 5 seconds and will `429` if pushed.

## Layout

```
server.js        ingestion workers, resolver, SSE fan-out, static file server
instruments.js   what to track and which source feeds each instrument
public/          index.html, styles.css, app.js
```

To track something else, add a line to `instruments.js`. An entry needs an `id`, a `label`,
a `group`, and at least one source key (`yahoo`, `fred`, `ecb`, `binance`, `metals`).

## Licensing

Personal use. None of these feeds are licensed for redistribution — real-time exchange data
carries exchange fees and a professional/non-professional subscriber distinction, so putting
this on a public URL is a different legal conversation. Not investment advice.
