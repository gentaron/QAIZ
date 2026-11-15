import test from "node:test";
import assert from "node:assert/strict";
import { findMoonPhase, findSunLongitude, nextStation, sunLongitude } from "../src/almanac/astro.ts";
import { dayKanshi, lunisolar, tzolkin, yearKanshi, jstDate } from "../src/almanac/calendars.ts";
import { hexagramOfDay, tarotOfDay } from "../src/almanac/oracle.ts";
import { buildAlmanac } from "../src/almanac/index.ts";

/*
 * 期待値はすべて公表済みの天文現象・暦 (計算式の外側の事実) から取っている。
 * 式の係数を 1 つ写し間違えると、ここが数時間〜数日ずれて落ちる。
 */
const H = 3600000;
const D = 24 * H;
const near = (actual: number, expected: string, tol: number, label: string) =>
  assert.ok(Math.abs(actual - Date.parse(expected)) <= tol, `${label}: ${new Date(actual).toISOString()} vs ${expected}`);

test("太陽: 2024 年の春分・冬至の時刻 (誤差 15 分以内)", () => {
  near(findSunLongitude(Date.UTC(2024, 2, 1), 0), "2024-03-20T03:06Z", 15 * 60000, "春分");
  near(findSunLongitude(Date.UTC(2024, 11, 1), 270), "2024-12-21T09:20Z", 15 * 60000, "冬至");
});

test("月: 2024 年の満月・新月 (日食) の時刻 (誤差 1 時間以内)", () => {
  near(findMoonPhase(Date.UTC(2024, 0, 20), 180), "2024-01-25T17:54Z", H, "満月");
  near(findMoonPhase(Date.UTC(2024, 3, 1), 0), "2024-04-08T18:21Z", H, "新月");
  // 後ろ向きの探索も同じ瞬間に着く
  near(findMoonPhase(Date.UTC(2024, 3, 10), 0, -1), "2024-04-08T18:21Z", H, "新月 (逆探索)");
});

test("惑星: 水星と火星の逆行の始まりと終わり (誤差 1 日以内)", () => {
  const cases: [Parameters<typeof nextStation>[0], number, string, string][] = [
    ["mercury", Date.UTC(2024, 2, 20), "2024-04-01T22:14Z", "2024-04-25T12:54Z"],
    ["mercury", Date.UTC(2025, 10, 1), "2025-11-09T19:01Z", "2025-11-29T17:38Z"],
    ["mars", Date.UTC(2024, 10, 20), "2024-12-06T23:33Z", "2025-02-24T02:00Z"],
  ];
  for (const [p, from, start, end] of cases) {
    const a = nextStation(p, from)!;
    assert.equal(a.turns, "retrograde");
    near(a.at, start, D, `${p} 逆行開始`);
    const b = nextStation(p, a.at + D)!;
    assert.equal(b.turns, "direct");
    near(b.at, end, D, `${p} 順行復帰`);
  }
});

test("旧暦: 旧正月は必ず先勝、既知の閏月を再現する", () => {
  const noonJst = (d: string) => Date.parse(`${d}T03:00:00Z`);
  for (const d of ["2024-02-10", "2025-01-29", "2026-02-17"]) {
    assert.deepEqual(lunisolar(noonJst(d)), { month: 1, day: 1, leap: false, rokuyo: "先勝" }, d);
  }
  // 2023 年は閏 2 月、2025 年は閏 6 月
  assert.deepEqual(lunisolar(noonJst("2023-03-22")), { month: 2, day: 1, leap: true, rokuyo: "友引" });
  assert.deepEqual(lunisolar(noonJst("2025-07-25")), { month: 6, day: 1, leap: true, rokuyo: "赤口" });
  assert.equal(lunisolar(noonJst("2025-08-23")).leap, false);
});

test("干支とマヤ暦: 基準日を再現する", () => {
  assert.equal(dayKanshi(Date.parse("2000-01-01T03:00:00Z")).name, "戊午");
  assert.equal(yearKanshi(Date.parse("2026-11-15T03:00:00Z")).name, "丙午");
  // 立春前は前年の干支
  assert.equal(yearKanshi(Date.parse("2026-01-15T03:00:00Z")).name, "乙巳");
  assert.equal(tzolkin(Date.parse("2012-12-21T03:00:00Z")).name, "4 アハウ");
});

test("日付の境界は JST: UTC で前日でも JST で翌日なら翌日として扱う", () => {
  // 2026-11-15 20:00 UTC = 2026-11-16 05:00 JST
  assert.equal(jstDate(Date.parse("2026-11-15T20:00:00Z")), "2026-11-16");
  const a = dayKanshi(Date.parse("2026-11-15T20:00:00Z")).index;
  const b = dayKanshi(Date.parse("2026-11-15T10:00:00Z")).index;
  assert.equal((a - b + 60) % 60, 1);
});

test("タロットと易: 同じ日なら同じ結果、日が違えば (たいてい) 違う。範囲を外れない", () => {
  assert.deepEqual(tarotOfDay("2026-11-15"), tarotOfDay("2026-11-15"));
  assert.deepEqual(hexagramOfDay("2026-11-15"), hexagramOfDay("2026-11-15"));
  const names = new Set<string>();
  for (let i = 0; i < 400; i++) {
    const d = new Date(Date.UTC(2026, 0, 1) + i * D).toISOString().slice(0, 10);
    const t = tarotOfDay(d);
    const h = hexagramOfDay(d);
    assert.ok(t.name && t.keywords, d);
    assert.ok(h.number >= 1 && h.number <= 64 && h.name, d);
    assert.ok(h.changingLine >= 1 && h.changingLine <= 6);
    names.add(t.name);
  }
  // 78 枚がほぼ全部出る (ハッシュが偏っていればここで落ちる)
  assert.ok(names.size >= 70, String(names.size));
});

test("暦と象徴は市場データを受け取らない (入力は時刻だけ)", () => {
  assert.equal(buildAlmanac.length, 1, "引数は時刻のみ (horizonDays は既定値つき)");
  const a = buildAlmanac(Date.parse("2026-11-15T11:00:00Z"));
  assert.equal(a.date, "2026-11-15");
  assert.ok(a.sky.sun.longitude > 225 && a.sky.sun.longitude < 240, "11 月中旬の太陽は蠍座 (黄経 225-240°)");
  assert.equal(a.sky.planets.find((p) => p.id === "mercury")?.retrograde, false, "2026-11-13 に順行へ戻った後");
  assert.ok(a.events.every((e, i, xs) => i === 0 || xs[i - 1].at <= e.at), "イベントは時刻順");
  assert.ok(sunLongitude(Date.now()) >= 0);
});
