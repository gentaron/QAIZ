/**
 * SNS フィードの実物を取ってきて test/fixtures/social/ に保存する。
 *
 *   node scripts/probe-social.ts
 *
 * ネットワークにつながる手元の PC で実行する (クラウドの開発環境からは外に出られないことがある)。
 * 保存した応答をパーサに通して件数を表示する。0 件なら形式が想定と違うので、
 * パーサを直す前に保存されたファイルを目で見ること。
 *
 * 件数が出たフィードは src/datasources/social.ts の verified を true にし、
 * test/calendar-social.test.ts の「verified=false のまま」のテストを実物ベースのテストに置き換える。
 */
import fs from "node:fs";
import path from "node:path";
import { SOCIAL_FEEDS, parseSocialFeed } from "../src/datasources/social.ts";

const dir = path.join(import.meta.dirname, "..", "test", "fixtures", "social");
fs.mkdirSync(dir, { recursive: true });

for (const f of SOCIAL_FEEDS) {
  try {
    const res = await fetch(f.url, { headers: { "User-Agent": "QAIZ/1.0 (research dashboard)", Accept: "application/rss+xml, application/atom+xml, */*" } });
    const body = await res.text();
    const file = path.join(dir, `${f.id}.xml`);
    fs.writeFileSync(file, body);
    const posts = parseSocialFeed(body, f);
    console.log(`${res.status} ${f.id.padEnd(22)} ${String(posts.length).padStart(3)} 件  ${posts[0]?.text.slice(0, 60) ?? "(読めない)"}  → ${path.relative(process.cwd(), file)}`);
  } catch (e) {
    console.log(`ERR ${f.id.padEnd(22)} ${(e as Error).message}`);
  }
}
