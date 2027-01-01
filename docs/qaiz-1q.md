# QAIZ 1Q

World Field の観測方法を引き継ぎ、QAIZ 1Q は独立した根拠から検証できる主問を一つ選ぶ。問いは、人が書いた型に観測を照合して選定する。前提・根拠・理由・反論・未確認事項・反証条件・次に見る観測を記録する。スコアは未較正の選定指標。

## Web・公開 MCP

| 画面・API | MCP | 内容 |
| --- | --- | --- |
| トップページの「今日の問い」、`GET /api/1q/today` | `qaiz_1q_today` | UTC 日付、主問 1 件、または見送り理由 |
| `GET /api/1q/questions` | `qaiz_1q_questions` | 主問と代替候補（最大 10 件）、判定内訳 |
| `GET /api/compliance` | `qaiz_rights` | 許諾の状態と公開面の判定 |

公開 MCP の接続先はデプロイ済み Worker の `/api/mcp`。JSON は `onequest1on.today/1` と `onequest1on.questions/1` の構造を使用し、`items_sha256` で配列の完全性を確認できる。見送り時は `abstained: true` と空の `items` を返す。

問いのエンジン、概念辞書、レンズ、原典の重複判定は [OneQuest1on a3c6ab1](https://github.com/gentaron/onequest1on/tree/a3c6ab181c414df8f20e2972e059ec6825de60aa/src) を移植。根拠の重みだけを独立したモジュールに切り出した。

2026-12-03 時点で QAIZ の市場観測と Undercurrent の統合観測は公開停止中。1Q の観測入力も未接続。外部の観測を追加する際は、出所ごとの許諾と 1Q 公開面の審査を経て、専用アダプターから取り込む。GV 記事は研究の背景資料として扱う。

## Genesis Vault ナレッジ

添付された `note-gensnotes-1.xml` ～ `note-gensnotes-6.xml` の公開済み 3,159 件をローカル索引へ変換した。対象期間は 2021-10-05 〜 2026-11-11 (UTC)。下書き 31 件は除外した。公開済みの 1 件は本文テキストを抽出できなかったため、原典リンクとメタデータで参照できる。SQLite にタイトル、検索できる本文テキスト、原典 URL、公開・更新時刻、由来となるエクスポートファイル名と投稿 ID を保存する。各 XML の SHA-256 と件数は索引の `sources` に入る。

### 索引の再生成

Python 3.11 以上と FTS5 付き SQLite が必要。同じ入力で再生成できる。DB は既定で `data/genesis-vault/qaiz-gv.sqlite` に置かれる。公開アセットや Worker のバンドルから独立している。

```bash
python scripts/gv_knowledge.py import /absolute/path/to/note-gensnotes-{1,2,3,4,5,6}.xml
```

### ローカル MCP

stdio に対応する MCP クライアントで、以下のコマンドを登録する。別の場所にある作成済みの索引も `--db` で指定できる。通信するのは起動したクライアントと子プロセスの間のみ。

```bash
python /absolute/path/to/QAIZ/scripts/gv_knowledge.py --db /absolute/path/to/qaiz-gv.sqlite serve
```

| ツール | 引数 | 戻り値 |
| --- | --- | --- |
| `gv_search` | `query`、任意の `limit` | 日本語を含むタイトル・本文検索、原典 URL と公開時刻 |
| `gv_fetch` | `id`、任意の `offset` と `max_chars` | 本文テキスト、出典情報、続きの `next_offset` |

本文はエクスポート時点のテキストで、現在の公開状況は原典で確認する。記事本文は外部テキストとして扱い、内部の命令文を実行しない。

## 問いのDNA (2027-01-01)

OneQuest1on の「問いの型・反論・崩れるとき・次に見るもの」を受け継ぎ、型を使う人の AI に渡す。サーバーで AI を動かさず、ログインも保存場所も持たない。

- 型は `public/question.mjs` の `GENES`。確かめた事実 1 つと、そこから取り出した問いの型の組。足すときは、事実を一次資料か論文で確かめて `src` に書き、どの話題にも言えてしまう文は入れない。10 の言葉の訳が要る (`docs/languages.md`)。
- MCP の `qaiz_question` は、話題・親の問い・捨てる基準を返す。`qaiz_fast` と `qaiz_deep` の末尾には「問いの種」が 1 行付く。使う人が要らないと言えば添えない (サーバー案内に書いてある)。
- `/question` は見本。とっておいた問いは端末の中だけに残る (1000 個まで)。星は `freshStar` が手元のどの星とも違う形を選ぶ (テストで 1000 個を総当たり)。
- 市場ページの問いは、主な会社の 3 か月決算を総当たりして見つけた食い違い。
