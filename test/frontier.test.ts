import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FRONTIER_SCHEMA, FRONTIER_SOURCES, FRONTIER_STALE_AFTER_MS,
  buildFrontierPayload, canonicalJson, fetchFrontier, fetchFrontierFeed, parseFrontierDigest, sha256Hex,
} from "../src/frontier.ts";
import { buildUnifiedObservation } from "../src/integration.ts";

/* 実物: 姉妹リポジトリの Python エンジンが書いた digest.json をそのまま置いてある */
const MPL_RAW = readFileSync(path.join(import.meta.dirname, "fixtures", "frontier", "math-physics.json"), "utf8");
const OE_RAW = readFileSync(path.join(import.meta.dirname, "fixtures", "frontier", "orbital.json"), "utf8");
const [MPL, OE] = FRONTIER_SOURCES;
const AT = (raw: string) => Date.parse(JSON.parse(raw).generated_at) + 3_600_000;

const serve = (bodies: Record<string, string>, init: { status?: number; type?: string } = {}) =>
  (async (input: RequestInfo | URL, opts?: RequestInit) => {
    assert.equal(opts?.redirect, "manual", "リダイレクトを追わない");
    const body = bodies[String(input)];
    if (body === undefined) throw new Error("unexpected host " + String(input));
    return new Response(body, { status: init.status ?? 200, headers: { "Content-Type": init.type ?? "text/plain; charset=utf-8" } });
  }) as typeof fetch;

/** items を書き換えたらハッシュも付け直す (正規の生成物に見せかけた別内容のテスト用) */
async function rehash(raw: string, edit: (d: Record<string, any>) => void): Promise<string> {
  const d = JSON.parse(raw);
  edit(d);
  d.items_sha256 = await sha256Hex(canonicalJson(d.items));
  return JSON.stringify(d);
}

test("frontier: Python 生成物のハッシュを TS で 1 バイト違わず再現できる (言語間パリティ)", async () => {
  for (const [def, raw] of [[MPL, MPL_RAW], [OE, OE_RAW]] as const) {
    const d = JSON.parse(raw);
    assert.equal(d.schema, FRONTIER_SCHEMA);
    assert.equal(await sha256Hex(canonicalJson(d.items)), d.items_sha256, def.repo);
    const got = await parseFrontierDigest(def, raw, AT(raw));
    assert.equal(got.status, "ok");
    assert.equal(got.integrity, "verified");
    assert.ok(got.items.length > 0 && got.items.length <= 30);
    assert.ok(got.items.every((x) => x.url.startsWith("https://")));
  }
});

test("frontier: 本文を 1 文字でも書き換えるとハッシュ不一致で全体を捨てる", async () => {
  const d = JSON.parse(MPL_RAW);
  d.items[0].title += "!";
  const got = await parseFrontierDigest(MPL, JSON.stringify(d), AT(MPL_RAW));
  assert.equal(got.status, "invalid");
  assert.equal(got.integrity, "mismatch");
  assert.deepEqual(got.items, [], "一部だけ見せない");
  const cut = JSON.parse(MPL_RAW);
  cut.items = cut.items.slice(0, 5);
  assert.equal((await parseFrontierDigest(MPL, JSON.stringify(cut), AT(MPL_RAW))).integrity, "mismatch");
});

test("frontier: 浮動小数を混ぜた digest は言語で表記が割れるので拒否する", async () => {
  const d = JSON.parse(MPL_RAW);
  d.items[0].rank_milli = 6.5;
  const got = await parseFrontierDigest(MPL, JSON.stringify(d), AT(MPL_RAW));
  assert.equal(got.status, "invalid");
});

test("frontier: 取り違え (別の radar・別の schema) と未来時刻を拒否する", async () => {
  // OE の正規の digest を MPL の枠で受け取っても通さない
  assert.equal((await parseFrontierDigest(MPL, OE_RAW, AT(OE_RAW))).status, "invalid");
  const schema = await rehash(MPL_RAW, (d) => { d.schema = "deeptech.radar/1"; });
  assert.equal((await parseFrontierDigest(MPL, schema, AT(MPL_RAW))).status, "invalid");
  const future = Date.parse(JSON.parse(MPL_RAW).generated_at) - 24 * 3_600_000;
  assert.equal((await parseFrontierDigest(MPL, MPL_RAW, future)).status, "invalid");
  assert.equal((await parseFrontierDigest(MPL, "<html>", AT(MPL_RAW))).status, "invalid");
});

test("frontier: 古い digest は鮮度注意にして、新しいものに見せない", async () => {
  const late = Date.parse(JSON.parse(MPL_RAW).generated_at) + FRONTIER_STALE_AFTER_MS + 60_000;
  const got = await parseFrontierDigest(MPL, MPL_RAW, late);
  assert.equal(got.status, "stale");
  assert.ok(got.ageHours! > 30);
});

test("frontier: 危険なリンク・不可視文字・未来の初出は個別に落とす", async () => {
  const gen = JSON.parse(MPL_RAW).generated_at;
  const raw = await rehash(MPL_RAW, (d) => {
    d.items[0].url = "javascript:alert(1)";
    d.items[1].url = "https://user:pass@example.org/";
    d.items[2].title = "a‮b​c\u0007d";
    d.items[3].first_seen = new Date(Date.parse(gen) + 86_400_000).toISOString();
    d.items[4].topics = ["ok-topic", "<script>", "UPPER"];
  });
  const got = await parseFrontierDigest(MPL, raw, AT(MPL_RAW));
  assert.equal(got.status, "ok");
  const ids = new Set(got.items.map((x) => x.id));
  const src = JSON.parse(raw).items;
  assert.ok(!ids.has(src[0].id) && !ids.has(src[1].id) && !ids.has(src[3].id));
  const cleaned = got.items.find((x) => x.id === src[2].id)!;
  assert.ok(!/[‮​\u0007]/.test(cleaned.title));
  assert.deepEqual(got.items.find((x) => x.id === src[4].id)!.topics, ["ok-topic"]);
});

test("frontier: 接続先は台帳に固定。HTML・HTTP エラー・ネットワーク断でも他のデータ源は返す", async () => {
  assert.equal(MPL.url, "https://raw.githubusercontent.com/gentaron/Mathematical-Physics-Lab-/HEAD/docs/radar/digest.json");
  const orbitalUrl = "https://orbieter.netlify.app/radar/digest.json";
  assert.equal(OE.url, orbitalUrl);
  const orbital = await fetchFrontierFeed(OE, AT(OE_RAW), serve({ [orbitalUrl]: OE_RAW }, { type: "application/json" }));
  assert.equal(orbital.status, "ok");
  assert.equal(orbital.integrity, "verified");
  assert.ok(orbital.items.length > 0);
  const wrongPath = { ...OE, url: orbitalUrl.replace("/radar/", "/other/") };
  assert.equal((await fetchFrontierFeed(wrongPath, AT(OE_RAW), serve({ [wrongPath.url]: OE_RAW }))).status, "invalid");
  const html = await fetchFrontierFeed(MPL, AT(MPL_RAW), serve({ [MPL.url]: MPL_RAW }, { type: "text/html" }));
  assert.equal(html.status, "invalid");
  const redirect = await fetchFrontierFeed(MPL, AT(MPL_RAW), serve({ [MPL.url]: "" }, { status: 302 }));
  assert.equal(redirect.status, "unavailable");
  const tampered = { ...MPL, url: "https://evil.example/gentaron/Mathematical-Physics-Lab-/HEAD/digest.json" };
  assert.equal((await fetchFrontierFeed(tampered, AT(MPL_RAW), serve({}))).status, "invalid");

  const both = await fetchFrontier(AT(MPL_RAW), serve({ [MPL.url]: MPL_RAW }));
  assert.equal(both[0].status, "ok");
  assert.equal(both[1].status, "unavailable", "OE が落ちても MPL は見える");
});

test("frontier: 統合束に載るが、市場ファクターへの経路は閉じたまま", async () => {
  const feeds = [
    await parseFrontierDigest(MPL, MPL_RAW, AT(MPL_RAW)),
    await parseFrontierDigest(OE, OE_RAW, AT(MPL_RAW)),
  ];
  const offline = { status: "unavailable" as const, generatedAt: null, ageHours: null, sourceUrl: "", note: "", coverage: null, events: [], trends: [] };
  const u = buildUnifiedObservation(null, null, offline, AT(MPL_RAW), feeds);
  assert.equal(u.boundaries.researchToMarketFactors, "disabled");
  assert.equal((u.sources as Record<string, { integrity?: string }>).mpl.integrity, "verified");
  assert.equal(u.frontier.length, 2);
  assert.ok(u.frontier.every((f) => f.items.length <= 12));
  assert.equal(u.market, null, "市場データが無くても研究側は見える");
  const p = buildFrontierPayload(feeds, AT(MPL_RAW));
  assert.equal(p.schema, "qaiz.frontier/1");
  assert.equal(p.boundaries.topicToSectorMapping, "none");
  // 旧呼び出し (frontier 引数なし) も壊さない
  assert.deepEqual(buildUnifiedObservation(null, null, offline, AT(MPL_RAW)).frontier, []);
});
