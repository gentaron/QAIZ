"""市場間の相関を、時差・局面・下落時に分けて記述する。

Worker の相関行列は「全銘柄に共通する直近 126 営業日・同じ暦日」の 1 枚だけで、
次の 3 つが見えない。ここでは長い履歴でそれを測る (予測ではなく記述)。

  1. **時差**: 日本は米国より先に引ける。同じ暦日で相関を取ると、米国の動きが日本に
     届く前の日どうしを比べることになり、相関が低く出る。米国の前日と比べた相関、
     2 日ぶんをまとめたリターンどうしの相関を並べる
  2. **局面**: 相関は一定ではない。平時に分散が効いていても、急落時に効くとは限らない
  3. **下落時**: 片方が大きく下げた日だけを取り出した相関と、同時に下げる頻度

標本が少ない区切りには必ず n と信頼区間を添える。n < 60 の値は「参考」とし、
結論に使わない。
"""

from __future__ import annotations

import json
import math
import urllib.parse
from pathlib import Path

import numpy as np
import pandas as pd

#: [A, B, 名前, 同じ市場で同時に取引されるか]
PAIRS: list[tuple[str, str, str, bool]] = [
    ("SMH", "XLK", "半導体 と 情報技術 (米国)", True),
    ("^GSPC", "EEM", "米国株 と 新興国株", True),
    ("TLT", "^TNX", "米長期債 と 米10年金利", True),
    ("XLE", "CL=F", "エネルギー株 と 原油", True),
    ("BTC-USD", "^GSPC", "ビットコイン と 米国株", True),
    ("^GSPC", "^N225", "米国株 と 日本株", False),
    ("^GSPC", "^STOXX50E", "米国株 と 欧州株", False),
    ("^N225", "^STOXX50E", "日本株 と 欧州株", False),
    ("^GSPC", "TLT", "米国株 と 米長期債", True),
    ("^GSPC", "GLD", "米国株 と 金", True),
]

MIN_N = 60


def load_closes(raw_dir: Path, symbols: list[str]) -> pd.DataFrame:
    """Yahoo の保存済み応答から、調整後終値を暦日で並べる。"""
    cols = {}
    for sym in symbols:
        f = raw_dir / f"{urllib.parse.quote(sym, safe='')}.json"
        if not f.exists():
            raise FileNotFoundError(f"{f} が無い")
        r = json.loads(f.read_text(encoding="utf-8"))["chart"]["result"][0]
        ts = pd.to_datetime(r["timestamp"], unit="s").normalize()
        close = r["indicators"]["quote"][0]["close"]
        adj = (r["indicators"].get("adjclose") or [{}])[0].get("adjclose") or close
        s = pd.Series(adj, index=ts, dtype=float).dropna()
        cols[sym] = s[~s.index.duplicated(keep="last")]
    return pd.DataFrame(cols).sort_index()


def corr_with_ci(a: pd.Series, b: pd.Series) -> dict:
    """相関と 95% 信頼区間 (フィッシャー変換)。標本が足りなければ値を出さない。"""
    df = pd.concat([a, b], axis=1).dropna()
    n = len(df)
    if n < 20:
        return {"n": n, "corr": None, "lo": None, "hi": None, "reliable": False}
    r = float(np.corrcoef(df.iloc[:, 0], df.iloc[:, 1])[0, 1])
    if not np.isfinite(r):
        return {"n": n, "corr": None, "lo": None, "hi": None, "reliable": False}
    z = math.atanh(max(-0.999999, min(0.999999, r)))
    se = 1.0 / math.sqrt(n - 3)
    return {
        "n": n,
        "corr": round(r, 3),
        "lo": round(math.tanh(z - 1.96 * se), 3),
        "hi": round(math.tanh(z + 1.96 * se), 3),
        "reliable": n >= MIN_N,
    }


def pair_report(closes: pd.DataFrame, a: str, b: str, regimes: pd.DataFrame) -> dict:
    # 両方に値がある日だけを残してからリターンを取る (営業日のずれで系列を平行移動させない)
    px = closes[[a, b]].dropna()
    r = np.log(px / px.shift(1)).dropna()
    ra, rb = r[a], r[b]

    out: dict = {
        "same_day": corr_with_ci(ra, rb),
        # A の前日 → B の当日 (A が先に動いている)
        "a_leads_1d": corr_with_ci(ra.shift(1), rb),
        # B の前日 → A の当日
        "b_leads_1d": corr_with_ci(ra, rb.shift(1)),
        # 2 日ぶんをまとめたリターン (引け時刻のずれをならす)
        "two_day": corr_with_ci(ra.rolling(2).sum().iloc[::2], rb.rolling(2).sum().iloc[::2]),
        "weekly": corr_with_ci(ra.rolling(5).sum().iloc[::5], rb.rolling(5).sum().iloc[::5]),
    }

    reg = regimes.reindex(r.index)
    by: dict[str, dict] = {}
    for col in reg.columns:
        for name, idx in reg.groupby(col).groups.items():
            if pd.isna(name):
                continue
            by[f"{col}:{name}"] = corr_with_ci(ra.loc[idx], rb.loc[idx])
    out["by_regime"] = by

    # 下落時: A が下位 10% の日だけ
    q = ra.quantile(0.1)
    down = ra <= q
    out["downside"] = corr_with_ci(ra[down], rb[down])
    qb = rb.quantile(0.1)
    # A が下位 10% のとき、B も下位 10% である割合。独立なら 10%
    out["tail_dependence"] = {
        "n": int(down.sum()),
        "p_b_down_given_a_down": round(float((rb[down] <= qb).mean()), 3) if down.sum() >= 20 else None,
        "if_independent": 0.1,
    }

    # 相関の移り変わり: 直近 126 日が、過去の 126 日窓の分布のどこにあるか
    roll = ra.rolling(126).corr(rb).dropna()
    if len(roll) >= 400:
        cur = float(roll.iloc[-1])
        out["rolling_126"] = {
            "current": round(cur, 3),
            "median": round(float(roll.median()), 3),
            "p10": round(float(roll.quantile(0.1)), 3),
            "p90": round(float(roll.quantile(0.9)), 3),
            "percentile_of_current": round(float((roll < cur).mean()), 3),
        }
        # β: A を B で説明したときの傾き (直近 252 日と、その推移の幅)
        beta = (ra.rolling(252).cov(rb) / rb.rolling(252).var()).dropna()
        if len(beta) > 0:
            out["rolling_beta_252"] = {
                "current": round(float(beta.iloc[-1]), 3),
                "min": round(float(beta.min()), 3),
                "max": round(float(beta.max()), 3),
            }
    out["period"] = {"first": str(r.index.min().date()), "last": str(r.index.max().date())}
    return out


def build_regimes(closes: pd.DataFrame) -> pd.DataFrame:
    """局面の区切り。**その日までの値だけ** で決める (後から見た区切りにしない)。"""
    spx = closes["^GSPC"].dropna()
    vix = closes["^VIX"].reindex(spx.index).ffill()
    tnx = closes["^TNX"].reindex(spx.index).ffill()
    sma200 = spx.rolling(200).mean()
    reg = pd.DataFrame(index=spx.index)

    def label(cond: pd.Series, yes: str, no: str | None, known: pd.Series) -> pd.Series:
        out = pd.Series(np.where(cond, yes, no), index=spx.index, dtype=object)
        return out.where(known & out.notna(), None)

    # 前日までに分かっていた状態で、当日を分類する
    reg["trend"] = label(spx.shift(1) > sma200.shift(1), "上昇 (200日線の上)", "下降 (200日線の下)", sma200.shift(1).notna())
    v = vix.shift(1)
    reg["vol"] = pd.cut(
        v, [-np.inf, 15, 20, 30, np.inf], labels=["低 (VIX<15)", "平常 (15-20)", "警戒 (20-30)", "ストレス (30+)"]
    ).astype(object)
    d = tnx.shift(1) - tnx.shift(64)
    reg["rates"] = label(d > 0, "金利上昇 (3ヶ月)", "金利低下 (3ヶ月)", d.notna())
    # 急落日だけは当日の値動きそのもので区切る (「急落した日に何が起きたか」の記述)
    ret = spx.pct_change()
    reg["crash"] = label(ret <= -0.02, "米国株が 2% 以上下げた日", None, ret.notna())
    return reg


def run(raw_dir: Path) -> dict:
    symbols = sorted({s for a, b, _, _ in PAIRS for s in (a, b)} | {"^GSPC", "^VIX", "^TNX"})
    closes = load_closes(raw_dir, symbols)
    regimes = build_regimes(closes)
    pairs = []
    for a, b, name, same_market in PAIRS:
        rep = pair_report(closes, a, b, regimes)
        pairs.append({"a": a, "b": b, "name": name, "same_trading_hours": same_market, **rep})
    return {
        "schema": "qaiz.correlation-report/1",
        "source": "Yahoo Finance chart API (配当・分割調整後の終値、日次の対数リターン)",
        "pairs": pairs,
        "min_reliable_n": MIN_N,
        "notes": [
            "記述であって予測ではない。過去の相関が将来も続く保証は無い。",
            "局面 (トレンド・ボラ・金利) は前日までの値で決めている。急落日だけは当日の値動きで区切った。",
            f"n < {MIN_N} の値は信頼区間が広く、結論に使わない (reliable=false)。",
            "取引時間帯が違う市場どうしは、同じ暦日の相関が構造的に低く出る。「前日の米国 → 当日」と 2 日・週次の相関を併せて見ること。",
            "下落時の相関は、片方が下位 10% の日だけで取るので標本が少ない。",
        ],
    }
