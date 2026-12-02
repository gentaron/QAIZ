# リリース検証 — 方法と実際の結果

対象欠陥: ZERO-001 (本番コードの識別不能)、ZERO-002 (CI を迂回できるデプロイ経路)。台帳は `docs/ZERO_DEFECT_LEDGER.md`。

## 1. デプロイ経路の一覧 (2026-12-02 に確認)

| 経路 | 起動 | 検証ゲート (#105 以降) | 確認方法 |
|---|---|---|---|
| GitHub Actions `deploy.yml` | 既定ブランチへの push / 手動 | verify ジョブ (型検査・TS テスト・lab テスト・ruff・データ辞書・パリティ) の成功が前提。さらに `[build]` のゲート (同じコミットなら再検査を省く) | Actions のログ |
| Cloudflare Workers Builds (ダッシュボードの Git 連携) | 既定ブランチへの push (本番)、他のブランチ (Version のアップロード) | `[build]` のゲート (型検査・TS テスト・コミット特定・未変更) | check run `Workers Builds: qaiz` |
| 手元の `wrangler deploy` | 人が実行 | `[build]` のゲート | — |
| `wrangler dev` / `wrangler types` | 人が実行 | 本番に出ないので検証は省く。成果物に `gate: "skipped-dev"` と記録 | — |

**#105 より前は**、Workers Builds の経路に検証が無かった。0ce2941 (#99、Worker CI 失敗) も `Workers Builds: qaiz` は success で本番に出ていた。

ゲートの位置が全経路を覆うことの根拠は、wrangler 4.149.0 のソース (`node_modules/wrangler/wrangler-dist/cli.js`) にある。

- `getEntry()` は `deploy` / `versions upload` / `dev` / `types` から呼ばれ、`runCustomBuild()` を実行する
- `runCommand()` は `throwOnError: true` なので、ビルドコマンドが非ゼロで終われば wrangler は中断する
- ビルドコマンドには `WRANGLER_COMMAND` が渡される
- Workers Builds では `WORKERS_CI` が設定される (CI 判定表)

Cloudflare の公式ドキュメント (developers.cloudflare.com) には、この環境から到達できなかった (名前解決の失敗)。

## 2. ゲートの判定 (`scripts/build-gate.mjs`)

`WRANGLER_COMMAND` が `dev` / `types` 以外なら本番扱いで、次のどれかに当たれば中断する。

1. コミットを特定できない (`git rev-parse HEAD` も `WORKERS_CI_COMMIT_SHA` / `GITHUB_SHA` も無い)
2. 追跡中のファイルに未コミットの変更がある (生成物の `src/build-info.ts` は除く)。状態を確認できない場合も中断
3. `npm run typecheck` が失敗する
4. `npm test` が失敗する

例外として、`QAIZ_VERIFIED_SHA` がビルドするコミットと一致するときだけ 3・4 を省く (`gate: "verified-upstream"`)。
これを設定するのは deploy.yml だけで、verify ジョブが同じコミットを検査済みのとき。

結果は `src/build-info.ts` に書かれて成果物に入る。リポジトリにあるのは `gate: "none"` の既定値だけで、
既定値以外をコミットすると `test/build-gate.test.ts` が落ちる。

## 3. 隔離環境での実証 (本番には触れていない)

手順: `git worktree add` で作業ツリーを分け、`WORKERS_CI=1 npx wrangler deploy --dry-run --outdir <dir>` を実行する
(`--dry-run` はアップロードしない)。2026-12-02、コミット 8640c72 (内容は ff9e623 と同じ) で実施した。

| ケース | 方法 | wrangler の終了コード | 成果物 (`index.js`) | ゲートの出力 |
|---|---|---|---|---|
| 正常 | そのまま | 0 | **作られた**。`"commit": "8640c72…"`、`"workersCi": true` を含む | `verified commit=8640c72… (git) dirty=false command=deploy workersCi=true` |
| 失敗するテスト | テストを 1 件壊してコミット | 1 | **作られない** | `中断: npm test が失敗した (status 1)` |
| 型エラー | 型の合わない行を足してコミット | 1 | **作られない** | `中断: npm run typecheck が失敗した (status 1)` |
| 未コミットの変更 | `src/quality.ts` を編集してコミットしない | 1 | **作られない** | `中断: 追跡中のファイルに未コミットの変更がある` |

Workers Builds の実環境でゲートが動くことの間接的な実測もある。PR #105 の `Workers Builds: qaiz` は success で、Version ID を発行した。
`[build]` を含む wrangler.toml で Version が作られたということは、ゲートが走り、型検査とテストを通ったということ
(ゲートは失敗すれば wrangler を中断させる)。ビルドのログそのものは Cloudflare のダッシュボードにしか無く、この環境からは読めない。

## 4. 本番照合

`deploy.yml` の `Verify the live Worker runs the verified commit` ステップが、デプロイ直後に本番の `/api/health` を読む。
`build.commit` が `${{ github.sha }}` と一致し、かつ `build.verified === true` でなければ失敗する。

実際の結果:

| コミット | 本番照合 | 備考 |
|---|---|---|
| b17c11d (#101) | 成功 | 実行時変数で照合していた時期 |
| d845b4c (#102) | 成功 | 同上 |
| c060a98 (#103) | 成功 | 同上 |
| e203e08 (#104) | **失敗** (`commit null`) | Workers Builds が 4 秒後に変数なしで上書き。ZERO-001 の再現 |
| #105 以降 | §5 に追記する | 成果物への埋め込みに変更 |

Worker が応答するレスポンス (`/api/*`) には、さらに次のヘッダを付ける。
静的ページ (`/` など) は `[assets]` が Worker より先に配信するので付かない。
ページ自体のコードの版は、ページが読む `/api/health` の `build` で確かめる。

- `X-QAIZ-Commit`: そのレスポンスを作ったコード。エッジキャッシュから返っても書き換わらない
- `X-QAIZ-Served-By`: いま応答しているコード

両者が食い違えば、古いコードが作ったキャッシュが返っている。
キャッシュの鍵にはコミットを含めたので、デプロイ後に旧コードの応答が返り続けることは、もう起きないはず。

## 5. マージ後の記録

| 項目 | 結果 |
|---|---|
| PR | #105 (HEAD d7b96f5 を `sha` 指定でマージ) |
| マージコミット | 7b10ca8 |
| PR の CI | 全チェック成功 (Worker / Lab / パリティ / Secret scan / ワークフロー監査 / Workers Builds)。CodeQL は非公開リポジトリのため設計上 skip |
| deploy.yml | run 46901017467 成功 |
| 本番照合 | `Verify the live Worker runs the verified commit` 成功 (2026-12-02T14:19:42Z)。本番の `/api/health` は `build.commit = 7b10ca8…`、`verified = true` |
| 本番スモークテスト | calendar / unified federation とも成功 |
| Workers Builds (本番ブランチ) | success (14:19:46Z、照合の 4 秒後) |

**観測できていないこと**: Workers Builds が 14:19:46Z にデプロイを終えた後の本番の `build.commit`。
本番ドメインにこの環境から到達できないため。設計上は Workers Builds の成果物も同じゲートで
`git rev-parse HEAD` (= 7b10ca8) を埋め込むので一致するはずで、隔離環境 (`WORKERS_CI=1`) では実証した。
確かめるには、ダッシュボードの全部コピーの「コード:」行、または `/api/health` を開く。

### 独立検証 (別エージェントによる攻撃的レビュー) の経過

| 回 | 対象 | 確認済みの欠陥 | うち修正が持ち込んだもの |
|---|---|---|---|
| 1 | ff9e623, f90a612 | 10 (疑い 4) | routes の消失、dev の無限再ビルド、移行が走らない 等 |
| 2 | 7be98e1, dcb1348 | 4 (疑い 2) | 移行が直した PER を消す、出所の文字列の増殖 |
| 3 | 8060b8e | 3 (疑い 3) | 壊れたストアで 500、更新の永久停止 |
| 4 | 4d580cd | 1 (疑い 3) | /api/symbol の 404 |

4 回目の指摘 (ZERO-033 / ZERO-034 と .DS_Store) は 4d5474d で直したが、その修正自体は独立検証を経ていない (台帳では FIXED)。

## 6. 強制できていないこと

- GitHub のブランチ保護・必須チェック (ZERO-003): 非公開リポジトリ + GitHub Free では使えない (API が 403)。
  「CI が失敗してもマージできる」状態は残る。ただし、マージされても本番には出ない (§2 のゲート)
- Workers Builds の自動デプロイを止める (経路の一本化): Cloudflare ダッシュボードの操作が要る。
  #105 のゲートで「未検証のコードが出る」ことは防いだが、2 つの経路が同じコミットを並行してデプロイすること自体は残る
- `wrangler.toml` から `[build]` を消す変更は `test/build-gate.test.ts` で検出する。ただし、そのテストごと消す変更は防げない
  (GitHub の強制保護が無いので、マージ時に人が見るしかない)
