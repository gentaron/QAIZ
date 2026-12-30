# Security Policy — QAIZ

## サポート範囲

`main` ブランチの最新コミットのみをサポートします。

## 脆弱性の報告

**公開 Issue に書かないでください。**

GitHub の [Security Advisories](https://github.com/gentaron/QAIZ/security/advisories/new)
から非公開で報告してください。72 時間以内に一次応答します。

報告に含めてほしいもの:

- 再現手順、または影響を受けるモジュールと行
- 想定される影響 (トークンの漏洩 / データ汚染 / 無料枠の枯渇 など)
- 影響コミット SHA (判明していれば)

## このリポジトリの攻撃面

QAIZ はキー不要の公開 API から取得したデータを、エッジで加工して配信します。
認証もユーザーデータもありませんが、**信用できない入力を扱う経路**は存在します。

| 攻撃面 | 内容 |
|---|---|
| 権利台帳の関門 (`src/compliance/`) | 許諾を確認していない出所に依存する `/api/*` は 451、外向きの `fetch` は許諾済みホスト以外を拒否、cron は起動しない。台帳 (`configs/data_rights.json`) を cleared にするには確認者・確認日・証拠が要る。テスト用の差し替え口 (`useRegistryForTesting`) を本番コードから呼ばない (テストが検査する)。詳細は `COMPLIANCE.md` |
| 外部フィード | RSS 8 本。**第三者が本文を書ける入力**。ダッシュボードへの描画時に `esc()` を外さないこと |
| Yahoo / Stooq | 非公式・無保証。応答形式の変更や欠損値を前提に、パース失敗でパイプライン全体を落とさない。取得できなかった値は推定で埋めず `null` のままにする |
| Workers AI | ニュース見出しを LLM に渡す。プロンプトインジェクションでセンチメント値を操作され得る。スコアは `±1.0` にクランプされる前提を外さないこと |
| Durable Object | 手動更新 (`POST /api/refresh`・`/api/physical/refresh`) は 16 文字以上の `REFRESH_TOKEN` が必須で、直近 60 秒以内の再実行は 429 (`src/guard.ts`)。トークン未設定なら無効 |
| MCP (`POST /api/mcp`) | 招待キー必須 (`src/mcp-access.ts`。所有者 1 本 + 招待 3 本、未登録なら全部拒否)・招待は月 30 回まで・読み取り専用。GET だけを内部で呼び、refresh 系は通さない (`checkPath`)。本文 64 KiB・バッチ 16 件・接続元 IP ごとに毎分 60 要求まで (isolate 単位のベストエフォート)。結果は `<untrusted-data>` で囲み、第三者の文章に書かれた指示に従わないようモデルに伝える (間接プロンプトインジェクション対策) |
| エッジキャッシュ | リクエスト時に外部へ取りに行く経路 (`/api/social`・`/api/unified`・`/api/frontier`) は、キャッシュの鍵に生のクエリを使わない。`?x=乱数` の連打を外部への連打にしないため (テストで固定) |
| 静的ページ | `public/_headers` で CSP (`script-src 'self'`・`style-src 'self'`。インラインのスクリプト・スタイルは 1 つも無い)・`X-Frame-Options: DENY`・HSTS など。API の応答にも `nosniff`・`default-src 'none'` の CSP を付ける。旧ダッシュボードは `legacy/public/` で配信しない |
| スクリーナー | `POST /api/screener` は任意のドットパスでレコードを射影できる。参照先は Durable Object に入っている公開データのみで、環境変数やシークレットには到達しない |
| Secrets | 任意の `FINNHUB_API_KEY` / `ALPHA_VANTAGE_API_KEY` のみ。`wrangler secret put` で登録し、`wrangler.toml` にはコミットしない |

### 特に注意してほしい変更

- **`public/` にインラインスクリプトを足す変更** — 今は 0 本で `script-src 'self'` だけ。足すなら
  `node scripts/update-csp.ts` でハッシュを入れる (`test/security-headers.test.ts` が食い違いを落とす)。
  できれば足さず、`public/site.js` に書く。
  インラインのイベントハンドラ (`onclick=` など) と `javascript:` は CSP で止まるので使わない。
- **`cached(request, …)` を新しく書く変更** — 生のクエリを鍵にするとキャッシュを素通りされる。
  正規化した値だけで鍵を作る。

- **ニュース本文をそのまま HTML に差し込む変更** — `public/index.html` は依存ゼロの
  単一ファイルです。`innerHTML` への代入を増やす変更は XSS になります。
- **センチメントのクランプを外す変更** — LLM の出力を無制限にスコアへ反映させると、
  見出しを書ける相手がヒートスコアを任意に動かせます。
- **`wrangler.toml` へのキーの直書き** — Secret は必ず `wrangler secret put` 経由で。

## 運用側で設定するもの (リポジトリの外)

コードの中のレート制限は isolate ごとのベストエフォートで、分散した大量の要求は止められない。
確実に止めるには Cloudflare ダッシュボードの **Security → WAF → Rate limiting rules** で、
`/api/mcp`・`/api/social`・`/api/screener` を対象に IP 単位のルールを 1 本置く
(無料プランで使えるルール数と条件は、設定時点の Cloudflare の案内で確認すること)。
また、Rocket Loader や Web Analytics の自動挿入を有効にすると、CSP がそれらのスクリプトを止める。
使うなら `public/_headers` の CSP を合わせて直す。

## 適用外

- **予測の外れ**は脆弱性ではありません。本プロジェクトは研究・教育目的であり、
  出力は投資助言ではありません (README の免責を参照)。
- Yahoo Finance 非公式 API の仕様変更による停止は既知のリスクで、
  Stooq フォールバックで緩和しています。
- 無料枠の枯渇による一時的な劣化 (レキシコンへのフォールバック) は設計どおりの挙動です。
