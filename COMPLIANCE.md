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
| `commerce:methodology` | 独自の方法論・合成データの例の有料提供 | 運営者の資格・登録・税・販売条件の確認。市場データ・ランキング・予測は対象外 |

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
| `/api/mcp` | 招待キーを持つ人にだけ、上の 4 つだけを配る (`qaiz_rights`・`qaiz_almanac`・`qaiz_calendar` など) |

## 下流への影響 (genesisvault, VAIZ)

`/api/feed` (gentaron.feed/1) と `/api/atlas` は 451 を返す。下流は 451 を「停止中」として扱い、
古い値を新しいものとして表示しないこと。本文の形は変えていない (再開すれば同じ形で戻る)。

## 即答の道具 (`/api/fast/*`、2026-12-30)

所有者の個別の指示で `endoflife-date` (MIT) と `osv-dev` (npm・PyPI の範囲。CC BY 4.0 / Apache 2.0) を許諾済みにし、
MCP だけで配る (台帳への記入と条件の読み取りは AI が代行。根拠は `evidence`)。素の URL は 403。
npm と PyPI の登録所は、有料提供の可否が規約に明記されていないので、所有者の指示でコードと台帳から外した。
**商用利用と再配布を明記したライセンスのある出所だけを組み込む。**

## 石ころ層 (`lab/qaiz_lab/pebbles/`、2026-12-29)

研究ラボの中だけで使い、Worker の公開面は無い (`SURFACES` に足していない)。取得は `collect.py` が
要求を出す前に台帳を確かめ、許諾済みホストの外へのリダイレクトも拒否する。公開ブランチに積む
`pebble-archive.yml` は `redistribution` と `commercialUse` まで確認された出所だけを取る。
2026-12-29 に所有者が個別に指示し、10 の出所を許諾済みにした (台帳への記入と条件の読み取りは AI が代行。
根拠は `evidence`)。火球 (`nasa-jpl-fireball`) は止めたまま。内訳は `PEBBLES.md`。

## 運用で残っていること (コードの外)

- 連絡先: `legal/contact.html` は運営者の公開リポジトリ (gentaron/seo) の Issue と note を案内している。
  専用のメールアドレスを用意できたら差し替える
- 投資助言規制・個人情報保護・著作権の判断は、各国の専門家の確認を受けていない。このコードは
  「確認が済むまで出さない」ための仕組みであって、法的な助言ではない


## 公開境界の追加強化 (2026-12-03)

- 外向き通信は HTTPS の標準ポート・認証情報なしの URL のみ許容し、リダイレクトを自動追跡しない。
- 公開台帳は状態と確認日などの最小限の情報のみ。確認者の実名・契約書・内部メモ・秘密の証拠 URL は公開 Git にコミットしない。証拠はアクセス制限された場所に保管し、台帳には非機密の参照 ID を記録する。
- ビルド時に public/ のファイル名を明示的な許可リストで検査する。シンボリックリンクや未審査アセットを拒否する。許可済みファイルへのデータ混入を防ぐ内容レビューも別途必要。
- 旧データの再公開前に、取得時の許諾・保存権限・削除義務・由来を確認する。第三者の情報源を一件も cleared にしていない (2026-12-03 時点。その後は「石ころ層」の節)。
- 既存の Git 履歴、過去のデプロイ、プレビュー、CDN キャッシュ、ストレージのアクセス権はこの変更では消えない。別途監査・必要に応じて失効または適法な削除を行う。
- 独立した非公開研究環境を構築するときも、取得自体の権限が不明な出所は停止し続ける。公開環境から非公開ストレージへの読み取り権限は付与しない。

## キュレーション限定の公開審査 (2026-12-03)

目的は一般情報のキュレーションと記述的市場観測。投資助言、売買・保有推奨、投資戦略、勧誘・仲介を提供しない。すべての第三者データ公開面は、出所の許諾や旧機能の確認とは独立した `features["public-curation:<path>"]` を要求する。初期値は全て blocked。旧出力に含まれる推奨・目標価格・ランキング・売買評価はそのまま公開しない。再設計された非推奨の出力について、適用法、データ権利、帰属、保存、個人情報、AI 透明性、利益相反、対象地域、公開キャッシュ、下流経路を運営者が確認し、必要に応じ専門家に相談する。単なる名称変更・免責・無料提供は審査の代替にならない。全法域への適法性の認証ではない。

参考: [Malaysia SC guidance](https://www.sc.com.my/resources/media/media-release/sc-issues-guidance-for-finfluencers)、[ESMA investment recommendations](https://www.esma.europa.eu/press-news/esma-news/requirements-when-posting-investments-recommendations-social-media)、[ASIC online financial discussion](https://www.asic.gov.au/regulatory-resources/financial-services/giving-financial-product-advice/discussing-financial-products-and-services-online)。

## 世界の市場観測の再開候補

トップは取引所の公式ページへの手動リンクを掲載する。サイト側はリンク先の株価、本文、画像を取り込まない。株価の内製表示や計算に進むときは、取引所・商品・地域、日次終値／遅延／リアルタイム、外部表示・再配布・キャッシュ・派生指標を契約単位で確認する。例として [Twelve Dataの終値データ条件](https://support.twelvedata.com/en/articles/12682324-end-of-day-eod-pricing-market-data) は、外部のエンドユーザー向け配布に追加の権利または書面契約が必要としている。契約・有料利用・データ取得は開始していない。

ECBの参考為替は、独立した候補 `ecb-reference-rates` と `public-curation:/api/reference-rates` に登録。実装は [ECBデータAPI](https://data.ecb.europa.eu/help/api/data) の EXR の5通貨・各2観測に固定し、接続先や対象はリクエストで指定できない。取引レートや旧FXの予測と混ぜない。[ECBの転載条件](https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html) と [参考値の利用方針](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html) を出発点に、APIでの自動取得、正確な表示、前回比の算出、15分キャッシュ、公開形態、帰属表示、第三者データ例外を所有者が確認する。両方の審査が揃うまでは数値を取得せず、APIは451。MCP配布は引き続き停止。

## 公開の一次資料ディレクトリ

`GET /api/sources` と `qaiz_sources` は、編集した出所名、地域、対象範囲、公式リンクだけを返す。`search` / `fetch` でも `source:<id>` として参照できる。リンク先へのサーバー通信や、その本文・価格・非公開データの転送は行わない。既定6件、最大12件。データリンクの追加では台帳上の取得・公開・MCP許諾の状態を変更しない。

実データを追加する際の優先候補（レビュー前の調査。以下は実行許諾を付与する記録ではない）:

| 候補 | 対象を限定する | 承認前に残る確認 |
| --- | --- | --- |
| [e-Stat利用規約](https://www.e-stat.go.jp/terms-of-use) | 総務省が作成する公表統計の集計値、系列定義、出典 | API個別規約、元表の第三者権利、出典と加工表示、商用画面とMCPそれぞれ |
| [EIA 再利用案内](https://www.eia.gov/about/copyrights_reuse.php) | EIAが作成する米国の電力・在庫などの数値系列 | API利用条件と系列の第三者権利表示、帰属、単位・改訂、キャッシュとMCP配布 |
| [世界銀行 Open Data ライセンス](https://datacatalog.worldbank.org/public-licenses) | 世界銀行自身がCC BY 4.0で公開した系列のみ | 系列単位の出所・例外、追加条件、帰属と変更表示 |
| [USGS 著作権案内](https://www.usgs.gov/faqs/are-usgs-reportspublications-copyrighted) | USGS作成の地震・鉱物の数値と観測時点 | 米国外の提供条件、第三者帰属の有無と観測内容の限定 |
| [JPX J-Quants](https://www.jpx.co.jp/english/markets/other-data-services/j-quants-api/index.html)・[Twelve Data 終値](https://support.twelvedata.com/en/articles/12682324-end-of-day-eod-pricing-market-data) | 取引所・銘柄・価格粒度・遅延を契約で指定 | 個人用契約の範囲、公開WebとMCPの外部表示、計算結果とキャッシュの扱いを書面確認 |

海外の公的資料であっても、公開場所・提供先、第三者素材、個人データ、対象とする提供形態は別々に確認する。利用条件が未確認の出所には、公開用APIから通信しない。

## QAIZを起点にした観測連携

QAIZが表示・検索の起点になり、Undercurrentは短期の手動編集ノートを供給する。QAIZの `GET /api/observations` / `qaiz_observations` は、Undercurrentの同名公開APIへの固定GETだけを許容する。呼び出し元の認証情報・Cookieを渡さず、リダイレクト追従を拒否する。上流の生レスポンスを渡さず、スキーマ・供給元・日時・項目数とサイズを検証し、明示した項目だけを返す。確認期限の過ぎた観測は空、予定日を過ぎた項目は結果未確認とする。データは永続保存せず、QAIZの短期キャッシュは5分。日付の判定はマレーシア時間を使用する。価格・投資モデル・旧収集の通信は従来の権利台帳で制御する。

所属ラベルは Federation A、供給元が `urn:gentaron:workload:a:seo`、利用側が `urn:gentaron:workload:a:qaiz`。ラベルはデータの来歴を示す。API間の接続は固定のHTTPS URLを使用し、SPIREやSVIDによるランタイム認証はこの経路で行わない。ダッシュボードの資料内訳は登録済みリンクの数、為替の変化幅は公開許諾済みの参考値のみ。

### 数値データを増やすときの地域・用途確認

公開連携は自作文と一次資料リンクを扱う。取引所の株価、公開記事の翻訳、研究の要旨、第三者データセットの反復取得や再配布は、それぞれ対象系列・項目・Web／MCP配布形態で利用条件を確認する。[EUデータベース指令](https://eur-lex.europa.eu/eli/dir/1996/9/oj) 第7条はデータベースの抽出・再利用を扱う。公開収集の自動化は既存の承認手順を経る。

数値データ候補として、[マレーシア政府のOpen API](https://developer.data.gov.my/faq) は対象データにCC BY 4.0を案内している。発行元とデータセットの個別ページで権利・帰属・加工表記を確認してから、用途ごとに権利台帳を審査する。マレーシアの[SC投資助言ガイダンス](https://www.sc.com.my/regulation/guidance-notes-and-guiding-principles)と日本の[金融庁の市場参入ガイド](https://www.fsa.go.jp/en/policy/marketentry/guidebook/E01.pdf)も参照し、提供内容が投資判断の助言に当たるかはデータの著作権とは別に判断する。

### ダッシュボードの日付チャート

トップの観測タイムラインは、編集した公開観測の発行日と予定終了日を日別に集計する。資料の確認日を元資料の発行日に代用しない。日付を確認していない項目は一覧に残し、日別チャートには加えない。棒の色と凡例で公表済みと予定を区別し、日別内訳をテキストでも確認できる。市場欄の株価とECBの参考レートは公式ページから閲覧できる。データ取得・Web公開・MCP配布の審査状況は権利台帳で確認する。

### 市場分析

ホームの市場分析は、日付を固定した編集ノート。公表資料のリンク、個別の確認事項、解釈を見直す条件を掲載する。出典本文や市場データ系列を取り込まず、価格・指数の予測、銘柄の推奨やランキングにも使用しない。原典に対応する記述と条件付きの解釈は項目内で区別する。掲載内容の更新は、出典と確認時点を編集者が確認してから行う。

### 市場の公表情報と1Q

`configs/market-observations.json` は、QAIZが公表資料を開いて確認した日付・公式リンク・自作文を収める。市場の公表情報と `/api/1q/today`、`/api/1q/questions` の `market_context` が同じ版を参照する。新規の上流通信や転載・自動収集許可の付与は行わない。原典本文、表、画像、市場価格、数値系列は収録しない。

1Qでは、資料を直接確認した公表済み項目だけを `reported` として用いる。発行機関が異なる独立した条件と原典の重複排除を既存の1Qで確認し、同一発行機関の資料を独立根拠として重複計上しない。日程や公表結果未確認の行は根拠から外す。初観測はこの版でのQAIZの確認時刻で、公表日は発表元の現地日付。正確な公表時刻を登録していない行は `event_at` を null にする。確認期間外は空を返す。自動投資判断、銘柄推奨、市場モデルとは接続しない。

再配布条件を事前に確認しやすい候補として [BLSの著作権案内](https://www.bls.gov/opub/copyright-information.htm)、[EIAの再利用案内](https://www.eia.gov/about/copyrights_reuse.php)、[BIS統計の利用条件](https://www.bis.org/about/legal/permitted-use-statistics) を参照する。各条件にある例外・出典・提供形態を対象系列ごとに確認し、所有者が許諾を台帳に記録してから自動取得・数値配信を検討する。

### 市場チャート

世界銀行の年次統計を使った実質GDP成長率と貿易のGDP比は、[Our World in Dataが案内する公式埋め込み](https://ourworldindata.org/faqs)を使う。ブラウザはCSPに列挙した2件のチャートを発行元から直接読み込む。発行元・原典リンクを添え、別オリジンのサンドボックスで表示する。QAIZのWorker、API、MCPは埋め込みの数値や画像を取得・保存・配信しない。この埋め込みは権利台帳の取得・再配布許諾を変更しない。

「市場チャート」にはECBのユーロ対円・対米ドルの日次チャートと、EIAの戦略備蓄を除く米商業原油在庫の公式ページへのリンクを掲載する。EIAの在庫は週次統計で、原油価格チャートには使わない。

`GET /api/reference-rates/history` の候補は、ECBのEXR日次・EUR基準・JPYとUSDだけ。公開の可否は `ecb-reference-rates` の出所審査と `public-curation:/api/reference-rates/history` の公開面審査で判定する。どちらかが未確認なら、Workerは取得せず451を返す。MCP配布は停止。確定後も固定HTTPSのGETと15分キャッシュのみを使い、リダイレクトは許可しない。範囲は最大90暦日。キー・課金・追加ジョブは不要。観測日とECBの原値を表示し、欠損や非公表日は補完しない。参考値は取引目的に用いない。

審査時に [ECBの利用条件](https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html)、[ECBデータAPI](https://data.ecb.europa.eu/help/api/data)、[参考為替の説明](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html) を照合し、EXRの2系列、履歴取得、公開Web、短期キャッシュ、出所表記、有料提供時の条件を記録する。先物・取引所の株価はこの審査対象に含めない。EIA自身が作成した統計の再利用条件は [EIAの案内](https://www.eia.gov/about/copyrights_reuse.php) に掲示されている。外部ベンダーの価格表は別扱い。

### 端末内の月次物価分析

公開するのは計算コードと明示された架空データ。利用者が選んだEurostat形式のTSVはブラウザのメモリ内で読み、サーバーへ送信せず、ブラウザの永続ストレージにも保存しない。自動取得、公開データAPI、MCP配布、取引推奨は扱わない。原典と [Eurostatの再利用条件](https://ec.europa.eu/eurostat/help/copyright-notice) を画面から確認できる。将来数値をQAIZが取得・配布する場合は、対象系列の第三者権利の例外、出典・加工の表示、取得・保存・公開形態を所有者がそれぞれ審査する。

月次2025年基準（I25）の総合（TOTAL）とECOICOP v2の大分類だけを扱う。速度は過去12か月の平均対数変化、加速度はその後退3点差分。広がりと四分位範囲は有効13大分類中11以上で算出。頑健Zスコアは当月を含まない直前36か月を基準にする。公表時点のビンテージを復元せず、予測・バックテストや投資成果の検証には使わない。

世界銀行の [Global Database of Inflation](https://www.worldbank.org/en/brief/2025/05/04/inflation-database) の `hcpi_m` と、BISの [Consumer prices](https://data.bis.org/topics/CPI) の横持ちCSVまたは公式ZIPを端末内で追加処理する。配布物には元データを含めない。最大直近600か月を読み、世界表示は各月のサンプル中央値とし、市場・人口・GDPによるウェイトは使わない。地域集計の二重計上を避けるためBISのユーロ圏コードは世界計算から外す。国・地域間のばらつきは対数前年比の四分位範囲。10系列未満なら集計しない。各提供元の条件と原典を画面から参照できる。総合CPIを比較する際も、国ごとの指数定義や品目の違いが残る。
