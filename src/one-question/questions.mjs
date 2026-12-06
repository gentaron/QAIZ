/**
 * 問いの生成 — 概念 × レンズ (決定的・LLM 不要・同じ入力なら同じ出力)。
 *
 * 1. 各観測を概念に写す (src/concepts.mjs)。上流の文字列は照合に使うだけ
 * 2. 人が書いた問いの型 (src/frames.mjs) のうち、今日の観測が条件を満たしたものだけを発火させる
 *    条件: 型の要求する概念の組がすべて観測されている + 根拠が 2 つ以上の独立した上流から来ている
 *    (同じ原典は 1 つと数え、arXiv の論文はどの経路から来ても同じ上流) + 根拠が 2 つ以上の別システムから来ている
 * 3. 評価: Q = 0.25E + 0.20N + 0.20C + 0.15A + 0.10H + 0.10F (未較正の初期仮説。確率ではない)
 *    E 根拠の質 / N 新しさ / C 独立した上流の数 / A 根拠の厚み (各条件を複数の独立根拠が支えるか)
 *    H 人間にとっての重要性 = 人手の評価が無いので 0 と開示 / F 日付があり後から検証できる根拠の割合
 * 4. 品質下限未満は捨てる。何も発火しなければ「今日は問わない」
 *
 * 問いの文は frames.mjs の人が書いた文だけ。機械は条件判定と根拠の束ね方しかしない。
 */
import { EVIDENCE_WEIGHT } from './evidence-weight.mjs';
import { clusterObservations } from './lineage.mjs';
import { conceptLabel, conceptsOf } from './concepts.mjs';
import { FRAMES, LENSES } from './frames.mjs';

export const QUESTIONS_SCHEMA = 'onequest1on.questions/1';
export const METHOD = 'concept-lens/2';
export const WEIGHTS = Object.freeze({ E: 0.25, N: 0.20, C: 0.20, A: 0.15, H: 0.10, F: 0.10 });
export const QUALITY_FLOOR = 0.40;
const MAX_QUESTIONS = 10;
const MAX_PER_GROUP = 3;
const MAX_PER_LENS = 2;
const NOVEL_MS = 24 * 3600_000;

export const DOMAIN_LABEL = Object.freeze({
  markets: '市場', 'world-state': '世界状態', physical: '物理観測', 'deep-tech': '先端技術',
  'math-physics': '数理科学', 'world-trends': '世界潮流', 'ai-oss': 'AI・OSS', ideas: '着想', philosophy: '思想',
});


export function generateQuestions(observations, { sourcesById, now, inactiveDomains = [], frames = FRAMES }) {
  const usable = observations.filter((o) => o.original_url && o.evidence_status !== 'idea')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // 入力順に依存しない
  const cluster = clusterObservations(usable, sourcesById);
  const concepts = usable.map(conceptsOf);

  const candidates = [];
  for (const frame of frames) {
    const fired = fire(frame, usable, concepts, cluster, sourcesById);
    if (!fired) continue;
    const chosen = fired.groups.flat();
    const E = mean(chosen.map((o) => EVIDENCE_WEIGHT[o.evidence_status] ?? 0));
    const N = mean(chosen.map((o) => (o.first_seen_at && Date.parse(now) - Date.parse(o.first_seen_at) <= NOVEL_MS ? 1 : 0)));
    const C = Math.min(1, fired.pools.size / Math.max(2, frame.needs.length));
    const A = mean(fired.groups.map((g) => Math.min(1, g.length / 2)));
    const H = 0;
    const F = mean(chosen.map((o) => (o.event_at ? 1 : 0)));
    const q = WEIGHTS.E * E + WEIGHTS.N * N + WEIGHTS.C * C + WEIGHTS.A * A + WEIGHTS.H * H + WEIGHTS.F * F;
    candidates.push({ frame, ...fired, chosen, components: { E, N, C, A, H, F }, q });
  }
  candidates.sort((a, b) => b.q - a.q || (a.frame.id < b.frame.id ? -1 : 1));

  const passed = candidates.filter((c) => c.q >= QUALITY_FLOOR);
  const selected = [];
  const perLens = new Map();
  for (const c of passed) {
    if (selected.length >= MAX_QUESTIONS) break;
    if ((perLens.get(c.frame.lens) || 0) >= MAX_PER_LENS) continue;
    perLens.set(c.frame.lens, (perLens.get(c.frame.lens) || 0) + 1);
    selected.push(c);
  }
  const items = selected.map((c, rank) => renderQuestion(c, rank, { inactiveDomains, now }));
  return {
    items,
    stats: { observations: usable.length, conceptTagged: concepts.filter((s) => s.size).length,
      framesEvaluated: frames.length, fired: candidates.length, passedFloor: passed.length, selected: items.length },
    abstained: items.length === 0,
  };
}

/** レンズの条件判定。満たせば各条件の根拠 (独立な観測) を返す */
function fire(frame, obs, concepts, cluster, sourcesById) {
  const cand = frame.needs.map((need) => obs.map((_, i) => i).filter((i) => need.some((c) => concepts[i].has(c)))
    .sort((a, b) => (better(obs[a], obs[b]) ? -1 : 1)));
  const support = frame.needs.map((need, k) => ({
    concepts: need.filter((c) => cand[k].some((i) => concepts[i].has(c))),
    count: new Set(cand[k].map((i) => cluster[i])).size,
    sources: [...new Set(cand[k].map((i) => obs[i].source_id))].sort(),
  }));
  // 1 つの観測が複数の条件に当たるとき、先に処理した条件が根拠を独占しないよう、
  // 候補の少ない条件から 1 件ずつ確保し、そのあと各条件を上限まで補充する
  const order = frame.needs.map((_, k) => k).sort((a, b) => cand[a].length - cand[b].length || a - b);
  const usedClusters = new Set();
  const groups = frame.needs.map(() => []);
  const take = (k) => {
    for (const i of cand[k]) {
      if (usedClusters.has(cluster[i])) continue;
      usedClusters.add(cluster[i]);
      groups[k].push(obs[i]);
      return true;
    }
    return false;
  };
  for (const k of order) if (!take(k)) return null;
  for (const k of order) while (groups[k].length < MAX_PER_GROUP && take(k)) { /* top up */ }
  const pools = new Set(groups.flat().map((o) => poolOf(o, sourcesById)));
  if (pools.size < 2) return null; // 1 つの上流だけで成り立つ問いは立てない
  // OneQuest1on の役割は「別々のシステムの観測を突き合わせる」こと。1 システムだけで閉じる問いは立てない
  if (new Set(groups.flat().map((o) => o.source_id)).size < 2) return null;
  return { groups, pools, support };
}

/**
 * 根拠がどの「上流」から来たか。arXiv の論文はどのレーダー経由でも同じ上流 (arXiv の新着リスト) とみなす。
 * それ以外は台帳の upstreamPool、無ければ分野。
 */
export function poolOf(o, sourcesById) {
  if ((o.url_keys || []).some((k) => k.startsWith('arxiv:'))) return 'arxiv';
  return sourcesById.get(o.source_id)?.upstreamPool || 'domain:' + o.domain;
}

function better(a, b) {
  const wa = EVIDENCE_WEIGHT[a.evidence_status] ?? 0, wb = EVIDENCE_WEIGHT[b.evidence_status] ?? 0;
  if (wa !== wb) return wa > wb;
  if ((a.first_seen_at || '') !== (b.first_seen_at || '')) return (a.first_seen_at || '') > (b.first_seen_at || '');
  return a.id < b.id;
}

const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const milli = (x) => Math.round(x * 1000);
const label = (d) => DOMAIN_LABEL[d] || d;

function renderQuestion(c, rank, { inactiveDomains, now }) {
  const { frame } = c;
  const premise = c.support.map((s) => `${s.concepts.map(conceptLabel).join('・')}: ${s.count} 件 (${s.sources.map((x) => SOURCE_LABEL[x] || x).join('・')})`);
  const fresh = c.chosen.filter((o) => o.first_seen_at && Date.parse(now) - Date.parse(o.first_seen_at) <= NOVEL_MS).length;
  const weak = c.chosen.filter((o) => (EVIDENCE_WEIGHT[o.evidence_status] ?? 0) < EVIDENCE_WEIGHT.observed).length;
  const unknowns = [];
  if (weak) unknowns.push(`根拠 ${c.chosen.length} 件のうち ${weak} 件は発表元の公表内容・査読前論文・未検証の主張に基づく。別機関による再検証は未確認`);
  if (c.support.some((s) => s.count < 2)) unknowns.push('条件の一部は独立した根拠 1 件だけで支えられている');
  if (inactiveDomains.length) unknowns.push(`取得できていない情報源がある: ${inactiveDomains.map(label).join('・')}`);
  unknowns.push('問いの型は人が書いたもので、観測は「この型を今日問う理由」であって答えの証拠ではない');
  unknowns.push('人間にとっての重要性 (H) は人手の評価が無く 0 として計算している');
  const conceptByObs = (o) => [...conceptsOf(o)].filter((x) => frame.needs.flat().includes(x)).map(conceptLabel);
  return {
    id: `q_${frame.id}_${c.chosen.map((o) => o.id.slice(4, 8)).join('')}`,
    rank: rank + 1,
    role: rank === 0 ? 'lead' : 'alternative',
    text: frame.question,
    lens: frame.lens,
    lens_label: LENSES[frame.lens] || frame.lens,
    frame_id: frame.id,
    mode: 'concept-lens',
    coverage: c.support.every((s) => s.count >= 2) ? 'multi-evidence' : 'thin',
    premise,
    assumption: frame.assumption,
    evidence: c.chosen.map((o) => ({ observation_id: o.id, source_id: o.source_id, domain: o.domain, title: o.title,
      original_url: o.original_url, evidence_status: o.evidence_status, first_seen_at: o.first_seen_at, concepts: conceptByObs(o) })),
    what_changed: fresh ? `根拠 ${c.chosen.length} 件のうち ${fresh} 件が過去 24 時間以内に初めて観測された` : '根拠はいずれも 24 時間より前から観測されている',
    why_it_matters: frame.why,
    counterargument: frame.counter,
    unknowns,
    falsification: frame.falsification,
    next_observation: frame.watch,
    generation: { method: METHOD, weights_version: 'initial-uncalibrated', llm: false },
    score: {
      q_milli: milli(c.q),
      components_milli: Object.fromEntries(Object.entries(c.components).map(([k, v]) => [k, milli(v)])),
      floor_milli: milli(QUALITY_FLOOR),
      note: '重みは未較正の初期仮説で、確率ではない',
    },
  };
}

const SOURCE_LABEL = Object.freeze({ 'qaiz-feed': 'QAIZ', orbital: 'Orbital Eternity', mpl: 'Mathematical Physics Lab',
  undercurrent: 'UNDERCURRENT', infocollect: 'InfoCollect',
  bls: '米労働統計局', statcan: 'カナダ統計局', rbi: 'インド準備銀行', abs: '豪州統計局',
  eia: '米エネルギー情報局', eurostat: '欧州統計局', 'china-nbs': '中国国家統計局',
  dosm: 'マレーシア統計局', bnm: 'マレーシア中央銀行',
});
