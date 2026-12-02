# QAIZ World Field — インテグリティ監査 (2026-12-02)

> **追記 (PROJECT ZERO, 同日)**: この文書の §3「残っている穴」の 1 (Workers Builds による未検証デプロイ) は、
> #105 で全デプロイ経路にビルドゲートを置いて塞いだ (ZERO-002)。本番コードの識別 (ZERO-001) は、#104 のデプロイで
> 本番照合が失敗して再現し、#105 で成果物への埋め込みに変えて本番で確認した。
> 最新の状態は `docs/PROJECT_ZERO_REPORT.md` と `docs/ZERO_DEFECT_LEDGER.md` を見ること。この文書は当時の記録として残す。

指令「Ultimate Integrity Engineering Directive」に対する、**実際に行ったこと・行っていないこと** の記録。
実測していない値は **未計測**、確認できなかった項目は **未確認** と書く。
「有効」と書いたものは、このセッション中に実物で確かめたものだけ。

---

## 0. 要約

| 区分 | 状態 |
|---|---|
| 既定ブランチの CI 障害 (#99 で混入した TS2339) | **解消**。#100 で修正、マージ後のコミットで CI・デプロイ・本番スモークテストまで成功 |
| 失敗した CI のままマージできる状態 | **未解消**。GitHub 側で強制する手段が、このプランと権限では無い (§3) |
| 検証していないコードが本番に出る経路 | **未解消 (検出は可能になった)**。Cloudflare Workers Builds が GitHub CI と無関係にデプロイしている (§3) |
| 本番が動かしているコミットの照合 | **実装・実測済み**。deploy.yml が本番の `/api/health` から SHA を読み、検証済みコミットと一致しなければ失敗する |
| 秘密情報スキャン | **実装・CI で動作確認済み** (追跡中のファイルのみ。履歴は未走査) |
| 時間整合性・適応型収集・数理監査・予測検証・三点相互作用 (Phase 3/4/6/7/8) | **未着手**。§6 に、着手しなかった理由と次の一手を書いた |

---

## 1. Phase 0 — 現状把握

- 既定ブランチ: `claude/quant-ai-cloudflare-deploy-956zyw` (API で確認。従来どおり)
- 監査開始時の HEAD: `0ce2941` (#99 のマージ)。**Worker (TypeScript) と Verify deploy candidate が失敗していた**
- リモートブランチ: 42 本 (既定ブランチを除く)

### ブランチの分類

判定方法: ahead の件数は使わず、`git merge-tree --write-tree <既定> <ブランチ>` で試しにマージした木を作り、
既定ブランチの木と比べた (同一 = 内容は取り込み済み)。競合したものは、対応する PR の状態で判断した。

| 分類 | ブランチ | 根拠 |
|---|---|---|
| 1. 統合済み (ahead 0) | quantum-os-supremacy, news-summary-sector-ranking, busy-hopper, pensive-knuth, ecosystem-link, nifty-davinci, ccr-f4252663, ui-modernize-responsive, ccr-a1258eff, codex/minimal-pwa-icons, fix/orbital-public-digest, research/worldfield-state-engine, ccr-409172fb, codex/face-free-favicon, ccr-07a218ec, feat/copy-text-download, feat/eureka-worldfield-about, fix/observation-integrity-20261202 | 既定ブランチの祖先 |
| 2. 同等実装済み (ahead > 0 だが試しにマージしても木が変わらない) | feat/fleet-duckdb-pit-audit-20261116, feat/fleet-quant-specialist-20261115, feat/world-fluctuation-sources (#94), fix/qaiz-deploy-fail-closed-20261119, fix/qaiz-quality-20261119 | squash 等で内容が既にある |
| 5. 統合済み・後続で置換 (競合するが PR はマージ済み) | gentaron-repo-weaknesses (#1), stock-analysis-dashboard (#11/#12), qaiz-signal-evidence (#69), calendar-future-focus (#70), overview-rolling-week (#71), unified-observation-terminal (#75), worker-federation-redirect (#76), world-trends-federation (#77) | 競合はその後のコードが同じ箇所を書き換えたため。差分を戻す理由は無い |
| 3. 有用な未統合差分あり → **取り込み済み** | ccr-0e14cb69-rdcdjm (`.env` を .gitignore に) | #101 で取り込んだ |
| 6. 安全性未確認・壊れている | security/repository-hardening-20261115 (**PR #62**) | 新設の `security-secrets.yml` の環境変数名が `6eaad039…_CONFIG` と数字始まりで、ワークフローとして無効。deploy.yml の変更は古い版に対するもので、現行は既に同等 (権限の最小化・SHA 固定)。gitleaks のビルド元の SHA をこの環境から検証できない。**マージしない**。考え方 (秘密情報スキャン) は detect-secrets で別実装した |
| 保留 (依存更新) | dependabot #81 #82 #83 #84 #90 #91 #92 #93 | 依存の更新はこの指令の範囲外として触っていない。#81 #83 は mergeable_state=clean、他は未確認。wrangler 4.149→4.168 (#91) は lockfile の差分が大きく、別途の検証が要る |

### 重点 PR

| PR | 状態 (監査開始時) | 判定 |
|---|---|---|
| #62 セキュリティ強化 | open | 上記 6。マージしない |
| #94 揺らぎ観測 | merged | 同等実装済み (内容は既定ブランチにある) |
| #97 通貨単位・PBR・CAGR | merged | 統合済み |
| #98 全文 TXT | merged | 統合済み。ただし「未完了でも完了扱い」の欠陥を発見 → #103 |
| #99 観測鮮度と相対評価 | merged | **CI 失敗のままマージされていた** → #100 で修正 |

---

## 2. Phase 1 — CI 障害

### 原因
`test/pipeline.test.ts` の `Object.fromEntries(...)` が `{ [k: string]: InstrumentRecord }` に推論され、
`{ ...fresh, OLD: stale }` のスプレッドで index signature が落ちて `{ OLD: InstrumentRecord }` になった。

### 修正 (#100, コミット 02cbb0c)
`Record<string, InstrumentRecord>` を明示。`any`・型アサーション・`@ts-ignore` は使っていない。

### テストが本当に検証しているか
書き直して、次の 5 つを明示的に検査するようにした。

| 性質 | 検査 |
|---|---|
| 古い銘柄が母集団に混入しない | 正常 6 銘柄の評価が、PE 190 の古い銘柄を足す前と完全に一致 |
| 古いスコアカードが残らない | valuation / quality / growth / factors がすべて null (0 でもない) |
| 正常銘柄が汚染されない | F0 だけでなく 6 銘柄すべて |
| 正常な価格取得後に再評価される | 新しいバーで作り直すと評価が付き、警告が消え、**こんどは F0 の評価が変わる** (= 上の不変が偶然ではない) |
| 欠損とゼロを混同しない | PER が null の銘柄に PER の値が入らない |

**変異テスト (手元)**: 除外を無効化する (`usable` を常に true) → 落ちる。スコアカードの消去を消す → 落ちる。

### 検証結果

| 検査 | 手元 (#100 時点) | CI |
|---|---|---|
| TypeScript 型検査 | 成功 | 成功 |
| TypeScript 全テスト | 387 成功 / 0 失敗 / 0 スキップ (4.3 秒) | 成功 |
| Python 全テスト | 148 成功 (25.0 秒) | 成功 |
| ruff | 成功 | 成功 |
| 言語間パリティ | 10 成功 | 成功 |
| 共有設定のドリフト | 差分なし | 成功 |
| データ辞書の整合性 | 変更なし | 成功 |
| 研究パイプラインのスモークテスト (R001 --quick) | 完走 (生成物はコミットしていない) | 成功 |
| CodeQL | — | **未実行**。非公開リポジトリでは Code Scanning が有料のため、ワークフローが意図的に skip している。代わりに zizmor (ワークフロー監査) が走る |
| Worker のビルド | — | Workers Builds: success / deploy.yml: success |

最終 (#103 時点) の TypeScript テスト: **400 成功 / 0 失敗 / 0 スキップ (4.2 秒)**。

---

## 3. Phase 2 — マージ・デプロイの構造的安全性

### 実際の設定 (API で確認)

| 項目 | 結果 |
|---|---|
| ブランチ保護 `GET /branches/{branch}/protection` | **403** "Resource not accessible by integration" (このセッションの権限では読めない) |
| Rulesets `GET /rulesets` | **403** "Upgrade to GitHub Pro or make this repository public" |
| リポジトリ | private |

非公開リポジトリのブランチ保護と Rulesets は、GitHub Free では使えない (Pro 以上)。
**よって次の項目はどれも「有効」ではない**: 必須 CI チェック、ドラフトのマージ禁止、強制 push 禁止、
既定ブランチの削除禁止、古いコミットの CI 結果の再利用禁止。

### 実装した代替策

| 対策 | 内容 | 確認 |
|---|---|---|
| マージ直前の HEAD SHA 照合 | このセッションのマージはすべて `PUT /pulls/{n}/merge` に `sha` を付けた。確認後に別のコミットが積まれていればマージは拒否される | #100〜#102 で実施 |
| マージ後の検査 | ci.yml / deploy.yml は既定ブランチへの push でも走る (既存) | マージ後の 1d6f953 / b17c11d で全チェック成功を確認 |
| デプロイ前の必須検査 | deploy.yml の deploy ジョブは verify ジョブ (型・テスト・lab・パリティ) の成功が前提 (既存) | 0ce2941 では verify が失敗し、deploy は skipped になっていた |
| デプロイ対象と検証済みコミットの一致 | deploy.yml が `wrangler deploy --var QAIZ_COMMIT_SHA:<sha>` で注入し、本番の `/api/health` の `build.commit` が一致しなければ失敗 (#101) | **b17c11d のデプロイで本番が同じ SHA を返すことを確認** |
| 秘密情報スキャン | CI に detect-secrets 1.5.0 を追加 (#101)。監査済みベースライン (偽陽性 56 件、値のハッシュのみ) にない検出で落ちる | 架空の AWS キーで落ちること、自分のテストの SHA を検出したことを確認 |
| ワークフローの権限 | 全ワークフローが `contents: read` (CodeQL のみ security-events: write)。変更なし | zizmor 1.32.0 (high 以上) 指摘 0 |

### 残っている穴 (このリポジトリの中では塞げない)

1. **Cloudflare Workers Builds が GitHub CI と無関係にデプロイしている。**
   0ce2941 (Worker CI 失敗) でも `Workers Builds: qaiz` は success。検証前のコードが本番に出る経路が開いている。
   今回は不具合がテストだけだったので本番のコードには影響しなかった。
   **対処にはダッシュボードでの操作が要る**: Workers Builds の自動デプロイを止めて deploy.yml に一本化する
   (または Workers Builds をビルドのみにする)。
   #101 以降は `/api/health` の `build.commit` が null なら「Workers Builds が出した版」と判別できる。
   Workers Builds が deploy.yml の後に走った場合、`--var` で入れた SHA が消える可能性がある (未確認)。
   そのときは本番照合ステップが失敗して知らせる。
2. **失敗した CI のままマージできる。** 代替として、マージ前にチェックを確認する運用しか無い。
   GitHub Pro にするか、リポジトリを公開すれば、ブランチ保護と Rulesets が使える (有料化は無断で行わない)。
3. 秘密情報スキャンは **git 履歴を走査していない** (追跡中のファイルのみ)。

---

## 4. 修正した不具合 (このセッション)

| PR | コミット | マージ | マージ後のデプロイ | 内容 |
|---|---|---|---|---|
| #97 (前回) | 912be82 | ca3b234 | success | GBp/GBP の単位ずれ、売上 3 年 CAGR、期待ギャップの max、否定条件の未照合、加速・リスクの文言、PortWatch の一時エラー |
| #100 | 02cbb0c | 1d6f953 | success (本番スモークテスト含む) | 既定ブランチの型エラー。古い銘柄除外テストの強化 |
| #101 | 2b7fb42 | b17c11d | success (本番コミット照合 成功) | `.env` の除外、秘密情報スキャン、本番コミットの照合 |
| #102 | 6f90b35 | d845b4c | success (本番コミット照合 成功) | 異常値の総数・種類別件数・分類 (Phase 5 の区分)、項目別の被覆率、AI 失敗の分類、AI 要約の出所の混在 (`ruleFilled`) |
| #103 | f3fd7e2 | c060a98 | この文書の作成時点で実行待ち | 全部コピー / TXT: 未完了ページを完了扱いにしない、目録 (形式・時刻・コミット・成否・SHA-256)、20 万 / 50 万 / 100 万文字の完全性テスト |

マージはすべて、全チェック成功を確認したうえで、`sha` を指定して行った (§3)。

### 変更ファイル (#100〜#103)
`test/pipeline.test.ts`, `.gitignore`, `.secrets.baseline`, `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`,
`src/index.ts`, `src/types.ts`, `src/quality.ts`, `src/ai/brief.ts`, `src/ai/errors.ts` (新規), `public/index.html`,
`test/integrity.test.ts` (新規), `test/copy-download.test.ts`, `docs/INTEGRITY_AUDIT.md` (新規)

### API 互換性
すべて追加のみ。既存のフィールドは消していない。

- `/api/health`: `build`
- 品質: `anomalyTotal`、`anomalyByKind`、`fundamentalsFieldCoverage`、`anomalies[].class`
- `NewsBrief`: `failureClass`、`ruleFilled`

下流 (genesisvault, VAIZ) が読む `research/feed.json` の形は変えていない。

---

## 5. 実測値

| 項目 | 値 |
|---|---|
| 本番の Worker が報告するコミット | b17c11d (#101 のマージ) — deploy.yml の照合ステップで確認 |
| 本番の異常値の総数・項目別の被覆 | **未計測** (#102 のデプロイ後に品質タブで見られる。この環境から本番ドメインへは接続できない: プロキシが拒否) |
| AI 要約の失敗の分類 | **未計測** (#102 のデプロイ後の `degradedReason` に出る) |
| 収集の鮮度 (中央値・P90・P95) の変更前後 | **未計測** (収集方式を変えていないので比較の対象が無い) |
| CPU 時間・外部フェッチ数の変更前後 | **未計測** |
| 無料枠への影響 | CI のジョブが 1 本 (detect-secrets、約 1 分) 増えた。Worker の実行時の処理は増やしていない (`/api/health` に定数を 1 つ足しただけ)。全部コピーは `/api/health` を 1 回多く呼ぶ (クライアント側)。有料サービスは導入していない |

---

## 6. 着手していない Phase と理由

この指令は 16 フェーズあり、どれも数日〜数週間の規模がある。CLAUDE.md の「大規模な書き換えをしない。小さく変更し、テストし、次へ」に従い、
P0 (CI・安全性) と、すぐ検証できる P1/P2 の欠陥を優先した。以下は **実装していない**。

| Phase | 状態 | 次の一手 (小さい順) |
|---|---|---|
| 3 時間整合性 (9 種の時刻・10 分類) | 未着手 | 現状は `fetchedAt` / `lastBarDate` / `behindMarket` (#99) まで。まず InstrumentRecord に `effectiveAt` と `processedAt` を分けて持たせ、`snapshotAt` と区別する。公式取引日は未取得 (取引所カレンダーの無料ソース未確認) |
| 4 適応型収集 | 未着手 | 現行のラウンドロビンで、取得の経過時間の分布 (P50/P90/P95) をまず記録する。比較の基準が無いまま優先度付けを入れない。Reddit の 429 は Retry-After を Durable Object に保存しないと守れない |
| 5 単位整合性 (残り) | 一部 | GBp (#97)、異常値の分類 (#102) は済み。ADR 換算比率・株式分割・四半期/通期の混在は未監査 |
| 6 数理監査 | 未着手 | 既存のゴールデンベクタ (stats.ts ↔ xsection.py) は CI で検証されている。Z・MAD・ウィンザライズの性質テスト (平行移動・尺度の不変性、分散 0、全欠損) を足すのが最初 |
| 7 予測検証 (Purged CV・Newey-West・ブロックブートストラップ) | 未着手 | R002/R003 の既存結果 (価格系 8 柱に有意な予測力なし) は変更していない。R004 は事前登録から始める |
| 8 三点相互作用 | 未着手 | 研究の前提 (各観測の時刻・遅延・誤差の台帳) が Phase 3 に依存する |
| 9 物理観測 | 前回の PortWatch 一時エラー対応のみ | 海峡の長期の異常 (3 月から −99%) を「毎日の新規異常」と扱っていないかの監査 |
| 10 AI | 一部 | 失敗の分類と出所の開示 (#102)。ニュース処理の 7 段への分離、プロンプトインジェクション耐性は未着手 |
| 11 由来 | 一部 | コミット SHA (#101)。スナップショット ID・計算式の版は未実装 |
| 12 エクスポート | 一部 | TXT の目録と SHA-256 (#103)。JSON / JSONL / CSV / 差分出力は未実装 |
| 13 自動回帰検出 | 未着手 | 同一入力で新旧コードを比べるには、入力スナップショットの固定が先 |
| 14 敵対的検証 | 一部 | 既存テスト + 今回の「壊したデータで落ちる」テスト。全データ源停止・同時実行・途中デプロイ失敗は未検証 |

---

## 7. 残存リスク

1. **Workers Builds による未検証デプロイ** (§3-1)。最も重い。ダッシュボードの設定変更が要る
2. **CI 失敗のままのマージ** (§3-2)。#99 で実際に起きた
3. **AI の予算超過の判定語は実物で未確認**。`neuron / allocation / quota` を含まない文面なら `unknown` になる (誤分類ではなく分類不能として出る)
4. 秘密情報スキャンの **ベースラインの行番号ずれ** でテストファイルを編集すると CI が落ちることがある。
   `detect-secrets scan --baseline .secrets.baseline` で更新し、差分を監査して commit する
5. 全部コピーで、ページの一部だけが `.err` を出しても **ページ全体を「エラー」とする** (保守的な側に倒した)

## 8. 今後の研究課題

以下の数字は 2026-12-01 のダッシュボード表示 (予測検証タブ) を読んだもので、このセッションで再計算していない。

- 加速の柱 (ウェイト 10.1%) の符号: 126 日で t −2.2、84 通りの試行に対して必要な t ≈ 3.4 に届かない。R004 で事前登録した問いとして検証する
- レジーム別の IC (上昇 +0.060、レンジ +0.006、下降 −0.140) が、重なりを補正した検定でも残るか (Newey-West / ブロックブートストラップ)
- 「強い」と出したセクターの 5 日超過率 61% と「弱い」の 42% の非対称が、重複期間を除いても残るか
