console.log("### START");
for (const [t, cik] of [["AMZN","0001018724"],["AVGO","0001730168"],["JPM","0000019617"]]) {
  const r = await fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { headers: { "User-Agent": "Hyper Red Cloud Labs QAIZ (+https://minaeureka.fyi/legal/contact)" } });
  const g = (await r.json()).facts["us-gaap"];
  for (const [k, v] of Object.entries(g)) if (/^(Revenue|SalesRevenue|NetIncomeLoss$|ProfitLoss$|InterestAndNon)/.test(k)) { const u = v.units.USD?.filter((f) => f.start).at(-1); if (u && u.end > "2026-06") console.log(t, k, u.start, u.end, u.val, u.form); }
}
