// Instrument definitions.
//
// Each instrument is identified once and can be fed by several sources. Sources are
// tiered, and the highest tier that actually has data wins:
//
//   tier 1  live      Binance websocket, gold-api spot   (`binance`, `metals`)
//   tier 2  intraday  Yahoo Finance, delayed             (`yahoo`)
//   tier 3  daily     FRED / ECB official                (`fred`, `ecb`)
//
// Yahoo is the only free intraday source here and it rate-limits hard, so nothing
// depends on it: when it is unavailable, tiles fall back to the official daily close
// and label themselves accordingly.

export const INSTRUMENTS = [
  // --- Equity indices -------------------------------------------------------
  { id: 'spx',    label: 'S&P 500',       group: 'equities', dp: 2, yahoo: '^GSPC',     fred: 'SP500' },
  { id: 'ndx',    label: 'Nasdaq 100',    group: 'equities', dp: 2, yahoo: '^NDX',      fred: 'NASDAQ100' },
  { id: 'dji',    label: 'Dow Jones',     group: 'equities', dp: 2, yahoo: '^DJI',      fred: 'DJIA' },
  { id: 'rut',    label: 'Russell 2000',  group: 'equities', dp: 2, yahoo: '^RUT' },
  { id: 'sx5e',   label: 'Euro Stoxx 50', group: 'equities', dp: 2, yahoo: '^STOXX50E' },
  { id: 'dax',    label: 'DAX',           group: 'equities', dp: 2, yahoo: '^GDAXI' },
  { id: 'cac',    label: 'CAC 40',        group: 'equities', dp: 2, yahoo: '^FCHI' },
  { id: 'ftse',   label: 'FTSE 100',      group: 'equities', dp: 2, yahoo: '^FTSE' },
  { id: 'nikkei', label: 'Nikkei 225',    group: 'equities', dp: 2, yahoo: '^N225',     fred: 'NIKKEI225' },
  { id: 'hsi',    label: 'Hang Seng',     group: 'equities', dp: 2, yahoo: '^HSI' },
  { id: 'shcomp', label: 'Shanghai Comp', group: 'equities', dp: 2, yahoo: '000001.SS' },
  { id: 'nifty',  label: 'Nifty 50',      group: 'equities', dp: 2, yahoo: '^NSEI' },

  // --- Volatility -----------------------------------------------------------
  { id: 'vix',  label: 'VIX',             group: 'vol', dp: 2, invert: true, yahoo: '^VIX', fred: 'VIXCLS' },
  { id: 'v2tx', label: 'VSTOXX',          group: 'vol', dp: 2, invert: true, yahoo: '^V2TX' },
  { id: 'move', label: 'MOVE (rate vol)', group: 'vol', dp: 2, invert: true, yahoo: '^MOVE' },

  // --- Benchmark government yields -----------------------------------------
  { id: 'us3m',  label: 'US 3-Month', group: 'rates', dp: 2, unit: '%', yahoo: '^IRX', fred: 'DGS3MO' },
  { id: 'us2y',  label: 'US 2-Year',  group: 'rates', dp: 2, unit: '%',                fred: 'DGS2' },
  { id: 'us5y',  label: 'US 5-Year',  group: 'rates', dp: 2, unit: '%', yahoo: '^FVX', fred: 'DGS5' },
  { id: 'us10y', label: 'US 10-Year', group: 'rates', dp: 2, unit: '%', yahoo: '^TNX', fred: 'DGS10' },
  { id: 'us30y', label: 'US 30-Year', group: 'rates', dp: 2, unit: '%', yahoo: '^TYX', fred: 'DGS30' },
  { id: 'de10y', label: 'Bund 10-Year', group: 'rates', dp: 2, unit: '%', fred: 'IRLTLT01DEM156N' },

  // --- FX -------------------------------------------------------------------
  // ECB publishes one daily fixing per currency against the euro; `ecb` names the
  // non-USD leg and `invertEcb` flips it when the pair is quoted the other way.
  { id: 'dxy',    label: 'Dollar Index', group: 'fx', dp: 2, yahoo: 'DX-Y.NYB', fred: 'DTWEXBGS' },
  { id: 'eurusd', label: 'EUR/USD', group: 'fx', dp: 4, yahoo: 'EURUSD=X', ecb: 'EUR', invertEcb: true },
  { id: 'gbpusd', label: 'GBP/USD', group: 'fx', dp: 4, yahoo: 'GBPUSD=X', ecb: 'GBP', invertEcb: true },
  { id: 'usdjpy', label: 'USD/JPY', group: 'fx', dp: 2, yahoo: 'USDJPY=X', ecb: 'JPY' },
  { id: 'usdchf', label: 'USD/CHF', group: 'fx', dp: 4, yahoo: 'USDCHF=X', ecb: 'CHF' },
  { id: 'usdcny', label: 'USD/CNY', group: 'fx', dp: 4, yahoo: 'USDCNY=X', ecb: 'CNY' },

  // --- Commodities ----------------------------------------------------------
  { id: 'brent',  label: 'Brent Crude',  group: 'commodities', dp: 2, unit: '$', yahoo: 'BZ=F', fred: 'DCOILBRENTEU' },
  { id: 'wti',    label: 'WTI Crude',    group: 'commodities', dp: 2, unit: '$', yahoo: 'CL=F', fred: 'DCOILWTICO' },
  { id: 'natgas', label: 'Nat Gas (HH)', group: 'commodities', dp: 2, unit: '$', yahoo: 'NG=F', fred: 'DHHNGSP' },
  // Metals come from gold-api.com, which is live spot and needs no key. It carries no
  // history, so their sparklines build up from the session rather than being seeded.
  { id: 'gold',      label: 'Gold',      group: 'commodities', dp: 2, unit: '$', yahoo: 'GC=F', metals: 'XAU' },
  { id: 'silver',    label: 'Silver',    group: 'commodities', dp: 3, unit: '$', yahoo: 'SI=F', metals: 'XAG' },
  { id: 'copper',    label: 'Copper',    group: 'commodities', dp: 4, unit: '$', yahoo: 'HG=F', metals: 'HG' },
  { id: 'platinum',  label: 'Platinum',  group: 'commodities', dp: 2, unit: '$', metals: 'XPT' },
  { id: 'palladium', label: 'Palladium', group: 'commodities', dp: 2, unit: '$', metals: 'XPD' },
  { id: 'wheat',     label: 'Wheat',     group: 'commodities', dp: 2, unit: '$', yahoo: 'ZW=F' },

  // --- Crypto (real-time) ---------------------------------------------------
  { id: 'btc', label: 'Bitcoin',  group: 'crypto', dp: 2, unit: '$', binance: 'btcusdt' },
  { id: 'eth', label: 'Ethereum', group: 'crypto', dp: 2, unit: '$', binance: 'ethusdt' },
  { id: 'sol', label: 'Solana',   group: 'crypto', dp: 2, unit: '$', binance: 'solusdt' },
  { id: 'xrp', label: 'XRP',      group: 'crypto', dp: 4, unit: '$', binance: 'xrpusdt' },
];

export const BY_ID = Object.fromEntries(INSTRUMENTS.map((i) => [i.id, i]));
export const YAHOO_SET = INSTRUMENTS.filter((i) => i.yahoo);
export const FRED_SET = INSTRUMENTS.filter((i) => i.fred);
export const ECB_SET = INSTRUMENTS.filter((i) => i.ecb);
export const BINANCE_SET = INSTRUMENTS.filter((i) => i.binance);
export const METALS_SET = INSTRUMENTS.filter((i) => i.metals);

// Macro & credit panel — FRED only, no intraday equivalent exists for free.
export const MACRO = [
  { id: 'hy_oas',    series: 'BAMLH0A0HYM2', label: 'US High Yield OAS', dp: 2, unit: '%', invert: true },
  { id: 'ig_oas',    series: 'BAMLC0A0CM',   label: 'US IG OAS',         dp: 2, unit: '%', invert: true },
  { id: 't10y2y',    series: 'T10Y2Y',       label: '10Y–2Y Spread',     dp: 2, unit: '%' },
  { id: 't10y3m',    series: 'T10Y3M',       label: '10Y–3M Spread',     dp: 2, unit: '%' },
  { id: 'fedfunds',  series: 'DFF',          label: 'Fed Funds (eff.)',  dp: 2, unit: '%' },
  { id: 'sofr',      series: 'SOFR',         label: 'SOFR',              dp: 2, unit: '%' },
  { id: 'breakeven', series: 'T10YIE',       label: '10Y Breakeven Inf', dp: 2, unit: '%' },
  { id: 'nfci',      series: 'NFCI',         label: 'Chicago Fed NFCI',  dp: 2, unit: '',  invert: true },
];

// US Treasury curve, drawn as a curve rather than tiles.
export const CURVE = [
  { series: 'DGS1MO', years: 1 / 12, label: '1M' },
  { series: 'DGS3MO', years: 0.25,   label: '3M' },
  { series: 'DGS6MO', years: 0.5,    label: '6M' },
  { series: 'DGS1',   years: 1,      label: '1Y' },
  { series: 'DGS2',   years: 2,      label: '2Y' },
  { series: 'DGS3',   years: 3,      label: '3Y' },
  { series: 'DGS5',   years: 5,      label: '5Y' },
  { series: 'DGS7',   years: 7,      label: '7Y' },
  { series: 'DGS10',  years: 10,     label: '10Y' },
  { series: 'DGS20',  years: 20,     label: '20Y' },
  { series: 'DGS30',  years: 30,     label: '30Y' },
];

export const TIER = { binance: 1, metals: 1, yahoo: 2, fred: 3, ecb: 3 };
