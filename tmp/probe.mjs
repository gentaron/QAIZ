const UA = "QAIZ (+https://minaeureka.fyi/legal/contact)";
const t = async (name, url, init = {}, show = (s) => s.slice(0, 500)) => {
  const at = Date.now();
  try { const r = await fetch(url, { ...init, headers: { "User-Agent": UA, Accept: "*/*", ...init.headers }, redirect: "manual", signal: AbortSignal.timeout(20000) }); const s = await r.text();
    console.log(`\n### ${name} ${r.status} ${s.length}B ${Date.now() - at}ms ${r.headers.get("content-type")}\n${r.ok ? show(s) : s.slice(0, 200)}`); return s;
  } catch (e) { console.log(`\n### ${name} 失敗 ${e.message}`); }
};
const last = (k) => (s) => { const j = JSON.parse(s); const u = Object.entries(j.units)[0]; return `${j.entityName} ${u[0]} n=${u[1].length}\n` + u[1].slice(-k).map((x) => JSON.stringify(x)).join("\n"); };
const C = "https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/";
await t("tickers", "https://www.sec.gov/files/company_tickers.json");
for (const g of ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "NetIncomeLoss", "EarningsPerShareDiluted", "StockholdersEquity", "NetCashProvidedByUsedInOperatingActivities"]) await t(g, `${C}${g}.json`, {}, last(6));
await t("submissions", "https://data.sec.gov/submissions/CIK0000320193.json", {}, (s) => { const j = JSON.parse(s), r = j.filings.recent; return JSON.stringify({ name: j.name, t: j.tickers, ex: j.exchanges, sic: j.sicDescription, fye: j.fiscalYearEnd, keys: Object.keys(r), f: r.form.slice(0, 8), d: r.filingDate.slice(0, 8), rd: r.reportDate.slice(0, 8), a: r.accessionNumber.slice(0, 2), p: r.primaryDocument.slice(0, 2) }); });
for (const m of ["202612", "202701"]) await t("treasury " + m, `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/all/${m}?type=daily_treasury_yield_curve&field_tdr_date_value_month=${m}&page&_format=csv`);
await t("treasury xml", "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=202612", {}, (s) => s.slice(-1800));
await t("bls", "https://api.bls.gov/publicAPI/v1/timeseries/data/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesid: ["CUUR0000SA0", "CUUR0000SA0L1E", "LNS14000000", "CES0000000001", "CES0500000003"], startyear: "2025", endyear: "2026" }) }, (s) => { const j = JSON.parse(s); return j.status + JSON.stringify(j.message) + "\n" + (j.Results.series ?? []).map((x) => x.seriesID + " " + JSON.stringify(x.data.slice(0, 3)) + " n=" + x.data.length).join("\n"); });
await t("ecb fx", "https://data-api.ecb.europa.eu/service/data/EXR/D..EUR.SP00.A?format=csvdata&detail=dataonly&lastNObservations=2", {}, (s) => s.slice(0, 400) + "\nlines " + s.split("\n").length);
await t("ecb rate", "https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?format=csvdata&detail=dataonly&lastNObservations=1");
await t("ecb hicp old", "https://data-api.ecb.europa.eu/service/data/ICP/M.U2.N.000000.4.ANR?format=csvdata&detail=dataonly&lastNObservations=2");
await t("ecb hicp new", "https://data-api.ecb.europa.eu/service/data/HICP/M.U2.N.TOT.4D0.4.ANR?format=csvdata&detail=dataonly&lastNObservations=2");
const W = "https://api.worldbank.org/v2/";
await t("wb", `${W}country/JP/indicator/NY.GDP.MKTP.KD.ZG;FP.CPI.TOTL.ZG;SL.UEM.TOTL.ZS;NY.GDP.MKTP.CD?source=2&format=json&mrnev=1`, {}, (s) => s.slice(0, 1500));
for (const i of ["NY.GDP.MKTP.KD.ZG", "FP.CPI.TOTL.ZG", "SL.UEM.TOTL.ZS", "NY.GDP.MKTP.CD"]) await t("licence " + i, `${W}sources/2/series/${i}/metadata?format=json`, {}, (s) => [...s.matchAll(/"id":"(License[^"]*|Source)","value":"([^"]*)"/g)].map((m) => m[1] + "=" + m[2].slice(0, 160)).join("\n"));
for (const [n, u] of [["sec", "https://www.sec.gov/privacy"], ["bls", "https://www.bls.gov/opub/copyright-information.htm"], ["tre", "https://home.treasury.gov/subfooter/site-policies-and-notices"], ["bls-tos", "https://www.bls.gov/developers/termsOfService.htm"]]) await t("条件 " + n, u, {}, (s) => { const x = s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]*>/g, " ").replace(/\s+/g, " "); return [...x.matchAll(/.{0,260}(public information|public domain|copyright|further distributed|vouch).{0,320}/gi)].slice(0, 4).map((m) => m[0]).join("\n--\n"); });
