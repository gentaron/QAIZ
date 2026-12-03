# QAIZ World Field — Quantum-geometric AI Zone

**一般情報のキュレーション・記述的市場分析の研究プロジェクトです。投資助言ではありません。**

> General information curation and descriptive market research only. No investment advice, recommendations, investment strategies, solicitation or brokerage.

QAIZ は Genesis Vault の独立研究ノート。情報を整理・分類し、観測と仮説を区別する方法を研究する。投資家の個別事情に合わせた助言、金融商品の売買・保有推奨、目標価格、資産配分の指示、勧誘や取引仲介は提供しない。Quantum-geometric は状態空間として観測する設計上の名称で、量子計算を使用しているという意味ではない。

## 現在の公開状態 (2026-12-03)

第三者データの取得と公開は停止中。権利台帳の許諾済み出所は **0 件**。公開版には自前の方法論、思考と人生哲学、暦・手動登録の公表予定、公開状況、規約類を掲載する。過去の市場・ニュース・SNS・FX・物理観測・研究データの API と MCP は停止。停止中の API は 451 を返す。旧機能は研究コード・履歴として残るが、利用できる公開サービスではない。

| 公開ページ | 内容 |
| --- | --- |
| `/` | 目的・提供範囲 |
| `/almanac` | 天文計算と公表予定（一次資料を確認） |
| `/philosophy` | 八原則、自然・自由・慈愛・智慧・実践 |
| `/methodology` | 観測・検証方法 |
| `/rights` | 公開状況と権利確認 |
| `/legal/` | 利用規約、免責、プライバシー、訂正・削除 |

公開 API: `/api/health`、`/api/compliance`、`/api/almanac`、`/api/calendar`。MCP は許可された公開面だけに限定する。第三者データや旧分析は汎用 API、MCP、静的 JSON、キャッシュからも再公開しない方針。

## 公開方針と国際的な運用

- 自動取得、保存・加工、商用利用、再配布、MCP、AI 処理の権限を用途別に確認する。公開情報・無料・キー不要は許諾の証明ではない。
- データ源の許諾と、公開面単位の `public-curation:<path>` 審査は別。未確認は停止。旧ランキング、予測、シグナル、スクリーナー、目標価格や売買評価をそのまま再開しない。
- 観測時点、出典、欠損、検証範囲と不確実性を区別する。利益相反・広告・AI 生成を適切に表示し、誤認・相場操縦・無許諾配信・個人追跡を助長しない。
- 適用法、消費者保護、個人データ保護、知的財産、金融規制を尊重する。免責だけで合法とは判断せず、必要な確認・登録等がない場合は提供しない。全法域への適合を保証するものではない。
- 過去のデータの保存・削除義務、Git 履歴、旧デプロイ、CDN、ストレージ、地域別提供制限は別途監査が必要。公開リポジトリに秘密の契約証拠や個人データを置かない。

実装と審査手順: [COMPLIANCE.md](COMPLIANCE.md)。運用者の確認なしに台帳を cleared にしない。

## 構成と開発

- `public/`: 審査済み静的サイト。公開アセット許可リストで検査。
- `src/`: Cloudflare Worker、API、MCP、旧分析・観測エンジン。
- `configs/data_rights.json`、`src/compliance/`: 権利台帳・取得／公開関門。
- `lab/`: Python 研究ラボ。外部データの許諾が未確認なら取得停止。
- `legacy/public/`: 旧画面と研究出力。配信対象外。
- `scripts/public-boundary.mjs`: 未審査の静的ファイル・シンボリックリンクを拒否。
- `test/`: 回帰テスト（架空の許諾はテスト専用、本番の許諾ではない）。

```bash
npm ci
npm run typecheck
npm test
npm run lab:test
```

ローカル開発は `npm run dev`。実データを使う作業・公開は審査後のみ。Cloudflare Workers の本番リリースは検証済みの既定ブランチと運用者のレビューを経る。旧分析機能の研究仕様は Git 履歴、[RESEARCH_PROTOCOL.md](RESEARCH_PROTOCOL.md)、[DATA_DICTIONARY.md](DATA_DICTIONARY.md) を参照。旧 README の機能紹介は現行の公開仕様ではない。

## 思想・運用・連絡

八つの人生哲学は市場分析から独立した自前の思想ノート。生命と時間の有限性、自然・自由・慈愛・智慧・実践を大切にする。

権利侵害、訂正、削除、プライバシーに関する連絡は [公開窓口](https://github.com/gentaron/seo/issues) で「QAIZ」と明記する。公開 Issue に個人情報・機密を記載せず、非公開連絡の希望だけを伝える。専用窓口は未整備。コードのライセンスは [LICENSE](LICENSE) を参照し、第三者データへの再利用権を意味しない。
