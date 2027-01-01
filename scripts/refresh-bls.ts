/** BLS の数字を取り、前と変わっていたら configs/bls_snapshot.json を書き直す。.github/workflows/bls-snapshot.yml が毎日動かす */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BLS, parseBls } from "../src/fast/economy.ts";

const file = join(import.meta.dirname, "..", "configs", "bls_snapshot.json");
const now = new Date(), year = now.getUTCFullYear();
const res = await fetch("https://api.bls.gov/publicAPI/v1/timeseries/data/", {
  method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Hyper Red Cloud Labs QAIZ (+https://minaeureka.fyi/legal/contact)" },
  body: JSON.stringify({ seriesid: Object.values(BLS), startyear: String(year - 2), endyear: String(year) }), signal: AbortSignal.timeout(30_000),
});
if (!res.ok) throw new Error(`BLS HTTP ${res.status}`);
const data = parseBls(await res.json()), old = JSON.parse(readFileSync(file, "utf8"));
for (const [id, m] of Object.entries(data)) {
  // 1 系列でも欠けた回や、月が戻った回は採らない。前の値を残す
  if (!m || m.month < old.data[id].month) throw new Error(`${id}: ${m?.month ?? "値なし"} は前回 ${old.data[id].month} より悪い`);
}
if (JSON.stringify(data) === JSON.stringify(old.data)) console.log("変わっていない");
else {
  writeFileSync(file, JSON.stringify({ schema: "qaiz.bls-snapshot/1", retrievedAt: now.toISOString(), data }, null, 2) + "\n");
  console.log("更新した", data.cpi?.month, data.unemployment?.month);
}
