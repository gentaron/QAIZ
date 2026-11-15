import { PLANETS, elongation, findMoonPhase, moonLongitude, nextStation, planetLongitude, planetSpeed, sunLongitude } from "./astro.ts";
import type { Planet } from "./astro.ts";
import { dayKanshi, dayNumber, degreeInSign, jstDate, lunisolar, signOf, solarTerms, tzolkin, yearKanshi } from "./calendars.ts";
import { hexagramOfDay, tarotOfDay } from "./oracle.ts";

/**
 * 暦と象徴 — 天文計算・暦法・占術の「その日の状態」をまとめる。
 *
 * 位置づけ (必ず守る):
 *   - **市場の見通しにもファクターにも入れない。** 観測ボードと同じ扱い。
 *     相場との関係を主張するなら、lab で事前登録した仮説として検証してからにする
 *     (research/hypotheses/H003_lunar.md)
 *   - 天文量 (月相・節気・惑星の位置と逆行) は計算で決まる事実。
 *     占術 (タロット・易・数秘・占星術の解釈) は文化的な象徴で、事実でも予測でもない。
 *     画面ではこの 2 つを分けて出す
 *   - 外部データを使わないので、いつでも再計算でき PIT 記録は不要
 */

const PLANET_JA: Record<Planet, string> = { mercury: "水星", venus: "金星", mars: "火星", jupiter: "木星", saturn: "土星" };
const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString();

const PHASES: [number, string][] = [[0, "新月"], [90, "上弦"], [180, "満月"], [270, "下弦"]];

function moonState(ms: number) {
  const e = elongation(ms);
  const prevNew = findMoonPhase(ms, 0, -1);
  const name =
    e < 6 || e > 354 ? "新月" : e < 84 ? "三日月〜上弦前" : e < 96 ? "上弦" : e < 174 ? "上弦〜満月前" :
    e < 186 ? "満月" : e < 264 ? "満月〜下弦前" : e < 276 ? "下弦" : "下弦〜新月前";
  const lon = moonLongitude(ms);
  return {
    elongation: e,
    illumination: (1 - Math.cos((e * Math.PI) / 180)) / 2,
    ageDays: (ms - prevNew) / DAY,
    phaseName: name,
    waxing: e < 180,
    sign: signOf(lon),
    nextPhases: PHASES.map(([deg, label]) => ({ label, at: iso(findMoonPhase(ms, deg, 1)) }))
      .sort((a, b) => a.at.localeCompare(b.at)),
  };
}

export interface AlmanacEvent { at: string; kind: "moon" | "sekki" | "station" | "ingress"; title: string }

/** from から days 日以内の天文イベント (朔望・節気・惑星の留) */
export function astroEvents(from: number, days: number): AlmanacEvent[] {
  const to = from + days * DAY;
  const out: AlmanacEvent[] = [];
  for (const [deg, label] of PHASES) {
    let t = findMoonPhase(from, deg, 1);
    while (t < to) {
      out.push({ at: iso(t), kind: "moon", title: label });
      t = findMoonPhase(t + 2 * DAY, deg, 1);
    }
  }
  let t = from;
  for (let i = 0; i < 30; i++) {
    const st = solarTerms(t);
    const at = Date.parse(st.next.at);
    if (at >= to) break;
    out.push({ at: st.next.at, kind: "sekki", title: `${st.next.name} (太陽黄経 ${st.next.longitude}°)` });
    t = at + DAY;
  }
  for (const p of PLANETS) {
    const s = nextStation(p, from, days);
    if (s && s.at < to) out.push({ at: iso(s.at), kind: "station", title: `${PLANET_JA[p]}が${s.turns === "retrograde" ? "逆行" : "順行"}に転じる` });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export function buildAlmanac(ms: number, horizonDays = 14) {
  const date = jstDate(ms);
  const sunLon = sunLongitude(ms);
  const planets = PLANETS.map((p) => {
    const lon = planetLongitude(p, ms);
    const speed = planetSpeed(p, ms);
    const station = nextStation(p, ms, 400);
    return {
      id: p,
      nameJa: PLANET_JA[p],
      longitude: lon,
      sign: signOf(lon),
      degree: degreeInSign(lon),
      speedPerDay: speed,
      retrograde: speed < 0,
      nextStation: station ? { at: iso(station.at), turns: station.turns } : null,
    };
  });
  const ls = lunisolar(ms);
  return {
    asOf: iso(ms),
    date,
    timezone: "Asia/Tokyo",
    method: "天文量は Meeus の低精度式と JPL の近似ケプラー要素で計算 (誤差: 太陽・月は数分、惑星の留は数時間)。占術は日付から決定論的に導出",
    sky: {
      sun: { longitude: sunLon, sign: signOf(sunLon), degree: degreeInSign(sunLon) },
      moon: moonState(ms),
      planets,
      solarTerm: solarTerms(ms),
    },
    calendars: {
      lunisolar: { ...ls, note: "旧暦 (天保暦の定気法を現行の慣行どおりに適用)。朔や中気が日付の境目に近い月は、公式の暦と 1 日ずれることがある" },
      dayKanshi: dayKanshi(ms),
      yearKanshi: yearKanshi(ms),
      tzolkin: tzolkin(ms),
      numerology: { dayNumber: dayNumber(ms), method: "西暦の年月日の数字を 1 桁 (11・22 は残す) になるまで足す" },
    },
    symbols: {
      tarot: tarotOfDay(date),
      iching: hexagramOfDay(date),
      drawMethod: "日付をハッシュして決める。同じ日は誰がいつ見ても同じ。市場データは参照しない",
    },
    events: astroEvents(ms, horizonDays),
    /** 相場との関係について、検証できる形で言われていること。すべて QAIZ では未検証 */
    hypotheses: [
      {
        id: "H003",
        claim: "新月前後は満月前後より株式リターンが高い (月相効果)",
        literature: "Dichev & Janes (2003) Lunar Cycle Effects in Stock Returns; Yuan, Zheng & Zhu (2006) Are Investors Moonstruck? Lunar Phases and Stock Returns, Journal of Empirical Finance",
        status: "QAIZ では未検証。事前登録のみ (research/hypotheses/H003_lunar.md)",
      },
      {
        id: null,
        claim: "水星逆行の期間は相場が荒れる",
        literature: "査読付きの実証研究を確認できていない",
        status: "検証対象にしていない (反証可能な形に定式化されたものが見当たらない)",
      },
    ],
  };
}
