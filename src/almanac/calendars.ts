import { findMoonPhase, findSunLongitude, julianDay, norm360, sunLongitude } from "./astro.ts";

/**
 * 暦の計算。どれも日付だけから決まり、外部データを使わない。
 * 日付の境界は日本時間 (JST = UTC+9)。
 */

const JST = 9 * 3600000;
const DAY = 86400000;

/** JST の暦日 (YYYY-MM-DD) */
export function jstDate(ms: number): string {
  return new Date(ms + JST).toISOString().slice(0, 10);
}
/** JST の暦日の 0 時 (UTC ミリ秒) */
export function jstMidnight(ms: number): number {
  return Math.floor((ms + JST) / DAY) * DAY - JST;
}
/** 暦日の通し番号 (JST)。差を取れば日数になる */
const jstDayNumber = (ms: number) => Math.floor((ms + JST) / DAY);

/* ---- 二十四節気 ---- */
export const SEKKI = [
  "春分", "清明", "穀雨", "立夏", "小満", "芒種", "夏至", "小暑", "大暑", "立秋", "処暑", "白露",
  "秋分", "寒露", "霜降", "立冬", "小雪", "大雪", "冬至", "小寒", "大寒", "立春", "雨水", "啓蟄",
] as const;

/** いまの節気 (直近に過ぎたもの) と次の節気 */
export function solarTerms(ms: number) {
  const lon = sunLongitude(ms);
  const idx = Math.floor(lon / 15);
  const nextLon = ((idx + 1) * 15) % 360;
  const next = findSunLongitude(ms, nextLon);
  const startedAt = findSunLongitude(ms - 20 * DAY, idx * 15);
  return {
    sunLongitude: lon,
    current: { name: SEKKI[idx], longitude: idx * 15, startedAt: new Date(startedAt).toISOString() },
    next: { name: SEKKI[(idx + 1) % 24], longitude: nextLon, at: new Date(next).toISOString() },
  };
}

/* ---- 黄道十二宮 (トロピカル) ---- */
export const SIGNS = ["牡羊座", "牡牛座", "双子座", "蟹座", "獅子座", "乙女座", "天秤座", "蠍座", "射手座", "山羊座", "水瓶座", "魚座"] as const;
export const signOf = (lon: number) => SIGNS[Math.floor(norm360(lon) / 30)];
export const degreeInSign = (lon: number) => norm360(lon) % 30;

/* ---- 干支 ---- */
const STEMS = "甲乙丙丁戊己庚辛壬癸";
const BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const BRANCH_ANIMALS = ["鼠", "牛", "虎", "兎", "竜", "蛇", "馬", "羊", "猿", "鶏", "犬", "猪"];
export const kanshi = (i: number) => {
  const n = ((i % 60) + 60) % 60;
  return { index: n, name: STEMS[n % 10] + BRANCHES[n % 12], animal: BRANCH_ANIMALS[n % 12] };
};

/** JST 暦日のユリウス日番号 (正午基準の整数) */
function jdnOfJstDate(ms: number): number {
  return Math.floor(julianDay(jstMidnight(ms) + JST) + 0.5);
}

/** 日の干支。2000-01-01 = 戊午 から逆算した定数 49 を使う */
export const dayKanshi = (ms: number) => kanshi(jdnOfJstDate(ms) + 49);

/** 年の干支。年の境界は立春 (太陽黄経 315°) に置く (四柱推命などの慣行) */
export function yearKanshi(ms: number) {
  const y = Number(jstDate(ms).slice(0, 4));
  const risshun = findSunLongitude(Date.UTC(y, 0, 15), 315);
  const year = ms < risshun ? y - 1 : y;
  return { ...kanshi(year - 4), year, boundary: "立春" };
}

/* ---- 旧暦と六曜 ---- */
export const ROKUYO = ["大安", "赤口", "先勝", "友引", "先負", "仏滅"] as const;

/** 朔 (新月) を含む JST 暦日を、その太陰月の 1 日とする */
function lunationStart(ms: number): number {
  // ms の JST 暦日の終わりまでに起きた直近の朔
  const endOfDay = jstMidnight(ms) + DAY - 1;
  return findMoonPhase(endOfDay, 0, -1);
}

/** 中気の黄経 → 月番号。冬至 (270°) を含む月が 11 月 */
const monthOfChuki = (lon: number) => ((((lon - 270) / 30 + 10) % 12) + 12) % 12 + 1;

/** 太陰月 [朔の日, 次の朔の日) に含まれる中気 (太陽黄経が 30 の倍数) から月番号を決める */
function lunarMonthNumber(newMoon: number, depth = 0): { month: number; leap: boolean } {
  const startDay = jstDayNumber(newMoon);
  const endDay = jstDayNumber(findMoonPhase(newMoon + 5 * DAY, 0, 1));
  const lon = sunLongitude(newMoon);
  // 朔の瞬間より前でも、朔と同じ暦日に入った中気はこの月に属する
  const candidates = [Math.floor(lon / 30) * 30, (Math.floor(lon / 30) + 1) * 30 % 360];
  for (const target of candidates) {
    const at = findSunLongitude(newMoon - 2 * DAY, target);
    const d = jstDayNumber(at);
    if (d >= startDay && d < endDay) return { month: monthOfChuki(target), leap: false };
  }
  // 中気を含まない月は閏月。前の月の番号を引き継ぐ
  if (depth > 2) return { month: monthOfChuki(candidates[0]), leap: true };
  const prev = findMoonPhase(newMoon - 5 * DAY, 0, -1);
  return { month: lunarMonthNumber(prev, depth + 1).month, leap: true };
}

export function lunisolar(ms: number) {
  const nm = lunationStart(ms);
  const day = jstDayNumber(ms) - jstDayNumber(nm) + 1;
  const { month, leap } = lunarMonthNumber(nm);
  return { month, day, leap, rokuyo: ROKUYO[(month + day) % 6] };
}

/* ---- マヤ暦 (ツォルキン 260 日) ---- */
const TZOLKIN = ["イミシュ", "イク", "アクバル", "カン", "チクチャン", "キミ", "マニク", "ラマト", "ムルク", "オク", "チュエン", "エブ", "ベン", "イシュ", "メン", "キブ", "カバン", "エツナブ", "カワク", "アハウ"];
/** GMT 相関 584283。2012-12-21 = 4 アハウ */
export function tzolkin(ms: number) {
  const k = jdnOfJstDate(ms) - 584283;
  const number = ((((k + 3) % 13) + 13) % 13) + 1;
  const sign = TZOLKIN[(((k + 19) % 20) + 20) % 20];
  return { number, sign, name: `${number} ${sign}`, correlation: "GMT 584283" };
}

/* ---- 数秘術 (その日のユニバーサル・デイ・ナンバー) ---- */
export function dayNumber(ms: number): number {
  let n = jstDate(ms).replace(/-/g, "").split("").reduce((a, c) => a + Number(c), 0);
  while (n > 9 && n !== 11 && n !== 22) n = String(n).split("").reduce((a, c) => a + Number(c), 0);
  return n;
}
