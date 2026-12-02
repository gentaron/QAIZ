import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  SourceShapeError, gdacsUrl, parseGdacs, parseKp, parsePortWatch, parsePower, parseUsgs, portWatchUrl,
} from "../src/physical/sources.ts";
import type { DailyPoint } from "../src/physical/sources.ts";
import { SERIES_MAX_POINTS, latestValue, mergeEvents, mergeSeries, physicalExportPage } from "../src/physical/store.ts";
import { describeSeries, ratioSeries, sumSeries } from "../src/physical/features.ts";
import { buildBoard } from "../src/physical/board.ts";
import { CHOKEPOINTS, CHOKEPOINT_EXPOSURE, PORTS, SOLAR_SITES, distanceKm } from "../src/physical/catalog.ts";
import { PHYSICAL_SOURCES } from "../src/physical/registry.ts";
import { PHYSICAL_GROUPS, groupSeries } from "../src/physical/pipeline.ts";
import { PHYSICAL_CRON } from "../src/crons.ts";

/*
 * 現実世界のデータは「欠けている」ことが普通にある (AIS の受信漏れ、雲、公開の遅れ)。
 * ここで守りたいのは 3 つだけ:
 *   1. データ源の形が変わったら黙って通さず止まる
 *   2. 欠測を 0 (活動なし) と読まない
 *   3. 最初に見た値と時刻を、後から書き換えない
 * fixtures は 2026-11-13 に実物の API から取った応答そのもの。
 */

const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "physical", name), "utf8"));
const DAY = 86_400_000;
const day = (i: number, base = "2025-01-01") => new Date(Date.parse(`${base}T00:00:00Z`) + i * DAY).toISOString().slice(0, 10);
const flat = (n: number, v: (i: number) => number | null, base?: string): DailyPoint[] =>
  Array.from({ length: n }, (_, i) => ({ d: day(i, base), v: v(i) }));

/* ---------------- パーサ: 実物の応答 ---------------- */

test("PortWatch: 実物の応答から系列を作る", () => {
  const r = parsePortWatch(fx("portwatch_chokepoints.json"), "pw.chk", ["n_total", "n_tanker", "n_container"]);
  assert.equal(r.rows, 8);
  assert.equal(r.oldest, "2026-11-05");
  const suez = r.series.find((s) => s.id === "pw.chk.chokepoint1.n_total")!;
  assert.deepEqual(suez.points[suez.points.length - 1], { d: "2026-11-08", v: 43 });
  assert.equal(r.series.length, 6);
});

test("PortWatch: 列が消えた・エラーが返った応答は通さない", () => {
  const body = fx("portwatch_chokepoints.json");
  assert.throws(() => parsePortWatch(body, "pw.chk", ["n_total", "no_such_column"]), SourceShapeError);
  assert.throws(
    () => parsePortWatch({ error: { code: 400, message: "Invalid query" } }, "pw.chk", ["n_total"]),
    /API がエラーを返した/
  );
  // 条件に合う行が無いのは正常 (空の系列)。エラーとは区別する
  assert.equal(parsePortWatch({ features: [] }, "pw.chk", ["n_total"]).rows, 0);
});

test("PortWatch: 値が null の日は欠測として残す (0 隻にしない)", () => {
  const body = { features: [{ attributes: { date: "2026-11-08", portid: "chokepoint1", n_total: null } }] };
  const r = parsePortWatch(body, "pw.chk", ["n_total"]);
  assert.equal(r.series[0].points[0].v, null);
});

test("PortWatch: 問い合わせに不正な ID・日付を入れられない", () => {
  const q = { layer: "Daily_Chokepoints_Data" as const, metrics: ["n_total"], ids: ["chokepoint1"] };
  const where = new URL(portWatchUrl({ ...q, from: "2026-11-01" })).searchParams.get("where")!;
  assert.equal(where, "portid IN ('chokepoint1') AND date >= DATE '2026-11-01'");
  assert.throws(() => portWatchUrl({ ...q, ids: ["x' OR 1=1 --"] }));
  assert.throws(() => portWatchUrl({ ...q, from: "2026-11-01' OR '1'='1" }));
});

test("NASA POWER: 欠測の印 (-999) は null。0 にも -999 にもしない", () => {
  const series = parsePower(fx("nasa_power.json"), "mojave");
  const allsky = series.find((s) => s.id === "power.mojave.ALLSKY_SFC_SW_DWN")!;
  const byDay = new Map(allsky.points.map((p) => [p.d, p.v]));
  assert.equal(byDay.get("2026-11-03"), 3.4925);
  assert.equal(byDay.get("2026-11-04"), null, "まだ公開されていない日が数値になっている");
  assert.ok(allsky.points.every((p) => p.v === null || p.v >= 0), "-999 が値として残っている");
});

test("NASA POWER: 欠測の印が分からない応答は通さない", () => {
  const body = fx("nasa_power.json");
  delete body.header.fill_value;
  assert.throws(() => parsePower(body, "mojave"), /fill_value/);
});

test("USGS / GDACS: 実物の応答からイベントを作る", () => {
  const q = parseUsgs(fx("usgs_earthquakes.json"));
  assert.equal(q.length, 3);
  assert.ok(q[0].id.startsWith("usgs:"));
  assert.equal(q[0].kind, "earthquake");
  assert.ok(Math.abs(q[0].lat) <= 90 && Math.abs(q[0].lon) <= 180, "緯度と経度を取り違えている");
  assert.equal(q[0].t, new Date(1794195299466).toISOString());

  const g = parseGdacs(fx("gdacs.json"));
  assert.equal(g[0].kind, "cyclone");
  assert.equal(g[0].alert, "Red");
  assert.deepEqual(g[0].iso3, ["IND"]);
  assert.equal(g[0].t, "2026-11-01T00:00:00.000Z");
  assert.ok(gdacsUrl("2026-10-01", "2026-11-01").includes("TC;EQ;FL"));
});

test("GDACS: 規模 0 は「付いていない」(洪水)。0 として扱わない", () => {
  const body = fx("gdacs.json");
  body.features[0].properties.severitydata.severity = 0;
  assert.equal(parseGdacs(body)[0].magnitude, null);
});

test("Kp: 3 時間値を日ごとの最大にまとめる", () => {
  const kp = parseKp(fx("swpc_kp.json"));
  assert.equal(kp.id, "swpc.kp.daily_max");
  assert.ok(kp.points.length >= 1);
  assert.throws(() => parseKp([{ time_tag: "2026-11-13T00:00:00", Kp: "2.33" }]), SourceShapeError);
});

/* ---------------- ジャーナル ---------------- */

test("ジャーナル: 最初に見た値と時刻を残し、訂正は別に持つ", () => {
  const t1 = "2026-11-13T12:00Z";
  const s1 = mergeSeries(undefined, { id: "x", points: [{ d: "2026-11-08", v: 43 }] }, t1)!;
  assert.deepEqual(s1.points, [["2026-11-08", 43, t1]]);

  // 同じ値がもう一度届いても何も変わらない (書き込みも起きない)
  assert.equal(mergeSeries(s1, { id: "x", points: [{ d: "2026-11-08", v: 43 }] }, "2026-11-13T15:00Z"), null);

  // AIS の集計は後から増えることがある。最初に見えていた 43 は消さない
  const t2 = "2026-11-14T12:00Z";
  const s2 = mergeSeries(s1, { id: "x", points: [{ d: "2026-11-08", v: 47 }, { d: "2026-11-09", v: 40 }] }, t2)!;
  assert.deepEqual(s2.points[0], ["2026-11-08", 43, t1, 47, t2]);
  assert.equal(latestValue(s2.points[0]), 47);
  assert.deepEqual(s2.points[1], ["2026-11-09", 40, t2]);
});

test("ジャーナル: 遡って取り込んだ過去の点も、見た時刻は取り込んだ時刻になる", () => {
  // 収集を始める前の履歴を「当時から見えていた」ことにしない
  const now = "2026-11-13T12:00Z";
  const s = mergeSeries(undefined, { id: "x", points: [{ d: "2025-06-01", v: 10 }] }, now)!;
  assert.equal(s.points[0][2], now);
});

test("ジャーナル: 欠測だった日に値が届いても、欠測だった事実は残る", () => {
  const s1 = mergeSeries(undefined, { id: "x", points: [{ d: "2026-11-08", v: null }] }, "t1")!;
  const s2 = mergeSeries(s1, { id: "x", points: [{ d: "2026-11-08", v: 5 }] }, "t2")!;
  assert.deepEqual(s2.points[0], ["2026-11-08", null, "t1", 5, "t2"]);
});

test("ジャーナル: 保持数を超えたら古い点から落とす", () => {
  const s = mergeSeries(undefined, { id: "x", points: flat(SERIES_MAX_POINTS + 20, (i) => i) }, "t")!;
  assert.equal(s.points.length, SERIES_MAX_POINTS);
  assert.equal(s.points[0][0], day(20));
});

test("イベント: 同じ ID は最初に見たものを残す", () => {
  const e = parseUsgs(fx("usgs_earthquakes.json"));
  const a = mergeEvents(undefined, e, "t1")!;
  assert.equal(mergeEvents(a, e, "t2"), null);
  assert.ok(a.every((x) => x.at === "t1"));
});

/* ---------------- 特徴量 ---------------- */

test("特徴量: 欠測を 0 として数えない", () => {
  // 100 隻で一定、最後の 7 日のうち 2 日が欠測
  const pts = flat(400, (i) => (i === 396 || i === 398 ? null : 100));
  const f = describeSeries(pts, Date.parse(`${day(400)}T00:00:00Z`));
  assert.equal(f.days7, 5);
  assert.equal(f.level7, 100, "欠測日が 0 として平均に入っている");
  assert.equal(f.yoy, 0);
});

test("特徴量: 窓の有効日が足りなければ値を出さない", () => {
  const pts = flat(400, (i) => (i >= 393 && i !== 399 ? null : 100));
  const f = describeSeries(pts, Date.parse(`${day(400)}T00:00:00Z`));
  assert.equal(f.days7, 1);
  assert.equal(f.level7, null, "1 日ぶんの値から 7 日平均を作っている");
  assert.equal(f.yoy, null);
  assert.equal(f.zTrail, null);
});

test("特徴量: 前年同期比は季節の山を変化と読まない", () => {
  // 年周期の季節性だけがある系列 (前年と同じ形)。短期比は動くが、前年比は 0 に近い
  const pts = flat(800, (i) => 100 + 40 * Math.sin((2 * Math.PI * i) / 364));
  const f = describeSeries(pts, Date.parse(`${day(800)}T00:00:00Z`));
  assert.ok(Math.abs(f.yoy!) < 1e-9, `季節性を変化として拾っている: yoy=${f.yoy}`);
  assert.ok(Math.abs(f.vsPrev28!) > 0.01, "前提: 短期比は季節で動いている");
});

test("特徴量: 履歴が 1 年に満たなければ前年比は null、遅れは日数で出る", () => {
  const pts = flat(200, () => 50);
  const f = describeSeries(pts, Date.parse(`${day(205)}T00:00:00Z`));
  assert.equal(f.yoy, null);
  assert.equal(f.lagDays, 6);
  assert.equal(f.zTrail, null, "ばらつきゼロの系列に Z を付けている (0 除算)");
  assert.equal(describeSeries([], Date.now()).lastDate, null);
});

test("合計: 1 本でも欠けた日は合計を作らない (欠測を減少に見せない)", () => {
  const a = [{ d: "2026-11-01", v: 10 }, { d: "2026-11-02", v: 10 }, { d: "2026-11-03", v: 10 }];
  const b = [{ d: "2026-11-01", v: 5 }, { d: "2026-11-02", v: null }];
  assert.deepEqual(sumSeries([a, b]), [{ d: "2026-11-01", v: 15 }]);
  assert.deepEqual(ratioSeries(a, [{ d: "2026-11-01", v: 0 }, { d: "2026-11-03", v: 4 }]), [{ d: "2026-11-03", v: 2.5 }]);
});

/* ---------------- 対応表とボード ---------------- */

test("対応表: ID は重複せず、対応先には必ず「逆の意味になる場合」が書いてある", () => {
  assert.equal(new Set(CHOKEPOINTS.map((c) => c.id)).size, 28);
  assert.equal(new Set(PORTS.map((p) => p.id)).size, PORTS.length);
  assert.equal(new Set(SOLAR_SITES.map((s) => s.id)).size, SOLAR_SITES.length);
  for (const [id, e] of Object.entries(CHOKEPOINT_EXPOSURE)) {
    assert.ok(CHOKEPOINTS.some((c) => c.id === id), `対応表に無い海峡 ${id}`);
    assert.ok(e.ambiguity.length > 20, `${id}: 向きが一意でない理由が書かれていない`);
    assert.ok(e.links.length > 0);
    // 対応は符号を持たない (上がる・下がるを決めつけない)
    assert.ok(e.links.every((l) => Object.keys(l).sort().join() === "region,sector"));
  }
  assert.ok(Math.abs(distanceKm(35.68, 139.69, 34.69, 135.5) - 397) < 10, "東京–大阪の距離が合わない");
});

test("ボード: 観測と市場の値動きを並べるだけで、向きを言わない", () => {
  const now = Date.parse(`${day(420)}T00:00:00Z`);
  const series: Record<string, DailyPoint[]> = {};
  for (const c of CHOKEPOINTS) for (const m of ["n_total", "n_tanker", "n_container"]) {
    // ホルムズのタンカーだけ直近で半減
    series[`pw.chk.${c.id}.${m}`] = flat(418, (i) => (c.id === "chokepoint6" && m === "n_tanker" && i > 405 ? 20 : 40 + (i % 7)));
  }
  const sectors = [{ region: "US", sector: "energy", r1m: 0.031, r3m: 0.08 }] as never;
  const board = buildBoard(series, [], { sectors, outlook: null }, now);
  assert.equal(board.status, "hypothesis-unverified");

  const hormuz = board.items.find((i) => i.id === "pw.chk.chokepoint6.n_tanker")!;
  assert.equal(hormuz.notable, true);
  assert.ok(hormuz.feature.yoy! < -0.4);
  const us = hormuz.exposure!.market.find((m) => m.region === "US" && m.sector === "energy")!;
  assert.equal(us.r3m, 0.08, "市場側の事実が並んでいない");
  // 市場データが無いセクターは null (0 で埋めない)
  assert.equal(hormuz.exposure!.market.find((m) => m.region === "JP")!.r3m, null);
  // 目立つ項目が上に来る
  assert.equal(board.items[0].notable, true);

  const text = JSON.stringify(board);
  for (const word of ["買い", "売り", "上昇確率", "勝て", "儲か"]) {
    assert.ok(!text.includes(word), `ボードが売買・確率の言葉を使っている: ${word}`);
  }
  // 合計の系列は 28 か所ぶん揃っている
  assert.ok(board.items.some((i) => i.id === "pw.chk.all.n_total" && i.feature.level7! > 28 * 40));
});

test("ボード: まだ 1 点も無い系列は出さない / 産業の集積地に近い地震だけ対応を出す", () => {
  const now = Date.parse("2026-11-13T00:00:00Z");
  const ev = (id: string, lat: number, lon: number) => ({
    id, source: "usgs" as const, kind: "earthquake" as const, t: "2026-11-10T00:00:00.000Z", at: "2026-11-10T00:10Z",
    title: id, lat, lon, magnitude: 6.5, alert: "green", iso3: [], url: null,
  });
  const board = buildBoard({}, [ev("near-hsinchu", 24.9, 121.2), ev("mid-pacific", 0, -150)], { sectors: [], outlook: null }, now);
  assert.equal(board.items.length, 0);
  assert.equal(board.events[0].id, "near-hsinchu");
  assert.ok(board.events[0].near.length > 0 && board.events[0].market.some((m) => m.sector === "semis"));
  assert.deepEqual(board.events[1].near, []);
  assert.deepEqual(board.events[1].market, [], "近くに集積地が無いのに産業と結びつけている");
});

/* ---------------- 台帳と配線 ---------------- */

test("台帳: 接続済みはキー不要のものだけ。有料には無料の代替と限界が書いてある", () => {
  assert.equal(new Set(PHYSICAL_SOURCES.map((s) => s.id)).size, PHYSICAL_SOURCES.length);
  for (const s of PHYSICAL_SOURCES) {
    assert.ok(s.doesNotMeasure.length > 0, `${s.id}: 測っていないものが書かれていない`);
    if (s.status === "live") assert.ok(s.terms.includes("キー不要"), `${s.id}: キーが要るデータ源を接続している`);
    if (s.status === "paid") assert.ok(s.terms.includes("代替"), `${s.id}: 無料の代替の検討が書かれていない`);
  }
  // ボードが使うデータ源は、すべて台帳で live になっている
  const live = new Set(PHYSICAL_SOURCES.filter((s) => s.status === "live").map((s) => s.id));
  for (const g of PHYSICAL_GROUPS) for (const src of groupSeries(g).sources) assert.ok(live.has(src), src);
});

test("配線: 物理データの cron 式が wrangler.toml と一致し、1 グループが無料枠に収まる", () => {
  const toml = fs.readFileSync(path.join(import.meta.dirname, "..", "wrangler.toml"), "utf8");
  assert.ok(toml.includes(`"${PHYSICAL_CRON}"`), "wrangler.toml の crons に物理データの式が無い");
  // 1 グループの系列を 1 回で読む量 (430 点 × ~40 バイト) が DO の読み出しとして重すぎない
  for (const g of PHYSICAL_GROUPS) assert.ok(groupSeries(g).ids.length <= 100, `${g}: 系列が多すぎる`);
  // PortWatch は 1 回 1,000 行まで。直近ぶんの問い合わせが上限に当たらない
  assert.ok(CHOKEPOINTS.length * 30 <= 1000 && PORTS.length * 30 <= 1000);
});

/* ---------------- 歴史的な正常水準 ---------------- */

test("基準: 週の数え方が lab 側の式 (通日 − 1) // 7 と一致する", async () => {
  const { weekIndex } = await import("../src/physical/baseline.ts");
  assert.equal(weekIndex("2026-01-01"), 0);
  assert.equal(weekIndex("2026-01-07"), 0);
  assert.equal(weekIndex("2026-01-08"), 1);
  assert.equal(weekIndex("2026-12-31"), 52);
  assert.equal(weekIndex("2024-12-31"), 52, "うるう年の最終日が 53 週目に出ている");
});

test("基準: 以前から続く異常を、直近の変化が小さいからといって正常としない", async () => {
  const { compareToBaseline } = await import("../src/physical/baseline.ts");
  // 2026-11 に実際に観測した形: ホルムズ海峡のタンカー通航は 1 日 1 隻前後で横ばい。
  // 直前 28 日比は +17% (回復に見える) が、2019 年以降の正常水準は 1 日 40 隻超
  const h = compareToBaseline("pw.chk.chokepoint6.n_tanker", 1.0, "2026-11-08")!;
  assert.ok(h.median > 35, `正常水準 ${h.median}`);
  assert.ok(h.ratio < -0.9, `乖離率 ${h.ratio}`);
  assert.ok(h.z! < -5);
  assert.equal(h.years, 7);
});

test("基準: 基準が無い系列・基準期間内の日付は「基準不足」(null)。正常とは言わない", async () => {
  const { BASELINE_USE_AFTER, compareToBaseline } = await import("../src/physical/baseline.ts");
  assert.equal(compareToBaseline("no.such.series", 10, "2026-11-08"), null);
  assert.equal(compareToBaseline("pw.chk.chokepoint6.n_tanker", null, "2026-11-08"), null);
  // 基準を作った期間の中の日を、その基準で判定しない (自分を含む分布との比較になる)
  assert.ok(BASELINE_USE_AFTER > "2025-06-01");
  assert.equal(compareToBaseline("pw.chk.chokepoint6.n_tanker", 1.0, "2025-06-01"), null);
});

test("構造変化: 途中で水準が落ちてそのままの系列から、段差の時期を見つける", async () => {
  const { detectLevelShift } = await import("../src/physical/baseline.ts");
  const file = {
    period: { first_year: 2019, last_year: 2025 },
    use_after: "2026-01-01",
    throughput_share: {},
    series: { x: { years: [2019, 2025] as [number, number], weeks: Array.from({ length: 53 }, () => [100, 5, 7] as [number, number, number]) } },
  };
  const stepDay = 140;
  const pts = flat(300, (i) => (i < stepDay ? 100 : 40) + (i % 5), "2026-01-01");
  const s = detectLevelShift("x", pts, file)!;
  assert.ok(Math.abs(Date.parse(s.since) - Date.parse(day(stepDay, "2026-01-01"))) <= 10 * DAY, `段差の時期 ${s.since}`);
  assert.ok(s.before > -0.05 && s.after < -0.5, JSON.stringify(s));

  // 段差の無い系列・季節性だけの系列からは何も返さない
  assert.equal(detectLevelShift("x", flat(300, (i) => 100 + (i % 5), "2026-01-01"), file), null);
  // 履歴が短ければ判定しない
  assert.equal(detectLevelShift("x", flat(60, (i) => (i < 30 ? 100 : 40), "2026-01-01"), file), null);
});

test("ボード: 異常は 4 つの軸で別々に持ち、市場との関係は未検証と明示する", () => {
  const now = Date.parse("2026-11-14T00:00:00Z");
  const series: Record<string, DailyPoint[]> = {
    // ホルムズ: ずっと 1 隻前後 (前年同期比も直前比も 0 に近い)
    "pw.chk.chokepoint6.n_tanker": flat(420, (i) => 1 + (i % 3 === 0 ? 1 : 0), "2025-09-20"),
    // 基準の無い系列
    "swpc.kp.daily_max": flat(420, (i) => 2 + (i % 4), "2025-09-20"),
  };
  const board = buildBoard(series, [], { sectors: [], outlook: null }, now);
  const hormuz = board.items.find((i) => i.id === "pw.chk.chokepoint6.n_tanker")!;
  assert.ok(Math.abs(hormuz.feature.vsPrev28 ?? 0) < 0.2, "前提: 直近の変化は小さい");
  assert.equal(hormuz.notable, true, "以前から続く異常を、直近の変化が小さいので見逃している");
  assert.equal(hormuz.anomaly.statistical.baseline, "ok");
  assert.ok(hormuz.anomaly.statistical.histRatio! < -0.9);
  assert.ok(hormuz.anomaly.throughputShare! > 0.01 && hormuz.anomaly.throughputShare! < 0.5);
  assert.equal(hormuz.anomaly.marketRelevance, "unverified");

  const kp = board.items.find((i) => i.id === "swpc.kp.daily_max")!;
  assert.equal(kp.anomaly.statistical.baseline, "insufficient");
  assert.equal(kp.anomaly.statistical.histRatio, null, "基準が無いのに乖離率が入っている");
  assert.equal(kp.historical, null);
  assert.equal(kp.anomaly.throughputShare, null);
  assert.equal(board.coverage.withBaseline, 1);
});


test("物理観測: 系列ID順にページングし、上限を強制する", () => {
  const idx = {
    series: Object.fromEntries(["p.c", "p.a", "p.b", "p.d"].map((id) => [id, { n: 1, first: "2026-11-01", last: "2026-11-01", lastAt: "2026-11-02T00:00:00Z" }])),
    cursor: 0, runs: 0, lastRunAt: null, groups: {},
  };
  assert.deepEqual(physicalExportPage(idx, null, 2), {
    ids: ["p.a", "p.b"], nextAfter: "p.b", totalSeries: 4,
  });
  assert.deepEqual(physicalExportPage(idx, "p.b", 2), {
    ids: ["p.c", "p.d"], nextAfter: null, totalSeries: 4,
  });
  assert.equal(physicalExportPage(idx, null, 99).ids.length, 4);
});
