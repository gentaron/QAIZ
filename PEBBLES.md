# PEBBLES — 石ころ層

株価を速く・深く読む競争には加わらない。採石場の発破、氷河の軋み、ダムの放流、河口の濁りのような
**誰も並べない一次情報**を集め、系列どうしの関係を上から眺める。価格・見通し・ファクターには混ぜない。

強みになりうるのはデータの珍しさではなく (誰でも取れる)、次の 2 つ。

- **いつ知ったかが残る。** 速報は消え、発破の分類は後から直される。`available_at` と `rev` の履歴は、
  今日から貯めた人しか持てない
- **落とした関係も残る。** 何組調べて何本残ったか、書いた仮説が何本外れたかを消さない

## 仕組み

```
catalog.py     何を、どこから、どの形で   (応答の実物は test/fixtures/pebbles/)
collect.py     取得。外へ出る前に権利台帳を確かめる
store.py       追記専用 JSONL。先勝ち、値が変わったら rev を上げて別の行
relate.py      季節・曜日・28 日より遅い動きを除き、全ペア × 前後 14 日を多重検定
hypotheses.py  AI の仮説を検査し、登録日より後のデータで判定
map3d.py       3D 地図 (1 ファイルの HTML、外部通信なし)
```

3D の軸は次元圧縮ではなく、意味のある 3 つの性質。**人の気配** (1 週間の揺れのうち曜日で説明できる割合)、
**季節**、**記憶** (7 日前との相関)。自然は曜日を知らないので、人が動かしている系列だけが壁から離れる。

## 使い方

```bash
cd lab
python -m qaiz_lab.cli pebbles-status                     # 出所ごとの許諾 (通信しない)
python -m qaiz_lab.cli pebbles-collect                    # 許諾された出所を 1 巡
python -m qaiz_lab.cli pebbles-manifest --raw <dir>       # 手で落とす URL の一覧
python -m qaiz_lab.cli pebbles-import --raw <dir>         # 落としたファイルを取り込む
python -m qaiz_lab.cli pebbles-map                        # 検定して data/raw/pebbles/map.html を書く
python -m qaiz_lab.cli pebbles-brief                      # AI に渡す依頼文
```

`.github/workflows/pebble-archive.yml` が毎日 1 回、公開まで許諾された出所だけを `pebble-archive` ブランチに積む。
許諾が 1 つも無い間は通信せずに終わる。Worker の公開面 (`/api/*`・MCP) には出していない。

## AI をデータサイエンティストとして使う

`pebbles-brief` の依頼文を手元の任意の AI に渡し、返ってきた JSON を `research/pebbles/` に置いて
`pebbles-map --hypotheses <file>` で判定する。LLM の API は呼ばない (無料の原則)。AI は仮説を出すだけで、
合否は決められない。存在しない系列や範囲外の値は `check()` が止める。

確認期間 (2025-01-29〜) は **2026-12-29 に開けて見た**。以後に登録した仮説は、登録日の翌日からのデータだけで
判定する。約 200 日貯まるまでは「データ不足」と出る。これは仕様で、短縮しない。

## 許諾の状態

2026-12-29 に所有者の指示で 10 の出所を許諾済みにした。条件の原文は AI が読み、URL・確認日・該当箇所を
`configs/data_rights.json` の `evidence` に残した。法的助言ではない。許したのは自動取得・再配布・商用で、
MCP 配布は許していない。出典は集めたデータの隣の `ATTRIBUTION.md` に自動で書く。

| 台帳の id | 根拠 | 守ること |
|---|---|---|
| `noaa-ghcn-daily` | CC0-1.0 | 推奨・提携を示唆しない。加工したものを原本と称さない |
| `openfda` | CC0-1.0 | 同上 |
| `usgs-water` | USGS 作成物はパブリックドメイン | 出典の表記 |
| `usgs-earthquakes`・`usgs-volcano` | 同上 | 協力機関の記録を含むので、公開は件数だけ |
| `noaa-nws`・`noaa-ndbc`・`noaa-swpc` | NWS の免責ページ: パブリックドメイン、合法な目的なら無料 | 公式の情報に見せない |
| `noaa-coops`・`noaa-gml` | 各ページ: パブリックドメイン、自由に使ってよい | 出典の表記 |

**止めたまま:** `nasa-jpl-fireball` (火球)。[利用規約](https://ssd-api.jpl.nasa.gov/doc/) が連絡先入りの
User-Agent を求め、再配布の可否を書いていない。名乗る連絡先を所有者が決めてから開ける。

取り消すときは `licenseStatus` を `blocked` に戻す。Worker の観測層と共用の id もあるが、公開面は
別の審査 (`public-curation`) が要るので、この許諾だけでは開かない (`test/compliance.test.ts` が検査する)。

## 言えないこと

- 因果も予測も言わない。株価との関係は調べていない
- 遡って取った値の `available_at` は取った日。過去の時点のバックテストには使えない
- 28 日より遅い動きは除いているので、長期の連動はここに出ない
- 発破の件数は、地震計が拾えて分析者がそう分類したもの。産出量ではない
- 火球は掲載が何週間も遅れる。最後に載った日より後は「0 件」ではなく欠損にしている
- 日付の区切りが系列で違う (地震・海・火球は世界時、川と気温は現地)。1 日のずれは解釈しない
