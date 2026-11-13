import { REGION_META, SECTOR_META } from "../config/index.ts";
import type { OutlookBoard, RegionId, SectorAggregate, SectorId } from "../types.ts";
import {
  CHOKEPOINTS, CHOKEPOINT_EXPOSURE, EVENT_EXPOSURE, HUBS, PORTS, PORT_EXPOSURE, SOLAR_EXPOSURE, SOLAR_SITES,
  distanceKm, portLinks, solarLinks,
} from "./catalog.ts";
import type { Exposure, ExposureLink } from "./catalog.ts";
import { describeSeries, ratioSeries, sumSeries } from "./features.ts";
import type { SeriesFeature } from "./features.ts";
import type { DailyPoint } from "./sources.ts";
import type { StoredEvent } from "./store.ts";

/**
 * 観測ボード — 現実世界の観測を「いつもと比べてどうか」に直し、関係しうる産業の
 * 市場の値動きと **並べて** 見せる。
 *
 * 並べるだけで、結びつけない。「通航が減った。だからエネルギー株は上がる」とは言わない。
 * 言えるのは「通航が前年同期より 30% 少ない」「同じ時期にエネルギーセクターは 3 ヶ月で
 * +8% だった」という 2 つの事実まで。その間に関係があるかどうかは、観測を貯めてから
 * 研究ラボで検証する (lab/qaiz_lab/physical.py)。
 *
 * だからこのボードの値は、セクター見通し (13 本の柱) には一切入れていない。
 */

export const BOARD_SCHEMA = "qaiz.physical/1";

/** 「目立つ」とみなす水準。画面で上に出すためだけの目印で、売買の合図ではない */
export const NOTABLE_Z = 2;
export const NOTABLE_YOY = 0.15;

export interface MarketSide {
  region: RegionId;
  sector: SectorId;
  label: string;
  /** そのセクターの直近の値動き (市場側の事実)。取れていなければ null */
  r1m: number | null;
  r3m: number | null;
  /** セクター見通しの合成 Z (あれば) */
  outlookZ: number | null;
}

export interface BoardItem {
  id: string;
  domain: string;
  source: string;
  title: string;
  unit: string;
  /** 何を足し合わせた・割った値か (単独の系列なら空) */
  basis: string;
  feature: SeriesFeature;
  notable: boolean;
  /** 関係しうる産業との対応 (仮説。符号は持たない) */
  exposure: { mechanism: string; ambiguity: string; market: MarketSide[] } | null;
}

export interface BoardEvent {
  id: string;
  source: string;
  kind: string;
  t: string;
  /** 初めて見た時刻 */
  at: string;
  title: string;
  magnitude: number | null;
  alert: string | null;
  url: string | null;
  /** 近くにある産業の集積地 (300 km 以内)。無ければ空 */
  near: { hub: string; km: number }[];
  market: MarketSide[];
}

export interface PhysicalBoard {
  schema: typeof BOARD_SCHEMA;
  generatedAt: string;
  status: "hypothesis-unverified";
  note: string;
  items: BoardItem[];
  events: BoardEvent[];
  eventsNote: string;
  coverage: { series: number; withYoy: number; oldest: string | null; newest: string | null };
}

export interface MarketContext {
  sectors: SectorAggregate[];
  outlook: OutlookBoard | null;
}

function marketSide(links: ExposureLink[], ctx: MarketContext): MarketSide[] {
  const seen = new Set<string>();
  const out: MarketSide[] = [];
  for (const l of links) {
    const key = `${l.region}/${l.sector}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const agg = ctx.sectors.find((s) => s.region === l.region && s.sector === l.sector);
    const row = ctx.outlook?.all.find((r) => r.region === l.region && r.sector === l.sector);
    out.push({
      region: l.region,
      sector: l.sector,
      label: `${REGION_META[l.region]?.nameJa ?? l.region} ${SECTOR_META[l.sector]?.nameJa ?? l.sector}`,
      r1m: agg?.r1m ?? null,
      r3m: agg?.r3m ?? null,
      outlookZ: row?.z ?? null,
    });
  }
  return out;
}

function isNotable(f: SeriesFeature): boolean {
  return (f.zTrail !== null && Math.abs(f.zTrail) >= NOTABLE_Z) || (f.yoy !== null && Math.abs(f.yoy) >= NOTABLE_YOY);
}

function item(
  base: Omit<BoardItem, "feature" | "notable" | "exposure">,
  points: DailyPoint[],
  nowMs: number,
  exposure: Exposure | null,
  links: ExposureLink[],
  ctx: MarketContext
): BoardItem | null {
  const feature = describeSeries(points, nowMs);
  if (feature.lastDate === null) return null; // まだ 1 点も無い系列は出さない
  return {
    ...base,
    feature,
    notable: isNotable(feature),
    exposure: exposure
      ? { mechanism: exposure.mechanism, ambiguity: exposure.ambiguity, market: marketSide(links, ctx) }
      : null,
  };
}

const METRIC_JA: Record<string, string> = { n_total: "全船種", n_tanker: "タンカー", n_container: "コンテナ船" };
/** 海峡ごとに、対応表の経路に合う船種 */
const PRIMARY_METRIC: Record<string, string[]> = {
  chokepoint6: ["n_tanker", "n_total"],
  chokepoint1: ["n_container", "n_total"],
  chokepoint4: ["n_container", "n_total"],
  chokepoint2: ["n_total", "n_tanker"],
  chokepoint3: ["n_total", "n_tanker"],
  chokepoint5: ["n_total", "n_tanker"],
  chokepoint11: ["n_container"],
};

export function buildBoard(
  series: Record<string, DailyPoint[]>,
  events: StoredEvent[],
  ctx: MarketContext,
  nowMs: number
): PhysicalBoard {
  const get = (id: string) => series[id] ?? [];
  const items: BoardItem[] = [];
  const push = (x: BoardItem | null) => {
    if (x) items.push(x);
  };

  /* ---- 世界の主要海峡の合計 (28 か所すべて揃った日だけ) ---- */
  for (const m of ["n_total", "n_tanker", "n_container"]) {
    push(item(
      {
        id: `pw.chk.all.${m}`, domain: "海運・港湾", source: "portwatch-chokepoints",
        title: `世界の主要海峡・運河の通航 (${METRIC_JA[m]})`, unit: "隻/日",
        basis: `${CHOKEPOINTS.length} か所の合計。1 か所でも欠けた日は合計を作らない`,
      },
      sumSeries(CHOKEPOINTS.map((c) => get(`pw.chk.${c.id}.${m}`))),
      nowMs, null, [], ctx
    ));
  }

  /* ---- 迂回の度合い: 喜望峰 ÷ スエズ ---- */
  push(item(
    {
      id: "pw.chk.reroute.cape_over_suez", domain: "海運・港湾", source: "portwatch-chokepoints",
      title: "迂回の度合い (喜望峰 ÷ スエズ運河の通航)", unit: "倍",
      basis: "喜望峰の通航隻数 ÷ スエズ運河の通航隻数。上がるほど、スエズを避けて喜望峰を回る船が多い",
    },
    ratioSeries(get("pw.chk.chokepoint7.n_total"), get("pw.chk.chokepoint1.n_total")),
    nowMs,
    {
      mechanism: "スエズを避けて喜望峰を回ると、アジア–欧州の輸送日数が 10 日ほど延び、実質的な船腹が減る。",
      ambiguity: "比が上がっても、貿易量が増えたとは言えない。運賃には追い風でも、荷主の在庫と納期には逆風。",
      links: [],
    },
    [{ region: "EU", sector: "industrials" }, { region: "EU", sector: "discretionary" }],
    ctx
  ));

  /* ---- 個別の海峡 ---- */
  for (const c of CHOKEPOINTS) {
    const exp = CHOKEPOINT_EXPOSURE[c.id] ?? null;
    for (const m of PRIMARY_METRIC[c.id] ?? ["n_total"]) {
      push(item(
        {
          id: `pw.chk.${c.id}.${m}`, domain: "海運・港湾", source: "portwatch-chokepoints",
          title: `${c.nameJa}の通航 (${METRIC_JA[m]})`, unit: "隻/日", basis: "",
        },
        get(`pw.chk.${c.id}.${m}`), nowMs, exp, exp?.links ?? [], ctx
      ));
    }
  }

  /* ---- 港: 地域ごとの寄港の合計 ---- */
  const regions = [...new Set(PORTS.map((p) => p.region))];
  for (const region of regions) {
    const ports = PORTS.filter((p) => p.region === region);
    const name = region === "GLOBAL" ? "シンガポール" : region === "EM" ? "新興国・中東の主要港" : `${REGION_META[region].nameJa}の主要港`;
    for (const [m, ja, unit] of [["portcalls", "寄港", "隻/日"], ["import", "推定輸入量", "トン/日"], ["export", "推定輸出量", "トン/日"]] as const) {
      push(item(
        {
          id: `pw.port.${region}.${m}`, domain: "海運・港湾", source: "portwatch-ports",
          title: `${name}の${ja}`, unit,
          basis: `${ports.map((p) => p.nameJa).join("・")} の合計。1 港でも欠けた日は合計を作らない`,
        },
        sumSeries(ports.map((p) => get(`pw.port.${p.id}.${m}`))),
        nowMs, PORT_EXPOSURE, portLinks(region), ctx
      ));
    }
  }

  /* ---- 日射 ---- */
  for (const s of SOLAR_SITES) {
    push(item(
      {
        id: `power.${s.id}.ALLSKY_SFC_SW_DWN`, domain: "日射・太陽光", source: "nasa-power",
        title: `${s.nameJa}の日射量`, unit: "kWh/m²/日",
        basis: "地表に届いた全天日射量。前年同期比は季節 (太陽高度) の影響を除いた変化",
      },
      get(`power.${s.id}.ALLSKY_SFC_SW_DWN`), nowMs, SOLAR_EXPOSURE, solarLinks(s.region), ctx
    ));
    push(item(
      {
        id: `power.${s.id}.clearness`, domain: "日射・太陽光", source: "nasa-power",
        title: `${s.nameJa}の晴天比`, unit: "比",
        basis: "全天日射量 ÷ 晴天時日射量。1 に近いほど雲・砂塵・煙に遮られていない。両方の値がある日だけ",
      },
      ratioSeries(get(`power.${s.id}.ALLSKY_SFC_SW_DWN`), get(`power.${s.id}.CLRSKY_SFC_SW_DWN`)),
      nowMs, SOLAR_EXPOSURE, solarLinks(s.region), ctx
    ));
  }

  /* ---- 地磁気 ---- */
  push(item(
    {
      id: "swpc.kp.daily_max", domain: "災害・自然リスク", source: "swpc-kp",
      title: "地磁気活動 (日ごとの最大 Kp)", unit: "Kp", basis: "3 時間値の日最大。7 以上で衛星・送電網に影響が出うる",
    },
    get("swpc.kp.daily_max"), nowMs,
    {
      mechanism: "強い磁気嵐は、衛星の運用・短波通信・高緯度の送電網・極域を飛ぶ航空路に影響しうる。",
      ambiguity: "Kp が高くても実害が出ないことのほうが多い。経済への影響が確認できた事例は少ない。",
      links: [],
    },
    [{ region: "US", sector: "communication" }, { region: "US", sector: "utilities" }],
    ctx
  ));

  // 目立つものを上に、その中では遅れの小さい順
  items.sort(
    (a, b) =>
      Number(b.notable) - Number(a.notable) ||
      Math.abs(b.feature.zTrail ?? 0) - Math.abs(a.feature.zTrail ?? 0) ||
      a.id.localeCompare(b.id)
  );

  /* ---- イベント (直近 21 日) ---- */
  const since = nowMs - 21 * 86_400_000;
  const boardEvents: BoardEvent[] = events
    .filter((e) => Date.parse(e.t) >= since)
    .map((e) => {
      const near = HUBS.map((h) => ({ h, km: Math.round(distanceKm(e.lat, e.lon, h.lat, h.lon)) }))
        .filter((x) => x.km <= 300)
        .sort((a, b) => a.km - b.km);
      return {
        id: e.id, source: e.source, kind: e.kind, t: e.t, at: e.at, title: e.title,
        magnitude: e.magnitude, alert: e.alert, url: e.url,
        near: near.map((x) => ({ hub: x.h.nameJa, km: x.km })),
        market: marketSide(near.flatMap((x) => x.h.links), ctx),
      };
    })
    .sort((a, b) => Number(b.near.length > 0) - Number(a.near.length > 0) || b.t.localeCompare(a.t));

  const lasts = items.map((i) => i.feature.lastDate).filter((d): d is string => !!d).sort();
  return {
    schema: BOARD_SCHEMA,
    generatedAt: new Date(nowMs).toISOString(),
    status: "hypothesis-unverified",
    note:
      "現実世界の観測と、関係しうる産業の値動きを並べたもの。両者の関係は仮説で、このリポジトリでは" +
      "まだ検証していない。予測でも売買の合図でもなく、セクター見通しの計算にも入れていない。" +
      "null は欠測 (0 ではない)。観測は公開元の都合で数日遅れる (lagDays)。",
    items,
    events: boardEvents,
    eventsNote: EVENT_EXPOSURE.ambiguity,
    coverage: {
      series: items.length,
      withYoy: items.filter((i) => i.feature.yoy !== null).length,
      oldest: lasts[0] ?? null,
      newest: lasts[lasts.length - 1] ?? null,
    },
  };
}
