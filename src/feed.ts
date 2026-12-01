/**
 * QAIZ をネットワークの 1 ノードにする出口 (gentaron.feed/1)。
 *
 * ハブ (gentaron/infocollect) のナレッジベースが毎日これを取り込み、
 * ほかのリポジトリが kb_search で「今の相場の地形」と「研究の結論」を引ける。
 *
 * 出すのは記述だけ。予測・推奨・「勝てる」は出さない (CLAUDE.md 語彙の制約)。
 *   - 相場レジーム … 観測値 (evidence: observed)。地形の記述であって予測ではない
 *   - 実験の結論   … EVIDENCE_LEVELS の語彙のまま。合成データは draft 扱いで、
 *                     市場についての主張として流さない
 *
 * 逆方向 (ナレッジベースのニュースを特徴量に入れる) はしない。
 * available_at を決められないので、未来情報の混入になる。
 */

import type { Regime } from "./types.ts";
import { canonicalJson, sha256Hex } from "./frontier.ts";

export const FEED_SCHEMA = "gentaron.feed/1";
export const REPO = "QAIZ";
const BLOB = "https://github.com/gentaron/QAIZ/blob/HEAD";

export type Evidence = "verified" | "observed" | "draft";

export interface FeedItem {
  id: string;
  title: string;
  url: string;
  date: string;
  kind: string;
  summary?: string;
  tags?: string[];
  evidence?: Evidence;
}

export interface Feed {
  schema: typeof FEED_SCHEMA;
  repo: string;
  generatedAt: string;
  items: FeedItem[];
  /** gentaron.interchange/1 L4: items の正準 JSON (radar-digest と同じ規則) の sha256。加算のみで既存の読み手は無視できる */
  items_sha256?: string;
}

/** lab/qaiz_lab/experiments/log.py の ExperimentResult.to_dict() のうち、feed が読む部分 */
export interface ExperimentRecord {
  experiment_id: string;
  title: string;
  status: string;
  conclusion: string;
  evidence_level: string;
  data_is_synthetic?: boolean;
  n_tests_run?: number;
  created_at: string;
}

const TREND: Record<Regime["trend"], string> = { bull: "上昇トレンド", bear: "下降トレンド", range: "レンジ" };
const VOL: Record<Regime["volatility"], string> = { low: "低ボラ", normal: "平常ボラ", elevated: "高ボラ", stress: "ストレス" };
const RISK: Record<Regime["riskAppetite"], string> = { "risk-on": "リスクオン", neutral: "中立", "risk-off": "リスクオフ" };

export function regimeItem(regime: Regime, origin: string): FeedItem {
  const reading = regime.evidence
    .slice(0, 4)
    .map((e) => `${e.name}: ${e.reading}`)
    .join(" / ");
  return {
    id: `regime-${regime.asOf}`,
    title: `相場の地形（${regime.asOf}）: ${TREND[regime.trend]}・${VOL[regime.volatility]}・${RISK[regime.riskAppetite]}`,
    url: `${origin.replace(/\/$/, "")}/api/regime`,
    date: regime.asOf,
    kind: "market",
    summary: `今どういう地形にいるかの記述で、予測ではない。根拠: ${reading}`,
    tags: ["market", "regime", regime.trend, regime.volatility, regime.riskAppetite],
    evidence: "observed",
  };
}

export function experimentItem(r: ExperimentRecord): FeedItem {
  const synthetic = r.data_is_synthetic === true;
  return {
    id: `experiment-${r.experiment_id}-${r.created_at.slice(0, 10)}`,
    title: `${r.experiment_id} ${r.title}: ${r.evidence_level}${synthetic ? "（合成データの配管テスト）" : ""}`,
    url: `${BLOB}/EXPERIMENT_LOG.md`,
    date: r.created_at.slice(0, 10),
    kind: "research",
    summary: `${r.status}。${r.conclusion}${r.n_tests_run ? `（試行 ${r.n_tests_run} 回）` : ""}`,
    tags: ["quant", "experiment", r.evidence_level, synthetic ? "synthetic" : "real-data"],
    // 実データでも「測った結果」であって、検証済みの主張ではない
    evidence: synthetic ? "draft" : "observed",
  };
}

export function buildFeed(items: FeedItem[], generatedAt: string): Feed {
  return { schema: FEED_SCHEMA, repo: REPO, generatedAt, items: items.filter((i) => i.url.startsWith("https://")) };
}

/**
 * 受け手 (OneQuest1on 等) が途中で切れた・書き換わった本文を検出できるよう、items のハッシュを付ける。
 * items は文字列だけなので正準化は言語間で一致する (浮動小数を入れない約束は frontier.ts と同じ)。
 */
export async function withItemsSha256(feed: Feed): Promise<Feed> {
  return { ...feed, items_sha256: await sha256Hex(canonicalJson(feed.items)) };
}
