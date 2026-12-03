export const EVIDENCE_WEIGHT = Object.freeze({
  verified: 1.0,            // 上流が独立検証済みと明示
  observed: 0.85,           // 上流が直接観測・計測した値
  'research-conclusion': 0.8, // 上流の研究ログの結論 (再現可能な実験)
  reported: 0.6,            // 公表元 (公式リリース等) の記載をそのまま写したもの
  preprint: 0.55,           // 査読前論文
  'unverified-claim': 0.35, // 見出し・未検証の候補イベント
  idea: 0.15,               // 着想。事実ではない
});
