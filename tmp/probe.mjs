import { useRegistryForTesting } from "../src/compliance/rights.ts";
import { clearedRegistry } from "../test/helpers.ts";
import { captureEconomy, readPart, loadCompany } from "../src/fast/economy.ts";
import { fast } from "../src/fast/facts.ts";
import { AnalyticsStore } from "../src/storage.ts";
console.log("### START");
useRegistryForTesting(clearedRegistry());
const data = new Map(); const store = new AnalyticsStore({ storage: { get: async (k) => data.get(k), put: async (k, v) => void data.set(k, v) } });
const env = { STORE: { idFromName: (n) => n, get: () => ({ fetch: (u, i) => store.fetch(new Request(u, i)) }) } };
let at = Date.now();
console.log(JSON.stringify(await captureEconomy(env)), Date.now() - at, "ms");
for (let i = 0; i < 4; i++) console.log(JSON.stringify(await captureEconomy(env, new Date(), ["companies"])));
for (const p of ["us-rates", "us-labor", "euro", "world", "companies"]) console.log("JSON", p, JSON.stringify(await readPart(env, p)));
const get = async (p) => { try { return Response.json(p.startsWith("/api/economy/") ? await readPart(env, p.slice(13)) : await loadCompany(p.split("/").at(-1))); } catch (e) { console.log("ERR", p, e.message); return new Response("{}", { status: 404 }); } };
at = Date.now(); console.log(await fast(["us:rates", "us:prices", "us:jobs", "eu:rates", "fx:USDJPY", "fx:MYRJPY", "fx:EURJPY", "country:JP", "country:US", "country:MY"], get), Date.now() - at, "ms");
for (const set of [["AAPL", "NVDA", "JPM", "TM", "TSLA"], ["KO", "V", "BRK.B", "SONY", "INTC"], ["GOOGL", "COST", "WMT", "AMZN", "AVGO"]]) { at = Date.now(); console.log(await fast(set.map((s) => "stock:" + s), get), Date.now() - at, "ms"); }
