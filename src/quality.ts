import type { Instrument, InstrumentRecord, Snapshot } from "./types.ts";

/**
 * データ品質の集計。
 *
 * 見たいのは「このスナップショットの数字を、どこまで信じてよいか」。
 * 更新時刻が新しいことと、価格が新しいことは別なので、3 つを分けて測る。
 *
 *   取得からの経過時間 (ageHours) … 更新周期の実測値。設定値 (シャード数 × 15 分) と
 *                                    食い違えば、取得が失敗し続けている
 *   市場に追いついているか (markets) … 同じ地域・同じ種類の銘柄で確認できている最新の取引日に
 *                                    対して、何銘柄が古いままか
 *   古すぎる (stale)                 … 最後のバーが STALE_AFTER_DAYS 日より前。順位から外す
 *
 * 市場カレンダー (祝日・サマータイム) の表は持たない。祝日表は毎年ずれ、間違えると
 * 「休場なのに stale」と誤報する。代わりに **実際に届いたバーの日付** を基準にする:
 * 同じ市場の誰かが新しい取引日のバーを持っていれば、その市場はその日を引けている。
 */

export type Quality = NonNullable<Snapshot["meta"]["quality"]>;

const HOUR = 3_600_000;

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return Math.round(sorted[i] * 10) / 10;
}

function ageStats(records: InstrumentRecord[], now: number) {
  const ages = records
    .map((r) => (now - Date.parse(r.asOf)) / HOUR)
    .filter((x) => Number.isFinite(x) && x >= 0)
    .sort((a, b) => a - b);
  if (ages.length === 0) return undefined;
  return { p50: percentile(ages, 0.5), p90: percentile(ages, 0.9), max: percentile(ages, 1) };
}

/** 「同じ市場」の単位。地域と、株式系か否か (暗号資産・為替は週末も動く) */
function marketKey(i: Instrument): string | null {
  if (i.assetClass === "equity" || i.assetClass === "etf" || i.assetClass === "index") return i.region;
  return null;
}

/** 明らかにおかしい値を列挙する。**直さない** (推定で埋めると、おかしさが見えなくなる) */
export function findAnomalies(records: InstrumentRecord[]): Quality["anomalies"] {
  const out: NonNullable<Quality["anomalies"]> = [];
  for (const r of records) {
    const s = r.instrument.symbol;
    if (!(r.price.last > 0)) out.push({ symbol: s, kind: "価格が 0 以下", value: r.price.last });
    // 1 日で ±40% は、分割・併合の未調整か、別銘柄を掴んだ疑い (暗号資産と VIX は除く)
    const calm = r.instrument.assetClass !== "crypto" && r.instrument.symbol !== "^VIX";
    if (calm && typeof r.price.r1d === "number" && Math.abs(r.price.r1d) > 0.4) {
      out.push({ symbol: s, kind: "1 日で ±40% 超の変動 (分割の未調整の疑い)", value: r.price.r1d });
    }
    const pe = r.fundamentals?.forwardPE;
    if (typeof pe === "number" && (pe <= 0 || pe > 500)) {
      out.push({ symbol: s, kind: "予想 PER が 0 以下または 500 倍超", value: pe });
    }
    const trailing = r.fundamentals?.trailingPE;
    if (typeof trailing === "number" && (trailing <= 0 || trailing > 200)) {
      out.push({ symbol: s, kind: "実績 PER が 0 以下または 200 倍超 (割安評価に利用不可)", value: trailing });
    }
    const pb = r.fundamentals?.priceToBook;
    if (typeof pb === "number" && (pb < 0.05 || pb > 60)) {
      out.push({ symbol: s, kind: "PBR がスコア計算の定義域外 (0.05〜60倍)", value: pb });
    }
    const dy = r.fundamentals?.dividendYield;
    // 配当利回りが 1 を超えるのは、% (5.2) と比率 (0.052) の取り違えの形
    if (typeof dy === "number" && dy > 1) {
      out.push({ symbol: s, kind: "配当利回りが 100% 超 (% と比率の取り違えの疑い)", value: dy });
    }
  }
  return out.slice(0, 40);
}

export function computeQuality(
  records: Record<string, InstrumentRecord>,
  universe: Instrument[],
  now: number,
  isStale: (r: InstrumentRecord, now: number) => boolean,
  staleAfterDays: number
): Quality {
  const list = Object.values(records);
  const staleList = list.filter((r) => isStale(r, now));

  // 市場ごとの最新取引日。stale な銘柄は「市場の最新」の根拠にしない
  const latest = new Map<string, string>();
  for (const r of list) {
    const k = marketKey(r.instrument);
    if (!k || isStale(r, now)) continue;
    const d = r.dataQuality.lastBarDate;
    if (!latest.has(k) || d > latest.get(k)!) latest.set(k, d);
  }
  const tally = new Map<string, { atLatest: number; behind: number }>();
  for (const r of list) {
    const k = marketKey(r.instrument);
    if (!k || !latest.has(k)) {
      delete r.dataQuality.behindMarket;
      continue;
    }
    const behind = r.dataQuality.lastBarDate < latest.get(k)!;
    r.dataQuality.behindMarket = behind;
    const t = tally.get(k) ?? { atLatest: 0, behind: 0 };
    if (behind) t.behind++;
    else t.atLatest++;
    tally.set(k, t);
  }

  const equities = list.filter((r) => r.instrument.assetClass === "equity");
  const hot = list.filter((r) => ["benchmark", "macro", "sector-proxy"].includes(r.instrument.role));

  return {
    fresh: list.length - staleList.length,
    stale: staleList.length,
    missing: universe.length - list.length,
    staleAfterDays,
    oldestBarDate: list.reduce<string | null>(
      (a, r) => (a === null || r.dataQuality.lastBarDate < a ? r.dataQuality.lastBarDate : a),
      null
    ),
    staleSample: staleList.slice(0, 12).map((r) => r.instrument.symbol),
    ageHours: ageStats(list, now),
    hotAgeHours: ageStats(hot, now),
    markets: [...tally.entries()]
      .map(([region, t]) => ({ region, latestBar: latest.get(region)!, ...t }))
      .sort((a, b) => b.atLatest + b.behind - (a.atLatest + a.behind)),
    anomalies: findAnomalies(list),
    fundamentalsCoverage:
      equities.length > 0
        ? Math.round((equities.filter((r) => r.fundamentals).length / equities.length) * 1000) / 1000
        : null,
  };
}
