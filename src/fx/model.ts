export const CURRENCIES = {
  USD: ["米国", /\b(?:USD|United States|U\.S\.?|Fed(?:eral Reserve)?|US dollar|Washington)\b|米国|ドル指数|米連邦準備/i],
  EUR: ["ユーロ圏", /\b(?:EUR|euro(?:zone| area)?|ECB|European Union|Germany|France|Brussels)\b|欧州|ユーロ/i],
  JPY: ["日本", /\b(?:JPY|Japan(?:ese)?|yen|BOJ|Tokyo)\b|日本|日銀|円相場/i],
  GBP: ["英国", /\b(?:GBP|United Kingdom|British|Britain|sterling|Bank of England|BOE|London)\b|英国|ポンド/i],
  CHF: ["スイス", /\b(?:CHF|Swiss|Switzerland|SNB)\b|スイス/i],
  CAD: ["カナダ", /\b(?:CAD|Canada|Canadian|Bank of Canada|Ottawa)\b|カナダ/i],
  AUD: ["オーストラリア", /\b(?:AUD|Australia(?:n)?|RBA|Sydney)\b|豪州|豪ドル/i],
  NZD: ["ニュージーランド", /\b(?:NZD|New Zealand|RBNZ)\b|ニュージーランド/i],
  SEK: ["スウェーデン", /\b(?:SEK|Sweden|Swedish|Riksbank)\b|スウェーデン/i],
  NOK: ["ノルウェー", /\b(?:NOK|Norway|Norwegian|Norges Bank)\b|ノルウェー/i],
  SGD: ["シンガポール", /\b(?:SGD|Singapore|Monetary Authority of Singapore|S\$NEER)\b|シンガポール/i],
  MYR: ["マレーシア", /\b(?:MYR|Malaysia(?:n)?|ringgit|Bank Negara|Kuala Lumpur)\b|マレーシア|リンギ/i],
  CNY: ["中国（オンショア）", /\b(?:CNY|China|Chinese|yuan|renminbi|PBOC|Beijing)\b|中国|人民元/i],
  HKD: ["香港", /\b(?:HKD|Hong Kong|HKMA)\b|香港/i],
  KRW: ["韓国", /\b(?:KRW|South Korea|Korean won|Bank of Korea|Seoul)\b|韓国/i],
  INR: ["インド", /\b(?:INR|India(?:n)?|Reserve Bank of India|RBI|New Delhi)\b|インド(?!ネシア)/i],
  IDR: ["インドネシア", /\b(?:IDR|Indonesia(?:n)?|rupiah|Jakarta)\b|インドネシア/i],
  THB: ["タイ", /\b(?:THB|Thailand|Thai|baht|Bangkok)\b|タイ中銀|バーツ/i],
  PHP: ["フィリピン", /\b(?:PHP|Philippines|Philippine peso|Bangko Sentral|Manila)\b|フィリピン/i],
} satisfies Record<string, [string, RegExp]>;

export type Currency = keyof typeof CURRENCIES;
export const CODES = Object.keys(CURRENCIES) as Currency[];
export const HORIZONS = [1, 5, 20, 60] as const;
export type Horizon = typeof HORIZONS[number];
export type Fix = { date: string; rates: Partial<Record<Currency, number>> };
export type Macro = readonly [Map<string, number>, Map<string, number>, Map<string, number>];
export const FACTORS = [
  { symbol: "^IRX", name: "米国13週Tビル利回り", unit: "bp" },
  { symbol: "^VIX", name: "VIX", unit: "対数%" },
  { symbol: "BZ=F", name: "ブレント原油先物", unit: "対数%" },
] as const;

const BASKET = CODES.filter(code => !["HKD", "CNY"].includes(code));
export const DAY = 86_400_000;
export const dateKey = (t: number) => new Date(t).toISOString().slice(0, 10);
export function dateMillis(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const t = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(t) && dateKey(t) === value ? t : NaN;
}
export function isCurrency(value: string): value is Currency {
  return Object.hasOwn(CURRENCIES, value);
}
export function parseFixes(payload: unknown, start: string, end: string): Fix[] {
  if (typeof payload !== "object" || !payload) return [];
  const { base, rates } = payload as { base?: unknown; rates?: unknown };
  if (base !== "EUR" || !rates || typeof rates !== "object" || Array.isArray(rates)) return [];
  return Object.entries(rates).flatMap(([date, row]) => {
    if (date < start || date > end || !Number.isFinite(dateMillis(date)) ||
        !row || typeof row !== "object" || Array.isArray(row)) return [];
    const fixed: Fix["rates"] = { EUR: 1 };
    for (const [code, rate] of Object.entries(row)) {
      if (code !== "EUR" && isCurrency(code) && typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
        fixed[code] = rate;
      }
    }
    return fixed.USD && Object.keys(fixed).length >= 3 ? [{ date, rates: fixed }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date));
}

export function pairRate(fix: Fix | undefined, base: Currency, quote: Currency): number | null {
  const a = fix?.rates[base], b = fix?.rates[quote];
  return a && b ? b / a : null;
}
function logReturn(a: number | null | undefined, b: number | null | undefined): number | null {
  return a && b && a > 0 && b > 0 ? Math.log(b / a) * 100 : null;
}
const pct = (logPct: number) => 100 * Math.expm1(logPct / 100);
const mean = (values: number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;

export function strength(fixes: Fix[]) {
  const last = fixes.at(-1);
  return CODES.map(code => {
    const peers = BASKET.filter(peer => peer !== code);
    const legs = HORIZONS.map(n => {
      const prior = fixes.at(-n - 1);
      const moves = peers.map(peer => logReturn(pairRate(prior, code, peer), pairRate(last, code, peer)));
      if (moves.some(x => x === null)) return { sessions: n, returnPct: null, up: null, peers: peers.length };
      const values = moves as number[];
      return { sessions: n, returnPct: pct(mean(values)), up: values.filter(x => x > 0).length, peers: peers.length };
    });
    return { code, country: CURRENCIES[code][0], legs };
  });
}

export function pairHistory(fixes: Fix[], base: Currency, quote: Currency, length: number) {
  return fixes.slice(-length).map(fix => ({ date: fix.date, rate: pairRate(fix, base, quote) }));
}

const parisHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23" });
/** ECB's scheduled fixing is about 14:10 local central European time. */
export function fixingTime(date: string) {
  const midnight = dateMillis(date);
  return midnight + ((14 - Number(parisHour.format(midnight))) * 60 + 10) * 60_000;
}

export function newsReaction(fixes: Fix[], time: number, base: Currency, quote: Currency) {
  const index = fixes.findIndex(fix => fixingTime(fix.date) > time);
  if (index <= 0) return null;
  const before = fixes[index - 1], after = fixes[index];
  const move = logReturn(pairRate(before, base, quote), pairRate(after, base, quote));
  return move === null ? null : { from: before.date, to: after.date, returnPct: pct(move) };
}

export function pairStats(fixes: Fix[], base: Currency, quote: Currency) {
  const history = pairHistory(fixes, base, quote, 253);
  const last = history.at(-1)?.rate ?? null;
  const moves = HORIZONS.map(n => {
    const ret = logReturn(history.at(-n - 1)?.rate, last);
    return { sessions: n, returnPct: ret === null ? null : pct(ret) };
  });
  const recent = history.slice(-61);
  const daily = recent.slice(1).flatMap((row, i) => {
    const older = recent[i];
    const r = logReturn(older.rate, row.rate);
    return r === null ? [] : [r];
  });
  const avg = daily.length ? mean(daily) : 0;
  const vol60 = daily.length >= 40
    ? Math.sqrt(daily.reduce((s, x) => s + (x - avg) ** 2, 0) / (daily.length - 1) * 252) : null;
  const levels = history.slice(-252).map(row => row.rate);
  let maxDrawdown: number | null = null;
  let percentile: number | null = null;
  if (last !== null && levels.length === 252 && levels.every(x => x !== null)) {
    const prices = levels as number[];
    let peak = prices[0];
    maxDrawdown = 0;
    for (const price of prices) {
      peak = Math.max(peak, price);
      maxDrawdown = Math.min(maxDrawdown, 100 * (price / peak - 1));
    }
    percentile = 100 * (prices.filter(x => x < last).length + 0.5 * prices.filter(x => x === last).length) / prices.length;
  }
  return { rate: last, moves, vol60, volObservations: daily.length, maxDrawdown, percentile };
}

type Sample = { date: string; driverFrom: string; driverTo: string; y: number; x: number[] };
function sample(fixes: Fix[], i: number, base: Currency, quote: Currency, macro: Macro): Sample | null {
  const before = fixes[i - 2], prev = fixes[i - 1], current = fixes[i];
  if (!before || !prev || !current) return null;
  const y = logReturn(pairRate(prev, base, quote), pairRate(current, base, quote));
  const billsStart = macro[0].get(before.date), billsEnd = macro[0].get(prev.date);
  const vix = logReturn(macro[1].get(before.date), macro[1].get(prev.date));
  const oil = logReturn(macro[2].get(before.date), macro[2].get(prev.date));
  if (y === null || billsStart === undefined || billsEnd === undefined || vix === null || oil === null) return null;
  return { date: current.date, driverFrom: before.date, driverTo: prev.date, y, x: [(billsEnd - billsStart) * 100, vix, oil] };
}

function fit(rows: Sample[]) {
  const columns = FACTORS.map((_, j) => rows.map(row => row.x[j]));
  const centers = columns.map(mean);
  const scales = columns.map((col, j) => Math.sqrt(mean(col.map(x => (x - centers[j]) ** 2))));
  if (scales.some(s => s < 1e-8)) return null;
  const centerY = mean(rows.map(r => r.y));
  const norm = rows.map(r => r.x.map((v, j) => (v - centers[j]) / scales[j]));
  const size = FACTORS.length;
  // Ridge on standardised predictors. The intercept is centred separately.
  const ridge = 0.05 * rows.length;
  const a = FACTORS.map((_, i) => [
    ...FACTORS.map((_, j) => norm.reduce((sum, x) => sum + x[i] * x[j], i === j ? ridge : 0)),
    norm.reduce((sum, x, row) => sum + x[i] * (rows[row].y - centerY), 0),
  ]);
  for (let i = 0; i < size; i++) {
    const pivot = a[i][i];
    for (let j = i; j <= size; j++) a[i][j] /= pivot;
    for (let k = 0; k < size; k++) {
      if (k === i) continue;
      const scale = a[k][i];
      for (let j = i; j <= size; j++) a[k][j] -= scale * a[i][j];
    }
  }
  const betas = a.map((row, j) => row[size] / scales[j]);
  const intercept = betas.reduce((sum, beta, j) => sum - beta * centers[j], centerY);
  return { betas, intercept };
}

export function attribution(fixes: Fix[], base: Currency, quote: Currency, macro: Macro, horizon: Horizon) {
  const start = fixes.length - horizon;
  const observations = fixes.flatMap((_, i) => {
    const row = sample(fixes, i, base, quote, macro);
    return row ? [{ i, row }] : [];
  });
  const pre = observations.filter(o => o.i < start).map(o => o.row).slice(-156);
  const tail = observations.filter(o => o.i >= start).map(o => o.row);
  const unavailable = { status: "insufficient" as const, training: pre.length, covered: tail.length, requested: horizon };
  const observed = logReturn(pairRate(fixes.at(-horizon - 1), base, quote), pairRate(fixes.at(-1), base, quote));
  if (pre.length < 106 || tail.length < Math.ceil(horizon * 0.8) || observed === null) return unavailable;
  const train = pre.slice(0, -26), holdout = pre.slice(-26);
  const model = fit(train);
  if (!model) return unavailable;
  const predict = (row: Sample) => model.betas.reduce((s, beta, j) => s + beta * row.x[j], model.intercept);
  const mse = mean(holdout.map(row => (row.y - predict(row)) ** 2));
  const baseline = mean(holdout.map(row => row.y ** 2));
  const coveredReturn = tail.reduce((s, row) => s + row.y, 0);
  const terms = FACTORS.map((factor, j) => {
    const move = tail.reduce((s, r) => s + r.x[j], 0);
    return { ...factor, move, beta: model.betas[j], effect: model.betas[j] * move };
  });
  const drift = model.intercept * tail.length;
  const explained = terms.reduce((s, term) => s + term.effect, drift);
  return {
    status: "estimated" as const, training: train.length, holdout: holdout.length, covered: tail.length, requested: horizon,
    trainingStart: train[0].date, trainingEnd: train.at(-1)?.date,
    holdoutStart: holdout[0].date, holdoutEnd: holdout.at(-1)?.date,
    windowStart: fixes[start].date, windowEnd: fixes.at(-1)?.date,
    driverFrom: tail[0].driverFrom, driverTo: tail.at(-1)?.driverTo,
    observed, explained, drift, residual: coveredReturn - explained,
    uncovered: horizon === tail.length ? 0 : observed - coveredReturn, terms,
    oosR2VsZero: baseline > 1e-12 ? 1 - mse / baseline : null,
    oosRmse: Math.sqrt(mse), baselineRmse: Math.sqrt(baseline),
  };
}
