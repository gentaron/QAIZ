# COMPLIANCE — 権利台帳と 3 つの関門

2026-12-03 から、QAIZ は **deny-by-default** で動く。第三者のデータは、所有者 (人間) が
利用条件と許諾を確認して権利台帳に記録したものだけを取得・公開する。初期状態では
**どの外部データ源も許諾していない** ので、市場分析・ニュース・SNS・現実世界の観測・FX・
World Field・統合観測・研究フロンティアは、取得も公開も止まっている。

公開しているのは自前の内容だけ: 暦 (天文計算)・公表予定 (手で転記、各行に一次資料)・方法論・
権利台帳・規約類。

蓄積済みのデータは **消していない**。読み出し口を閉じただけ。PIT ジャーナルの掃除 (`prunePit`、
400 日) はパイプラインの中でしか走らないので、収集を止めている間は何も消えない。

背景は 2026-12-03 の国際法規制調査 (投資助言規制: マレーシア CMSA・日本 金商法・米国 Advisers Act・
EU MiFID/MAR ほか / Yahoo・Stooq・Reddit・報道 RSS の規約と著作権 / GDPR・APPI・PDPA /
EU AI Act 第 50 条)。

---

## 権利台帳 `configs/data_rights.json`

手で編集する台帳 (生成物ではない)。Worker (`src/compliance/rights.ts`) と研究ラボ
(`lab/qaiz_lab/rights.py`) が同じファイルを読む。

```json
{
  "id": "stooq",
  "hosts": ["stooq.com"],
  "licenseStatus": "unverified",     // cleared | unverified | blocked
  "automatedAccess": "unknown",      // allowed | prohibited | unknown
  "commercialUse": "unknown",
  "redistribution": "unknown",
  "mcpDistribution": "blocked",
  "attributionRequired": true,
  "reviewedAt": null,                 // YYYY-MM-DD
  "reviewer": null,
  "evidence": []                      // 規約の URL と確認日、契約番号、書面の所在
}
```

### 許諾の付け方 (所有者だけが行う)

1. 規約・契約・書面の許諾を読む。読んだ版の URL と日付を控える
2. `licenseStatus` を `cleared` にし、`reviewer`・`reviewedAt`・`evidence` を埋める。
   **3 つのどれかが欠けていれば cleared と書いても通らない** (テストが検査する)
3. 許された用途だけ `allowed` にする:
   - 取得 = `automatedAccess`
   - 公開 = 取得 + `redistribution` + `commercialUse`
   - MCP 配布 = 公開 + `mcpDistribution`
4. 帰属表示が要るなら `attribution` に文言を書く
5. `npm test` と `cd lab && pytest` を通す。`test/compliance.test.ts` の「出荷時の状態」の 3 行
   (cleared 0 件・advisory / AI 停止) は、許諾を登録したら合わせて更新する

**AI エージェントやスクリプトは cleared にしない。** 調べた結果を `notes` に書くまで。

### 機能ごとの確認 `features`

| 名前 | 対象 | 開ける条件 |
|---|---|---|
| `advisory` | 見通し・ランキング・スクリーナー・プリセット・予測・期待・フィード・概況 | データの許諾に加えて、投資助言規制について専門家の確認 |
| `ai-generated-text` | Workers AI の要約・センチメント | 入力の許諾 + 透明性表示 (EU AI Act 第 50 条) の実装と確認 |

---

## 3 つの関門

### 1. 取得 (egress)

- `src/compliance/egress.ts`: Worker の入口 (`fetch` / `scheduled`) で `globalThis.fetch` を包み、
  **取得が許諾された出所のホスト以外への要求をネットワークに出す前に拒否する**。取得コード側に
  書き忘れがあっても漏れない。止めた通信は内部ログに限定し、公開 API には出さない
- cron は、その仕事が触る出所すべての取得が許諾されているときだけ起動する (`COLLECTORS`)
- Workers AI は `features.ai-generated-text` が開くまで、呼ぶと必ず失敗する env を渡す
  (既存コードは AI の失敗を語彙・規則ベースへの劣化として扱う)
- 研究ラボ: `rights.require("jquants")` が外へ出る前に止める

### 2. 公開 (`/api/*`・MCP・静的ページ)

- `src/compliance/rights.ts` の `SURFACES` が公開面と出所の対応表。**載っていないパスは常に 451**
- 止めた公開面は、処理に入る前 (保存領域にも触れる前) に `451 Unavailable For Legal Reasons` と
  理由・不足している出所・台帳の場所を返す
- 手動更新 (`POST /api/refresh` など) は、認証より前に収集の許諾を確かめる
- MCP: 依存する公開面が止まっている道具は `tools/list` に出さない。`qaiz_api` や `fetch` 経由でも
  同じ関門を通る。MCP 配布は公開とは別の許可 (`mcpDistribution`) が要る
- 静的ページ: 旧ダッシュボードは `legacy/public/` に退避し、配信していない。研究 JSON
  (`correlation.json`・`r002.json`) も配信しない (lab の出力先を `legacy/public/research/` に変更)

### 3. 助言的な表示

`advisory: true` の公開面は、出所が全部許諾されていても `features.advisory` が開くまで出さない。

---

## いま公開しているもの

| パス | 中身 |
|---|---|
| `/` `/almanac.html` `/methodology.html` `/philosophy.html` `/rights.html` `/legal/*` | 自前のページ (インラインのスクリプト・スタイルなし) |
| `/api/health` | 稼働確認 |
| `/api/compliance` | 権利台帳と、公開面・収集ごとの現在の判定 |
| `/api/almanac` | 天文計算と暦法 |
| `/api/calendar` | 手で転記した公表予定 (一次資料つき) と天文イベント |
| `/api/mcp` | 上の 4 つだけを配る (`qaiz_rights`・`qaiz_almanac`・`qaiz_calendar` など) |

## 下流への影響 (genesisvault, VAIZ)

`/api/feed` (gentaron.feed/1) と `/api/atlas` は 451 を返す。下流は 451 を「停止中」として扱い、
古い値を新しいものとして表示しないこと。本文の形は変えていない (再開すれば同じ形で戻る)。

## 運用で残っていること (コードの外)

- 連絡先: `legal/contact.html` は運営者の公開リポジトリ (gentaron/seo) の Issue と note を案内している。
  専用のメールアドレスを用意できたら差し替える
- 投資助言規制・個人情報保護・著作権の判断は、各国の専門家の確認を受けていない。このコードは
  「確認が済むまで出さない」ための仕組みであって、法的な助言ではない


## 公開境界の追加強化 (2026-12-03)

- 外向き通信は HTTPS の標準ポート・認証情報なしの URL のみ許容し、リダイレクトを自動追跡しない。
- 公開台帳は状態と確認日などの最小限の情報のみ。確認者の実名・契約書・内部メモ・秘密の証拠 URL は公開 Git にコミットしない。証拠はアクセス制限された場所に保管し、台帳には非機密の参照 ID を記録する。
- ビルド時に public/ のファイル名を明示的な許可リストで検査する。シンボリックリンクや未審査アセットを拒否する。許可済みファイルへのデータ混入を防ぐ内容レビューも別途必要。
- 旧データの再公開前に、取得時の許諾・保存権限・削除義務・由来を確認する。第三者の情報源を一件も cleared にしていない。
- 既存の Git 履歴、過去のデプロイ、プレビュー、CDN キャッシュ、ストレージのアクセス権はこの変更では消えない。別途監査・必要に応じて失効または適法な削除を行う。
- 独立した非公開研究環境を構築するときも、取得自体の権限が不明な出所は停止し続ける。公開環境から非公開ストレージへの読み取り権限は付与しない。

## キュレーション限定の公開審査 (2026-12-03)

目的は一般情報のキュレーションと記述的市場観測。投資助言、売買・保有推奨、投資戦略、勧誘・仲介を提供しない。すべての第三者データ公開面は、出所の許諾や旧機能の確認とは独立した `features["public-curation:<path>"]` を要求する。初期値は全て blocked。旧出力に含まれる推奨・目標価格・ランキング・売買評価はそのまま公開しない。再設計された非推奨の出力について、適用法、データ権利、帰属、保存、個人情報、AI 透明性、利益相反、対象地域、公開キャッシュ、下流経路を運営者が確認し、必要に応じ専門家に相談する。単なる名称変更・免責・無料提供は審査の代替にならない。全法域への適法性の認証ではない。

参考: [Malaysia SC guidance](https://www.sc.com.my/resources/media/media-release/sc-issues-guidance-for-finfluencers)、[ESMA investment recommendations](https://www.esma.europa.eu/press-news/esma-news/requirements-when-posting-investments-recommendations-social-media)、[ASIC online financial discussion](https://www.asic.gov.au/regulatory-resources/financial-services/giving-financial-product-advice/discussing-financial-products-and-services-online)。

## Integrity: 独立した取得・公開審査

- **誠実性 / Integrity**: 正確そうに見せることより、根拠と限界を正直に伝える。欠損をゼロとせず、相関を因果とせず、仮説を事実としない。
- **尊厳 / Dignity**: 他者の権利、個人の尊厳と名誉を守る。公開されていることを取得・再配信の許可とみなさない。
- **節度 / Restraint**: 目的のない収集、監視、刺激的なランキング、過剰な自動化を避ける。必要性を説明できない情報は扱わない。
- **智慧 / Wisdom**: 一次資料、観測時点、反証可能性、不確実性を重視する。AIや自分の判断を絶対視しない。
- **責任 / Responsibility**: 適用法と利用条件を尊重し、訂正・削除・利益相反・AIの透明性を確認する。確認できない場合は停止する。
- **実践 / Practice**: 理念は免責文だけで終わらせない。取得・保存・加工・公開・MCPの関門と、失敗時に閉じるテストで検証する。

取得には automatedAccess に加え storage と processing が allowed であることが必要。保存を伴う既存パイプラインのため、どちらか未確認ならネットワーク要求前に停止する。Python ラボも同じ条件。保存期間・削除作業そのものの実行をこの判定が保証するわけではない。

各 public-curation 機能の reviewChecks は次の全項目を明示的に true とし、所有者の確認者・日付・証拠を伴う場合に限り通る。初期状態はすべて false。false・欠落・型違いは停止。審査記録は実装の代替ではない。

- `purposeNecessary`
- `rightsAndRetentionReviewed`
- `provenanceAndUncertaintyReviewed`
- `privacyAndHarmReviewed`
- `nonAdvisoryOutputReviewed`
- `aiAndConflictsReviewed`
- `applicableLawReviewed`
- `correctionsReady`
- `outputAndReleaseTestsReviewed`

公開前に非推奨の出力へ再設計し、出典・帰属・時点・欠損・不確実性・AI・利益相反・個人データ・訂正削除を実データと各公開経路で確認する。古い助言的表示や生データを台帳だけで復活させない。未確認の地域への提供、権利や安全性の保証はしない。履歴、キャッシュ、保存領域、地域別制限は個別監査が必要。
