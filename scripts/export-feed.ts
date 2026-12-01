/**
 * research/experiments/*.json → research/feed.json (gentaron.feed/1)。
 *
 * ハブのナレッジベースが registry の `feed` からこれを毎日読む。
 * 実験がまだ 1 件も無ければ items は空のまま出す (空を「何かある」ように見せない)。
 * 生の相場レジームは Worker の GET /api/feed が出す (ここでは扱わない)。
 *
 * 実行: npm run export:feed
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildFeed, experimentItem, withItemsSha256 } from "../src/feed.ts";
import type { ExperimentRecord } from "../src/feed.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "research", "experiments");

const records: ExperimentRecord[] = (existsSync(DIR) ? readdirSync(DIR) : [])
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), "utf8")) as ExperimentRecord);

const items = records.map(experimentItem).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50);
// 生成時刻は「最新の実験の日付」。実行するたびに差分が出ないようにする
const generatedAt = items[0] ? `${items[0].date}T00:00:00Z` : "1970-01-01T00:00:00Z";
const feed = await withItemsSha256(buildFeed(items, generatedAt));
writeFileSync(join(ROOT, "research", "feed.json"), `${JSON.stringify(feed, null, 2)}\n`);
console.log(`research/feed.json: ${items.length} items`);
