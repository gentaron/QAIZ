/**
 * 概念辞書 — 観測を「何についての観測か」に写す。
 *
 * 上流の文字列はここで照合に使うだけで、問いの文面には一切埋め込まない
 * (問いの文は frames.mjs に人が書いたものだけ)。照合は小文字化したタイトルとトピック slug に対して行う。
 *
 * 誤検出より取りこぼしを選ぶ: パターンは狭く書く。概念が付かない観測は問いの材料にならないだけ。
 */

export const CONCEPTS = Object.freeze({
  'ai-agents': {
    label: '自律エージェント',
    title: /\b(ai agents?|agentic|coding agents?|claude[ -]code|codex|copilot|agent skills?|agent ide|modelcontextprotocol|mcp servers?)\b|エージェント/,
    topics: ['ai-agents', 'agent-skills', 'claude-code', 'agent-ide', 'automation'],
  },
  'coding-automated': {
    label: 'プログラミングの自動化',
    title: /coding is solved|vibe[- ]coding|ai coding/,
    topics: [],
  },
  'ai-math': {
    label: 'AI と数学の融合',
    title: /proofs? and prompts|age of ai|ai will make mathematics|counterexample-guided|lean formali[sz]ation|autoformali|proof assistant|mathematical discovery/,
    topics: ['math-ai'],
  },
  'frontier-conjecture': {
    label: '数学の最前線の難問',
    title: /riemann hypothesis|navier[- ]stokes|polymath|g\.r\.h\.|birch|swinnerton|millennium prize/,
    topics: [],
  },
  'unverified-proof-claim': {
    label: '未検証の証明の主張',
    title: /(complete|written|full|short) (written )?proof of|proof of the riemann|resolv(es|ing) the .*conjecture/,
    topics: [],
    evidence: ['unverified-claim'],
  },
  'quantum-error-correction': {
    label: '量子誤り訂正の実証',
    title: /fault[- ]toleran|logical (qubit|qutrit|gate|gates|operations?)|error[- ]correct|\bqec\b|gottesman-kitaev-preskill|topological codes?|decoder latency/,
    topics: [],
  },
  'quantum-advantage-cost': {
    label: '量子優位の費用対効果',
    title: /price of quantum advantage|quantum advantage|dft\+dmft|computational chemistry/,
    topics: [],
  },
  'autonomous-science': {
    label: '科学の自律化',
    title: /autonomous (calibration|control|experiment)|closed-loop|self-driving lab|verifier-guided|agent-based autonomous|el agente/,
    topics: [],
  },
  'data-theft': {
    label: 'データの流出',
    title: /data leak|breach|stolen data|exfiltrat|leaked|漏洩|流出/,
    topics: [],
  },
  'exploitation': {
    label: '脆弱性の悪用・マルウェア',
    title: /exploited vulnerab|vulnerabilit|\bcve-\d|malware|ransomware|サイバー攻撃|脆弱性/,
    topics: [],
  },
  'model-supply-chain': {
    label: 'AI モデルの供給網汚染',
    title: /\bgguf\b|hugging ?face.*malware|malware.*hugging ?face|backdoors?|weight-space|poisoned model/,
    topics: [],
  },
  'body-interface': {
    label: '身体に近づく技術',
    title: /human body|smart contact lens|smart bandage|implant|wearable|brain-computer/,
    topics: [],
  },
  'intimate-privacy': {
    label: '私的領域とプライバシー',
    title: /secretly record|個人情報|personal data|privacy|surveillance/,
    topics: [],
  },
  'war-geopolitics': {
    label: '戦争・地政学',
    title: /\bwar\b|ukraine|russia|invasion|sanction|戦争|侵攻/,
    topics: ['geopolitics'],
  },
  'market-us-labor': { label: '米雇用', topics: ['market-us-labor'], evidence: ['reported', 'observed', 'verified'] },
  'market-ca-labor': { label: 'カナダ雇用', topics: ['market-ca-labor'], evidence: ['reported', 'observed', 'verified'] },
  'market-asia-orders': { label: 'アジア製造業の受注', topics: ['market-asia-orders'], evidence: ['reported', 'observed', 'verified'] },
  'market-asia-gdp': { label: 'アジア太平洋のGDP', topics: ['market-asia-gdp'], evidence: ['reported', 'observed', 'verified'] },
  'market-eu-prices': { label: 'ユーロ圏の物価', topics: ['market-eu-prices'], evidence: ['reported', 'observed', 'verified'] },
  'market-us-oil': { label: '米原油需給', topics: ['market-us-oil'], evidence: ['reported', 'observed', 'verified'] },
  'market-india-policy': { label: 'インド金融政策', topics: ['market-india-policy'], evidence: ['reported', 'observed', 'verified'] },
  'market-my-policy': { label: 'マレーシア金融政策', topics: ['market-my-policy'], evidence: ['reported', 'observed', 'verified'] },
  'market-risk-off': {
    label: '市場のリスク回避',
    title: /リスクオフ|risk-off/,
    topics: ['risk-off'],
  },
  'attention-surge': {
    label: '注目の急騰',
    // infocollect の計測値 (★の増分) から判定する。タイトルの正規表現ではない
    title: null,
    topics: [],
    measure: (o) => o.kind === 'measurement' && o.source_id === 'infocollect' && /\(\+(\d{3,})\)/.test(o.title),
  },
});

/** 観測 → 当てはまる概念 id の集合 */
export function conceptsOf(o) {
  const title = o.title.normalize('NFKC').toLowerCase();
  const out = new Set();
  for (const [id, c] of Object.entries(CONCEPTS)) {
    if (c.evidence && !c.evidence.includes(o.evidence_status)) continue;
    if (c.measure) { if (c.measure(o)) out.add(id); continue; }
    if ((c.title && c.title.test(title)) || c.topics.some((t) => o.topics.includes(t))) out.add(id);
  }
  return out;
}

export const conceptLabel = (id) => CONCEPTS[id]?.label ?? id;
