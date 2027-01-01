import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { PHYSICAL_CRON } from "../src/crons.ts";
import { useRegistryForTesting } from "../src/compliance/rights.ts";
import { PARTS, buildPeriod, captureEconomy, BLS_NOTE, change, countryLine, cross, dollars, findCompany, fxLine, jobsLine, loadCompany, parseAsk, parseBls, parseDeposit, parseH15, parseWorld, pricesLine, ratesLine, readPart, stockLine } from "../src/fast/economy.ts";
import { fast } from "../src/fast/facts.ts";
import { AnalyticsStore } from "../src/storage.ts";
import type { Env } from "../src/types.ts";
import { clearedRegistry } from "./helpers.ts";

/* 下の値は 2027-01-01 に発行元から取った実物の応答を、形を変えずに短くしたもの */
const H15 = `"Series Description","3-month","2-year","5-year","10-year","30-year"
"Unit:","Percent:_Per_Year","Percent:_Per_Year","Percent:_Per_Year","Percent:_Per_Year","Percent:_Per_Year"
"Time Period","RIFLGFCM03_N.B","RIFLGFCY02_N.B","RIFLGFCY05_N.B","RIFLGFCY10_N.B","RIFLGFCY30_N.B"
2026-12-24,4.46,4.85,4.86,5.04,5.43
2026-12-25,ND,ND,ND,ND,ND
2026-12-28,4.50,4.85,4.87,5.04,5.44`;
const LIST = '{"0":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."},"1":{"cik_str":19617,"ticker":"JPM","title":"JPMORGAN CHASE & CO"}}';
const f = (start: string, end: string, val: number, filed: string, form = "10-K") => ({ start, end, val, filed, form, accn: "x" });
const INCOME = [f("2024-09-29", "2025-09-27", 112010000000, "2025-10-31"), f("2024-09-29", "2025-09-27", 112010000000, "2026-11-03"), f("2026-03-29", "2026-06-27", 29789000000, "2026-07-31", "10-Q"), f("2025-09-28", "2026-06-27", 101464000000, "2026-07-31", "10-Q"), f("2025-09-28", "2026-09-26", 132175000000, "2026-11-03")];
const SALES = [f("2024-09-29", "2025-09-27", 416161000000, "2026-11-03"), f("2025-09-28", "2026-09-26", 478834000000, "2026-11-03")];
const OLD_SALES = [f("2017-10-01", "2018-09-29", 265595000000, "2018-11-05")];
const EPS = [f("2025-09-28", "2026-09-26", 8.98, "2026-11-03")];
const m = (year: string, period: string, value: string, p = false) => ({ year, period, value, footnotes: [p ? { code: "P", text: "preliminary" } : {}] });
const BLS = { status: "REQUEST_SUCCEEDED", message: [], Results: { series: [
  { seriesID: "CUUR0000SA0", data: [m("2026", "M11", "336.040"), m("2026", "M10", "337.511"), m("2025", "M11", "324.122"), m("2025", "M10", "-")] },
  { seriesID: "CUUR0000SA0L1E", data: [m("2026", "M11", "339.968")] },
  { seriesID: "LNS14000000", data: [m("2026", "M11", "4.0"), m("2026", "M10", "4.1")] },
  { seriesID: "CES0000000001", data: [m("2026", "M11", "159209", true), m("2026", "M10", "159215", true)] },
  { seriesID: "CES0500000003", data: [m("2026", "M11", "38.10", true)] } ] } };
const FX = `KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE
EXR.D.JPY.EUR.SP00.A,D,JPY,EUR,SP00,A,2026-12-30,172.23
EXR.D.JPY.EUR.SP00.A,D,JPY,EUR,SP00,A,2026-12-31,172.11
EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-30,1.0597
EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-31,1.0585
`;
const DFR = "KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE\nFM.D.U2.EUR.4F.KR.DFR.LEV,D,U2,EUR,4F,KR,DFR,LEV,2027-01-01,2.75\n";
const w = (id: string, c: string, date: string, value: number | null) => ({ indicator: { id, value: "" }, country: { id: c, value: "" }, date, value });
const WB = [{ page: 1 }, [w("NY.GDP.MKTP.KD.ZG", "JP", "2026", null), w("NY.GDP.MKTP.KD.ZG", "JP", "2025", 1.19311288444599), w("FP.CPI.TOTL.ZG", "JP", "2024", 2.7385), w("FP.CPI.TOTL.ZG", "JP", "2025", 3.17253034260247), w("NY.GDP.MKTP.CD", "JP", "2025", 4435162999976.94)]];

function world(t: TestContext, broken: string[] = []) {
  const real = globalThis.fetch, calls: string[] = [];
  globalThis.fetch = (async (u: string) => {
    const { host, pathname } = new URL(String(u)); calls.push(host + pathname);
    if (broken.some((b) => (host + pathname).includes(b))) return new Response("down", { status: 503 });
    const csv = (s: string) => new Response(s, { headers: { "Content-Type": "text/csv" } });
    if (host === "www.federalreserve.gov") return csv(H15);
    if (host === "data-api.ecb.europa.eu") return csv(pathname.includes("/FM/") ? DFR : FX);
    if (host === "api.worldbank.org") return Response.json(WB);
    if (pathname.endsWith("company_tickers.json")) return new Response(LIST);
    if (pathname.startsWith("/submissions/")) return Response.json({ name: "Apple Inc.", filings: { recent: { form: ["4", "8-K", "144", "10-K"], filingDate: ["2026-12-30", "2026-12-10", "2026-12-01", "2026-11-03"] } } });
    const facts = pathname.endsWith("NetIncomeLoss.json") ? { USD: INCOME } : pathname.includes("RevenueFromContract") ? { USD: SALES } : pathname.endsWith("Revenues.json") ? { USD: OLD_SALES } : { "USD/shares": EPS };
    return Response.json({ units: facts });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return calls;
}
function shop() {
  const data = new Map<string, any>();
  const store = new AnalyticsStore({ storage: { get: async (k: string) => data.get(k), put: async (k: string, v: unknown) => void data.set(k, v), delete: async (k: string) => data.delete(k) } } as any);
  return { STORE: { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, i: RequestInit) => store.fetch(new Request(u, i)) }) } } as unknown as Env;
}
function opened(t: TestContext) { useRegistryForTesting(clearedRegistry()); t.after(() => useRegistryForTesting(null)); }

test("米国債: 休場日を飛ばし、列が変わったら止まる", () => {
  const d = parseH15(H15);
  assert.equal(d.on, "2026-12-28"); assert.equal(d.previousOn, "2026-12-24");
  assert.match(ratesLine(d), /^us:rates 米国債利回り 2026-12-28: 3か月 4\.50%、2年 4\.85%.*10年は前営業日から 0\.00、10年−2年 \+0\.19 .*出典 FRB H\.15$/);
  assert.throws(() => parseH15(H15.replace("RIFLGFCY10_N.B", "X")), /列が無い/);
  assert.throws(() => parseH15("<html>"), /形が違う/);
});

test("物価と雇用: 抜けた月を 0 や前の月で埋めない", () => {
  const d = parseBls(BLS);
  assert.match(pricesLine(d), /総合 前年比 \+3\.7% \(2026-11\)、食品とエネルギーを除く 前年比 不明 \(2026-11\)/);
  assert.match(jobsLine(d), /失業率 4\.0%、前月 4\.1% \(2026-11\)、雇用者数 前月比 -0\.6万人 \(2026-11、速報\)/);
  assert.throws(() => parseBls({ status: "REQUEST_NOT_PROCESSED", message: ["daily threshold"] }), /daily threshold/);
});

test("為替: 日付の違う値を割らない。計算だと書き、取引用でないと書く", () => {
  const d = { on: "2026-12-31", deposit: null, rates: { JPY: { value: 172.11, on: "2026-12-31", previousOn: "2026-12-30", change: -0.0697 }, USD: { value: 1.0585, on: "2026-12-31", previousOn: "2026-12-30", change: -0.1132 } } };
  assert.ok(Math.abs(cross(d, "USD", "JPY")!.value - 172.11 / 1.0585) < 1e-9);
  assert.ok(Math.abs(cross(d, "USD", "JPY")!.change! - ((172.11 / 1.0585) / (172.23 / 1.0597) - 1) * 100) < 0.001);
  assert.match(fxLine(d, "USDJPY"), /1 USD = 162\.60 JPY \(2026-12-31 の参考値\).*ユーロあたりの公表値から計算 \| 取引用の値ではない.*無料で見られる/);
  assert.equal(cross({ ...d, rates: { ...d.rates, USD: { ...d.rates.USD, on: "2026-12-30" } } }, "USD", "JPY"), null);
  assert.match(fxLine(d, "USDTHB"), /扱っていない/);
  assert.deepEqual(parseDeposit(DFR), { value: 2.75, on: "2027-01-01" });
});

test("国: 新しい年を採り、まだ無い値は不明のまま", () => {
  const line = countryLine(parseWorld(WB), "JP");
  assert.match(line, /実質成長率 1\.2% \(2025\)、物価上昇率 3\.2% \(2025\)、失業率 不明、GDP 4\.44兆ドル \(2025\)/);
  assert.match(line, /CC BY 4\.0/);
  assert.throws(() => parseWorld([{ message: "error" }]), /形が違う/);
});

test("決算: 累計の数字を四半期と取り違えず、売上はその期の項目から取る", () => {
  const a = buildPeriod("annual", INCOME, [OLD_SALES, SALES], EPS)!;
  assert.deepEqual([a.end, a.revenue, a.revenueBefore, a.income, a.incomeBefore, a.eps, a.epsBefore], ["2026-09-26", 478834000000, 416161000000, 132175000000, 112010000000, 8.98, null]);
  const q = buildPeriod("quarter", INCOME, [OLD_SALES, SALES], EPS)!;
  assert.deepEqual([q.end, q.income, q.revenue], ["2026-06-27", 29789000000, null]);
  assert.equal(buildPeriod("annual", [], [SALES], EPS), null);
  // 四半期の届出にある「直近 12 か月」は通期ではない
  assert.equal(buildPeriod("annual", [f("2025-07-01", "2026-06-30", 1, "2026-07-31", "10-Q")], [], []), null);
  assert.equal(change(5, -3), null);
  assert.equal(dollars(478834000000), "4,788億ドル"); assert.equal(dollars(-5_200_000), "-520万ドル"); assert.equal(dollars(null), "不明");
});

test("決算: 会社番号は完全一致で引く", () => {
  assert.deepEqual(findCompany(LIST, "JPM"), { cik: "0000019617", name: "JPMORGAN CHASE & CO" });
  assert.equal(findCompany(LIST, "AAP"), null);
});

test("決算: 1 社 6 回で 1 行。通期より古い四半期は出さず、投資の言葉を足さない", async (t) => {
  const calls = world(t);
  const line = stockLine(await loadCompany("AAPL"));
  assert.match(line, /^stock:AAPL Apple Inc\. \| 通期 2026-09-26まで \(10-K、2026-11-03 提出\): 売上 4,788億ドル\(前年比 \+15\.1%\)、純利益 1,322億ドル\(前年比 \+18\.0%\)、希薄化後EPS 8\.98ドル \| 最近の届出 8-K 2026-12-10、10-K 2026-11-03 \|/);
  assert.doesNotMatch(line, /四半期|割安|買い|売り時|おすすめ/);
  assert.match(line, /株価は扱わない$/);
  assert.equal(calls.length, 6);
  assert.match(stockLine({ ...(await loadCompany("AAPL")), annual: null, quarter: null }), /新しい決算の数字は取れない/);
  await assert.rejects(loadCompany("ZZZZ"), /一覧に無い/);
  await assert.rejects(loadCompany("../x"), /形が違う/);
});

test("決算: 株主総会の書類を決算と書かず、古い期を最新と言わず、届出の一覧が読めなくても決算は出す", async (t) => {
  INCOME.push(f("2025-09-28", "2026-09-26", 132175000000, "2026-12-09", "DEF 14A"));
  t.after(() => { INCOME.pop(); });
  world(t, ["/submissions/"]);
  const line = stockLine(await loadCompany("AAPL"));
  assert.match(line, /^stock:AAPL Apple Inc\. \| 通期 2026-09-26まで \(10-K、2026-11-03 提出\)/);
  assert.match(line, /最近の届出は取れなかった/);
  const old = await loadCompany("AAPL", new Date("2029-01-01"));
  assert.deepEqual([old.annual, old.quarter], [null, null]);
});

test("決算: 項目名が違う会社は、別の項目をもう 1 回だけ聞く", async (t) => {
  const keep = INCOME.splice(0);
  t.after(() => { INCOME.push(...keep); });
  const calls = world(t, []);
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string, i: RequestInit) => {
    if (String(u).endsWith("ProfitLoss.json")) { await real(u, i); return Response.json({ units: { USD: keep } }); }
    return real(u, i);
  }) as typeof fetch;
  const c = await loadCompany("AAPL");
  assert.equal(c.annual!.income, 132175000000); assert.equal(c.annual!.incomeAll, true);
  assert.match(stockLine(c), /純利益\(非支配持分を含む\) 1,322億ドル/);
  assert.equal(calls.length, 7);
});

test("決算: 取得の失敗を「売上なし」と読ませない", async (t) => {
  world(t, ["RevenueFromContract"]);
  await assert.rejects(loadCompany("AAPL"), /HTTP 503/);
});

test("聞き方: 読めないものは推測せずに断る", () => {
  assert.deepEqual(parseAsk("stock:brk.b"), { kind: "stock", id: "BRK-B" });
  assert.equal((parseAsk("fx:usd/jpy") as any).part, "euro");
  for (const bad of ["stock:", "stock:7203", "stock:AAPL?x", "fx:USD", "country:XX", "country:constructor", "us:gdp", "eu:prices"]) assert.throws(() => parseAsk(bad), Error, bad);
});

test("即答: 統計は 1 回だけ読み、会社は 1 社 4 件と数える", async (t) => {
  opened(t); world(t);
  const env = shop();
  await captureEconomy(env);
  const seen: string[] = [];
  const get = async (p: string) => {
    seen.push(p);
    if (p.startsWith("/api/economy/")) return Response.json(await readPart(env, p.slice(13) as any));
    return Response.json(await loadCompany(p.split("/").at(-1)!));
  };
  const out = (await fast(["stock:AAPL", "us:prices", "us:jobs", "us:rates", "fx:USDJPY", "fx:EURJPY", "eu:rates", "country:JP"], get)).split("\n");
  // 最後の 1 行は BLS が求める文。何件聞いても 1 回だけ
  assert.equal(out.length, 9); assert.equal(out.pop(), BLS_NOTE);
  assert.ok(out.every((l) => /出典/.test(l)), out.join("\n"));
  assert.ok(out.slice(1).every((l) => /取得 \d{4}-\d{2}-\d{2}$/.test(l)));
  assert.equal(seen.filter((p) => p.endsWith("us-labor")).length, 1);
  assert.equal(seen.filter((p) => p.endsWith("euro")).length, 1);
  await assert.rejects(fast(Array(6).fill("stock:AAPL"), get), /5 社まで/);
  assert.match(await fast(["stock:AAPL"], async () => new Response("{}", { status: 451 })), /停止中/);
});

test("取り置き: 失敗した部品は前回の値を残し、会社は少しずつ増える", async (t) => {
  opened(t);
  const env = shop(), day = (n: number) => new Date(Date.UTC(2027, 0, n));
  world(t);
  const first = await captureEconomy(env, day(1));
  // BLS は GitHub Actions が取る。Worker からは聞かない
  assert.deepEqual(Object.keys(first).sort(), PARTS.filter((p) => p !== "us-labor").sort());
  assert.match((await readPart(env, "us-labor"))!.retrievedAt, /^\d{4}-\d{2}-\d{2}T/);
  const before = await readPart(env, "us-rates");
  world(t, ["federalreserve"]);
  const second = await captureEconomy(env, day(2));
  assert.match(second["us-rates"], /503/); assert.equal(second.euro, "ok");
  assert.deepEqual(await readPart(env, "us-rates"), before);
  assert.equal((await readPart(env, "euro"))!.retrievedAt, day(2).toISOString());
});

test("関門: 閉じた部品は cron でも 1 本も取りに行かず、公開の URL は取り置きを読むだけ", async (t) => {
  const reg = clearedRegistry();
  reg.sources.find((s) => s.id === "bls-public-data")!.licenseStatus = "unverified";
  useRegistryForTesting(reg); t.after(() => useRegistryForTesting(null));
  const calls = world(t), env = shop();
  const report = await captureEconomy(env);
  assert.ok(!("us-labor" in report)); assert.ok(!calls.some((c) => c.startsWith("api.bls.gov/")));
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const count = calls.length, ask = (p: string) => worker.fetch(new Request(`https://q.test${p}`), env, ctx);
  assert.equal((await ask("/api/economy/us-rates")).status, 200);
  assert.equal((await ask("/api/economy/us-labor")).status, 451);
  assert.equal((await ask("/api/economy/companies/AAPL")).status, 451);
  assert.equal((await ask("/api/fast/stock/AAPL")).status, 403);
  assert.equal(calls.length, count);
  assert.ok(PHYSICAL_CRON);
});
