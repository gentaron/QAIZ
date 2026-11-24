"""R003 — World Field の日次観測は、直後の米国セッションのリターンと関係するか。

## 事前登録 (結果を見る前に固定する。変えるなら新しい実験 ID にする)

    観測      … Worker が 1 UTC 日 1 回残した 5 本の比率 (data/point_in_time/worldfield/)
    ラベル    … 観測の直後に始まる米国セッションの ^GSPC 終値→終値の対数リターン
                (観測が寄り付き 13:00 UTC 以降なら捨てる)
    検定      … 特徴量ごとの単変量 rank IC と Newey-West t (ラグ 5)。5 本でボンフェローニ
    判定条件  … ラベル付き 250 行以上。満たすまでは "insufficient evidence"
    やらない  … 合成スコア、相互作用、ロジスティック回帰、ハイパーパラメータの探索

## この実験が今すぐ出せる結論 (実データ)

観測アーカイブはデプロイ後に始まるので、主仮説はまだ判定できない。ただし次の 2 つは
S&P 500 の実際の日次リターン (2000〜) で今すぐ測れる。

1. **PR #87 の判定ルールの偽陽性率**: リターンと無関係な特徴量でも、どのくらいの割合で
   "candidate" が出るか。採用しなかった理由を数字で残す
2. **必要観測日数**: ある大きさの IC を見分けるのに何年の日次観測が要るか
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from .. import worldfield as wf

TITLE = "World Field 日次観測 × 直後の米国セッション (事前登録・検出力・PR #87 ルールの偽陽性率)"
INDEX_SYMBOL = "^GSPC"
#: PR #87 のルールを回す履歴の長さ (取引日) と試行回数。90 行 = 最初に判定が出る長さ
PR87_GRID = ((90, 400), (120, 400), (180, 300), (365, 150))
#: 事前登録ルールの偽陽性率を測る長さと試行回数
PREREG_GRID = ((250, 2000), (500, 2000), (1000, 1000))
IC_GRID = (0.02, 0.03, 0.05, 0.10)
SEED = 20261124


def run(raw_dir: Path, archive_dir: Path, *, quick: bool = False) -> dict:
    f = raw_dir / "yahoo" / "%5EGSPC.json"
    if not f.exists():
        raise FileNotFoundError(
            f"{f} が無い。Yahoo chart API の ^GSPC 日足 (2000 年〜) を保存すること。"
            "例: curl -A 'Mozilla/5.0' 'https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC"
            "?period1=946684800&period2=<now>&interval=1d' -o data/raw/yahoo/%5EGSPC.json"
        )
    closes = wf.us_sessions_from_yahoo(f)
    returns = np.diff(np.log(closes.to_numpy()))

    states = wf.load_states(archive_dir)
    rows = wf.align(states, closes)
    main = wf.evaluate(rows)

    scale = 10 if quick else 1
    pr87 = [wf.calibrate(returns, n, max(20, s // scale), SEED + n, run_pr87=True).__dict__ for n, s in PR87_GRID]
    prereg = [wf.calibrate(returns, n, max(100, s // scale), SEED + 7 * n, run_pr87=False).__dict__
              for n, s in PREREG_GRID]
    for d in prereg:
        d.pop("pr87_candidate_rate")
    power = [{"ic": ic, "trading_days": wf.required_days(ic),
              "years": round(wf.required_days(ic) / 252, 1)} for ic in IC_GRID]

    return {
        "experiment_id": "R003",
        "title": TITLE,
        "data": {
            "index": INDEX_SYMBOL, "source": "Yahoo Finance chart API (調整後終値)",
            "first_session": str(closes.index[0].date()), "last_session": str(closes.index[-1].date()),
            "sessions": int(len(closes)),
            "archive_dir": str(archive_dir), "archive_observations": int(len(states)),
        },
        "preregistration": {
            "label": "観測直後の米国セッションの終値→終値の対数リターン (寄り付き 13:00 UTC 以降の観測は捨てる)",
            "test": f"特徴量ごとの単変量 rank IC・Newey-West t (ラグ {wf.NW_LAGS})・"
                    f"ボンフェローニ {len(wf.KEYS)} 本 (|t| > {wf.Z_BONF:.2f})",
            "min_rows": wf.MIN_ROWS,
            "not_done": ["合成スコア", "相互作用", "ロジスティック回帰", "ハイパーパラメータ探索"],
        },
        "main": main,
        "null_calibration": {
            "note": "特徴量はリターンと独立 (持続性のある AR(1) を [0,1] に写したもの)。"
                    "出た 'candidate' / 有意 はすべて偽陽性。リターンは ^GSPC の実際の日次の連続区間",
            "pr87_rule": pr87,
            "preregistered_rule": prereg,
        },
        "power": {"z_alpha": round(wf.Z_BONF, 3), "power": 0.8, "table": power,
                  "note": "自己相関で有効 N が減るので下限。日次 1 本の時系列では N が 1 日 1 しか増えない"},
        "n_tests": len(wf.KEYS),
        "limits": [
            "観測は Worker のデプロイ後からしか無い。過去に遡って作らない",
            "米国の休場日は Yahoo の日足から取る。臨時休場で 1 セッション飛ぶとラベルが 2 日分になる",
            "breadth200 / upShare は銘柄ごとに引けの時刻が違う日次バーの集計。アジアの引けは観測より前、"
            "米国の引けは前日",
            "UNDERCURRENT の抽出は世論の標本ではない (偏った公開注目の標本)",
        ],
    }
