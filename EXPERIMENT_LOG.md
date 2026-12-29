# EXPERIMENT_LOG

すべての研究の記録。**失敗した研究も消さない** (README 48)。

消すと、半年後に同じ仮説を思いついて同じ検証をやり直す。そのとき偶然良い結果が出れば
採用してしまう — これは「同じ仮説を 2 回試して良かったほうを採る」という、
最も分かりやすい過適合である。

`n_tests` 列の合計が、Deflated Sharpe Ratio に渡すべき試行回数の**下限**になる。
`python -m qaiz_lab.cli log` で集計できる。

## 記録の仕方

`lab/qaiz_lab/experiments/log.py` の `save()` が自動で追記する。手で書かない。
詳細は `research/experiments/*.json` に残り、そこに以下が全部入る。

```
Experiment ID / Date / Hypothesis / Dataset version / Feature version / Model version /
Training period / Validation period / Test period / Parameters / Transaction costs /
Metrics / Conclusion / Failure reason / n_tests_run / run_context (seed・git revision)
```

## 証拠の強さの語彙

```
robust evidence      DSR ≥ 0.95 かつ 乱数に勝ち かつ 単調
predictive evidence  DSR ≥ 0.90 かつ 乱数に勝ち
weak evidence        |t(Newey-West)| > 2
inconclusive         上記のいずれでもない
insufficient evidence 評価に足るデータが無い / 合成データによる配管テスト
likely overfit       DSR < 0.50
no evidence          効果が見られない
```

「勝てる」「有望」「儲かる」は使わない。

## 完全 OOS を見た記録

**完全 OOS 期間を見たら、ここに日付とともに記録すること。**
一度でも見て意思決定に使ったら、その期間は OOS ではなくなる。

| 日付 | 実験ID | 期間 | 見た理由 | その後の扱い |
|---|---|---|---|---|
| 2026-12-29 | 石ころ層 (`PEBBLES.md`) | 2025-01-29〜2026-12-28 | 発見した関係と、登録済みの仮説 9 本 (`research/pebbles/hypotheses.json`) の判定。株価は含まない | この期間は消費済み。以後の仮説は登録日より後のデータだけで判定する (`hypotheses.OPENED`) |
| 2026-12-29 (2 回目) | 石ころ層に 3 系列を追加 (CO₂・ニューヨークの水位・火球) | 同上 | 新しい系列を含む組だけが初見。325 組 → 発見 15 → 確認 11。前回の 11 本の判定は変わらず。首都の川の濁り → 6 日後のミシシッピ中流の流量は、前回は発見の基準に届かず今回は p=0.042 で届いた。境目の結果として弱く扱う | 同上 |

---

| 日付 | ID | 状態 | 証拠の強さ | データ | n_tests | 結論 | 詳細 |
|---|---|---|---|---|---|---|---|
<!-- APPEND BELOW -->
| 2026-11-24 | `R003` | SUCCESS | insufficient evidence | 実データ | 5 | 主仮説は未判定 (ラベル付きの観測 0 行 < 事前登録の最小 250 行。数字を見ても判断しない)。PR #87 の判定ルールは、リターン | [R003_20261124T102847.json](research/experiments/R003_20261124T102847.json) |
| 2026-11-13 | `R002` | SUCCESS | no evidence | 実データ | 84 | 価格だけで決まる 8 本の柱の合成スコアは、その後の地域内の超過リターンを順位づけていない。h5 IC +0.015 (t 1.16) /  | [R002_20261113T231927.json](research/experiments/R002_20261113T231927.json) |
