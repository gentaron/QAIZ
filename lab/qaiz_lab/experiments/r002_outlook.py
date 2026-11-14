"""R002 — セクター見通し (画面に出ている順位そのもの) の実データ検証。

入力は `scripts/backtest-outlook.ts` の出力。あのスクリプトは本番と同じ TypeScript の
計算コードを、過去の各判断日までのデータだけで回している。だからここで採点するのは
「似た指標」ではなく、画面の順位と同じ計算から出た値である。

## 検証できる範囲 (正直に)

13 本の柱のうち、価格だけで決まる 8 本しか再現していない。
業績改定・バリュエーション・質/成長・ニュースは過去時点の値が無く、参加の幅は
構成銘柄を過去に当てはめると生存者バイアスになるので除いた。したがって
**「画面の合成スコア全体」は依然として未検証** で、分かるのは価格系 8 本の部分だけ。

## 採点の約束

    判断日 D      … D までのバーだけで順位を作る (スクリプト側)
    起点          … D の次のバーの終値 (見た終値では建てられない)
    h 営業日後    … 起点から h 本あとの終値
    超過リターン  … 同じ暦日区間の地域ベンチマークのリターンを引いたもの

順位は地域の中で標準化されているので、IC も **地域の中で** 取り、地域をまたいで平均する
(地域をまたいだ順位の意味は検証していない)。

## 多重検定

シグナル × 地平の数だけ検定している。1 つだけ取り出して有意と言わない。
`n_tests` を数え、ボンフェローニで補正した閾値と並べて判定する。
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from ..validation.ic import newey_west_t

HORIZONS = (5, 21, 63, 126)

#: 再現できた柱 (価格だけで決まる)
PRICE_PILLARS = ("trend", "relative", "accel", "reversal", "risk", "regime", "meanrev", "market")
#: 再現していない柱と、その理由
UNVERIFIED_PILLARS = {
    "revision": "過去時点のアナリスト予想が無料では手に入らない (今の値を使うと先読み)",
    "valuation": "過去時点の財務・予想が無い",
    "quality": "過去時点の財務が無い",
    "sentiment": "過去の見出しを持っていない",
    "breadth": "構成銘柄を過去に当てはめると生存者バイアスになる",
}

#: ETF の片道コストの仮定 (bps)。実測ではない
COST_BPS_ONE_WAY = 10.0


def _rank(v: np.ndarray) -> np.ndarray:
    return pd.Series(v).rank(method="average").to_numpy()


def spearman(a: np.ndarray, b: np.ndarray) -> float | None:
    """順位相関。scipy を使わない。5 点未満・ばらつきゼロは None。"""
    ok = np.isfinite(a) & np.isfinite(b)
    a, b = a[ok], b[ok]
    if len(a) < 5:
        return None
    ra, rb = _rank(a), _rank(b)
    sa, sb = ra.std(), rb.std()
    if sa < 1e-12 or sb < 1e-12:
        return None
    return float(((ra - ra.mean()) * (rb - rb.mean())).mean() / (sa * sb))


# --------------------------------------------------------------------- #
# 入力
# --------------------------------------------------------------------- #


@dataclass
class OutlookHistory:
    rows: pd.DataFrame
    prices: dict[str, pd.Series]
    weights: dict[str, float]
    meta: dict


def load_history(raw_dir: Path) -> OutlookHistory:
    hist = raw_dir / "outlook_history.ndjson"
    if not hist.exists():
        raise FileNotFoundError(
            f"{hist} が無い。先に `node scripts/backtest-outlook.ts` を実行すること "
            "(入力の価格は data/raw/yahoo/ に置く)。"
        )
    recs = []
    with hist.open(encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            p = r.pop("p")
            for k, v in p.items():
                r[f"p_{k}"] = v
            recs.append(r)
    rows = pd.DataFrame(recs)
    rows["d"] = pd.to_datetime(rows["d"])
    for c in [c for c in rows.columns if c.startswith("p_")]:
        rows[c] = pd.to_numeric(rows[c], errors="coerce")
    raw = json.loads((raw_dir / "outlook_prices.json").read_text(encoding="utf-8"))
    prices = {
        sym: pd.Series([v for _, v in pts], index=pd.to_datetime([d for d, _ in pts]), dtype=float)
        for sym, pts in raw.items()
    }
    meta = json.loads((raw_dir / "outlook_meta.json").read_text(encoding="utf-8"))
    return OutlookHistory(rows=rows, prices=prices, weights=meta["weights"], meta=meta)


# --------------------------------------------------------------------- #
# その後のリターン
# --------------------------------------------------------------------- #


def forward_returns(
    prices: pd.Series, bench: pd.Series | None, dates: pd.DatetimeIndex, horizon: int
) -> pd.DataFrame:
    """各判断日について、次のバーを起点にした horizon 本後までのリターンと超過リターン。

    満期がまだ来ていない判断日は NaN (直近ほど短い地平で埋めない)。
    ベンチマークは、起点・満期の暦日以前で最後に付いた値を使う (休場日のずれを吸収)。
    """
    idx = prices.index
    pos = idx.searchsorted(dates, side="right")  # D より後の最初のバー
    out = pd.DataFrame(index=dates, columns=["r", "x"], dtype=float)
    for d, p0 in zip(dates, pos, strict=True):
        p1 = p0 + horizon
        if p0 >= len(idx) or p1 >= len(idx):
            continue
        # 起点が判断日から 10 日以上離れていたら、その銘柄は当時取引されていなかった
        if (idx[p0] - d).days > 10:
            continue
        r = prices.iloc[p1] / prices.iloc[p0] - 1.0
        out.at[d, "r"] = r
        if bench is not None:
            b0 = bench.asof(idx[p0])
            b1 = bench.asof(idx[p1])
            if pd.notna(b0) and pd.notna(b1) and b0 > 0:
                out.at[d, "x"] = r - (b1 / b0 - 1.0)
    return out


def attach_forward(h: OutlookHistory, horizons: tuple[int, ...] = HORIZONS) -> pd.DataFrame:
    rows = h.rows.copy()
    for hz in horizons:
        rows[f"r{hz}"] = np.nan
        rows[f"x{hz}"] = np.nan
    for sym, grp in rows.groupby("sym"):
        px = h.prices.get(sym)
        if px is None:
            continue
        bench_sym = grp["bench"].iloc[0]
        bench = h.prices.get(bench_sym) if bench_sym != sym else None
        dates = pd.DatetimeIndex(grp["d"])
        for hz in horizons:
            fr = forward_returns(px, bench, dates, hz)
            rows.loc[grp.index, f"r{hz}"] = fr["r"].to_numpy()
            rows.loc[grp.index, f"x{hz}"] = fr["x"].to_numpy()
    return rows


# --------------------------------------------------------------------- #
# シグナル
# --------------------------------------------------------------------- #


def composite(rows: pd.DataFrame, weights: dict[str, float], pillars: tuple[str, ...]) -> pd.Series:
    """柱の Z をウェイトで加重平均する (取れた柱だけで正規化。本番と同じ規則)。"""
    num = pd.Series(0.0, index=rows.index)
    den = pd.Series(0.0, index=rows.index)
    for k in pillars:
        z = rows[f"p_{k}"]
        w = weights[k]
        ok = z.notna()
        num = num + (z.fillna(0.0) * w).where(ok, 0.0)
        den = den + ok.astype(float) * w
    return (num / den).where(den > 0)


def momentum_baselines(h: OutlookHistory, rows: pd.DataFrame) -> pd.DataFrame:
    """比較用の単純な基準: 12-1 モメンタムと 3 ヶ月リターン (判断日までの価格だけ)。"""
    out = pd.DataFrame(index=rows.index, columns=["mom_12_1", "mom_3m"], dtype=float)
    for sym, grp in rows.groupby("sym"):
        px = h.prices.get(sym)
        if px is None:
            continue
        idx = px.index
        pos = idx.searchsorted(pd.DatetimeIndex(grp["d"]), side="right") - 1  # D 以前の最後のバー
        for row_i, p in zip(grp.index, pos, strict=True):
            if p >= 252:
                out.at[row_i, "mom_12_1"] = px.iloc[p - 21] / px.iloc[p - 252] - 1.0
            if p >= 63:
                out.at[row_i, "mom_3m"] = px.iloc[p] / px.iloc[p - 63] - 1.0
    return out


def build_signals(h: OutlookHistory, rows: pd.DataFrame, seed: int = 20261114) -> dict[str, pd.Series]:
    sig: dict[str, pd.Series] = {
        # 本番の合成 Z から、検証できない「幅」を外した 8 本
        "price8": composite(rows, h.weights, PRICE_PILLARS),
        # 同じ 8 本を等ウェイトで (設計ウェイトに意味があるかの比較)
        "price8_equal": composite(rows, dict.fromkeys(PRICE_PILLARS, 1.0), PRICE_PILLARS),
    }
    for k in PRICE_PILLARS:
        sig[f"only_{k}"] = rows[f"p_{k}"]
        rest = tuple(p for p in PRICE_PILLARS if p != k)
        sig[f"drop_{k}"] = composite(rows, h.weights, rest)
    base = momentum_baselines(h, rows)
    sig["baseline_mom_12_1"] = base["mom_12_1"]
    sig["baseline_mom_3m"] = base["mom_3m"]
    rng = np.random.default_rng(seed)
    sig["baseline_random"] = pd.Series(rng.standard_normal(len(rows)), index=rows.index)
    return sig


# --------------------------------------------------------------------- #
# 評価
# --------------------------------------------------------------------- #


def ic_series(rows: pd.DataFrame, signal: pd.Series, target: str, *, min_names: int = 6) -> pd.Series:
    """判断日ごとの IC。地域の中で順位相関を取り、銘柄数で加重平均する。"""
    df = pd.DataFrame({"d": rows["d"], "region": rows["region"], "s": signal, "y": rows[target]}).dropna()
    out: dict[pd.Timestamp, float] = {}
    for d, day in df.groupby("d"):
        num = 0.0
        den = 0.0
        for _, g in day.groupby("region"):
            if len(g) < min_names:
                continue
            ic = spearman(g["s"].to_numpy(), g["y"].to_numpy())
            if ic is None:
                continue
            num += ic * len(g)
            den += len(g)
        if den > 0:
            out[d] = num / den
    return pd.Series(out, dtype=float).sort_index()


def summarize_ic(ic: pd.Series, *, horizon: int, step: int) -> dict:
    n = int(ic.notna().sum())
    if n < 20:
        return {"n_dates": n, "mean_ic": None, "icir": None, "t_nw": None, "hit": None}
    overlap = max(1, math.ceil(horizon / step))
    sd = float(ic.std(ddof=1))
    mean = float(ic.mean())
    return {
        "n_dates": n,
        "mean_ic": round(mean, 4),
        # 年率換算はしない。重なりのある系列の ICIR を √(回数/年) 倍すると過大になる
        "icir": round(mean / sd, 3) if sd > 1e-12 else None,
        "t_nw": (lambda t: None if t is None else round(t, 2))(newey_west_t(ic, overlap=overlap)),
        "hit": round(float((ic > 0).mean()), 3),
    }


def quintile_spread(
    rows: pd.DataFrame, signal: pd.Series, horizon: int, *, step: int, min_names: int = 6
) -> dict:
    """地域の中で上位 20% を買い、下位 20% を売ったときの超過リターンの差。

    重ならない判断日だけを使う (地平 ÷ 刻み ごとに 1 回)。回転率とコストもここで出す。
    """
    target = f"x{horizon}"
    df = pd.DataFrame(
        {"d": rows["d"], "region": rows["region"], "sym": rows["sym"], "s": signal, "y": rows[target]}
    ).dropna()
    every = max(1, round(horizon / step))
    dates = sorted(df["d"].unique())[::every]
    gross: list[float] = []
    top_r: list[float] = []
    bot_r: list[float] = []
    turnover: list[float] = []
    prev: dict[str, float] = {}
    used: list[pd.Timestamp] = []
    for d in dates:
        day = df[df["d"] == d]
        w: dict[str, float] = {}
        t_rets: list[float] = []
        b_rets: list[float] = []
        for _, g in day.groupby("region"):
            if len(g) < min_names:
                continue
            k = max(1, int(round(len(g) * 0.2)))
            g = g.sort_values("s")
            bot, top = g.head(k), g.tail(k)
            for sym in top["sym"]:
                w[sym] = w.get(sym, 0.0) + 1.0 / k
            for sym in bot["sym"]:
                w[sym] = w.get(sym, 0.0) - 1.0 / k
            t_rets.append(float(top["y"].mean()))
            b_rets.append(float(bot["y"].mean()))
        if not t_rets:
            continue
        nreg = len(t_rets)
        w = {s: v / nreg / 2.0 for s, v in w.items()}  # グロス 100% (ロング 50% / ショート 50%)
        top_r.append(float(np.mean(t_rets)))
        bot_r.append(float(np.mean(b_rets)))
        gross.append((top_r[-1] - bot_r[-1]) / 2.0)
        keys = set(w) | set(prev)
        turnover.append(sum(abs(w.get(s, 0.0) - prev.get(s, 0.0)) for s in keys) / 2.0)
        prev = w
        used.append(pd.Timestamp(d))
    n = len(gross)
    if n < 12:
        return {"n_periods": n, "note": "重ならない期間が 12 に満たない"}
    g = np.array(gross)
    cost = np.array(turnover) * 2.0 * COST_BPS_ONE_WAY / 1e4
    net = g - cost
    per_year = 252.0 / horizon
    nav = np.cumprod(1.0 + net)
    dd = float((nav / np.maximum.accumulate(nav) - 1.0).min())
    downside = net[net < 0]
    return {
        "n_periods": n,
        "first": str(used[0].date()),
        "last": str(used[-1].date()),
        "top_quintile_excess": round(float(np.mean(top_r)), 5),
        "bottom_quintile_excess": round(float(np.mean(bot_r)), 5),
        "long_short_gross_per_period": round(float(g.mean()), 5),
        "long_short_net_per_period": round(float(net.mean()), 5),
        "hit_rate": round(float((g > 0).mean()), 3),
        "turnover_one_way": round(float(np.mean(turnover[1:])) if n > 1 else float("nan"), 3),
        "sharpe_net": round(float(net.mean() / net.std(ddof=1) * math.sqrt(per_year)), 2) if net.std(ddof=1) > 1e-12 else None,
        "sortino_net": (
            round(float(net.mean() / math.sqrt(float((downside**2).mean())) * math.sqrt(per_year)), 2)
            if len(downside) > 0
            else None
        ),
        "max_drawdown_net": round(dd, 4),
        "annual_return_net": round(float(net.mean() * per_year), 4),
        "cost_assumption_bps_one_way": COST_BPS_ONE_WAY,
    }


def direction_hits(rows: pd.DataFrame, horizon: int) -> dict:
    """画面の「強い / 弱い」の向きが、その後の超過リターンの符号と合った割合。"""
    y = rows[f"x{horizon}"]
    up = rows["dir"].eq("up") & y.notna()
    down = rows["dir"].eq("down") & y.notna()
    return {
        "up_n": int(up.sum()),
        "up_hit": round(float((y[up] > 0).mean()), 3) if up.any() else None,
        "up_mean_excess": round(float(y[up].mean()), 5) if up.any() else None,
        "down_n": int(down.sum()),
        "down_hit": round(float((y[down] < 0).mean()), 3) if down.any() else None,
        "down_mean_excess": round(float(y[down].mean()), 5) if down.any() else None,
        "note": "判断日が重なるので、件数は独立な標本数ではない",
    }


def by_group(rows: pd.DataFrame, signal: pd.Series, target: str, key: str, *, horizon: int, step: int) -> dict:
    out = {}
    for name, g in rows.groupby(key):
        if pd.isna(name):
            continue
        out[str(name)] = summarize_ic(ic_series(g, signal.loc[g.index], target), horizon=horizon, step=step)
    return out


def judge_signal(summary: dict, n_tests: int) -> tuple[str, str]:
    """1 シグナル × 1 地平の IC を、試行数で補正して語彙に落とす。"""
    t = summary.get("t_nw")
    n = summary.get("n_dates") or 0
    if t is None or n < 100:
        return "insufficient evidence", f"判断日 {n} 回。評価に足りない"
    # 両側 5% をボンフェローニ補正した閾値 (正規近似)
    alpha = 0.05 / max(1, n_tests)
    crit = _normal_quantile(1.0 - alpha / 2.0)
    ic = summary["mean_ic"]
    if abs(t) >= crit and ic > 0:
        return "weak evidence", f"IC {ic:+.3f} / t(NW) {t:.2f} ≥ 補正後の閾値 {crit:.2f}"
    if abs(t) >= crit and ic < 0:
        return "no evidence", f"IC {ic:+.3f} は符号が逆 (t {t:.2f})。順位が高いほどその後が悪い"
    if abs(t) >= 1.96:
        return "inconclusive", f"IC {ic:+.3f} / t(NW) {t:.2f}。単独では 5% 水準だが、補正後の閾値 {crit:.2f} に届かない"
    return "no evidence", f"IC {ic:+.3f} / t(NW) {t:.2f}。ゼロと区別できない"


def _normal_quantile(p: float) -> float:
    """標準正規分布の分位点 (Acklam の近似。scipy を使わない)。"""
    a = [-3.969683028665376e01, 2.209460984245205e02, -2.759285104469687e02,
         1.383577518672690e02, -3.066479806614716e01, 2.506628277459239e00]
    b = [-5.447609879822406e01, 1.615858368580409e02, -1.556989798598866e02,
         6.680131188771972e01, -1.328068155288572e01]
    c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e00,
         -2.549732539343734e00, 4.374664141464968e00, 2.938163982698783e00]
    d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e00, 3.754408661907416e00]
    if p < 0.02425:
        q = math.sqrt(-2 * math.log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1
        )
    if p > 1 - 0.02425:
        return -_normal_quantile(1 - p)
    q = p - 0.5
    r = q * q
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
        ((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1
    )


def run(raw_dir: Path, *, horizons: tuple[int, ...] = HORIZONS) -> dict:
    h = load_history(raw_dir)
    step = int(h.meta["step"])
    rows = attach_forward(h, horizons)
    signals = build_signals(h, rows)
    n_tests = len(signals) * len(horizons)

    table: dict[str, dict] = {}
    for name, s in signals.items():
        table[name] = {}
        for hz in horizons:
            summ = summarize_ic(ic_series(rows, s, f"x{hz}"), horizon=hz, step=step)
            level, reason = judge_signal(summ, n_tests)
            table[name][f"h{hz}"] = {**summ, "evidence_level": level, "reason": reason}

    main = signals["price8"]
    spreads = {f"h{hz}": quintile_spread(rows, main, hz, step=step) for hz in horizons}
    spreads_mom = {f"h{hz}": quintile_spread(rows, signals["baseline_mom_12_1"], hz, step=step) for hz in horizons}
    rows["year"] = rows["d"].dt.year

    return {
        "experiment_id": "R002",
        "title": "セクター見通し (価格系 8 本) の実データ検証",
        "data": {
            "source": "Yahoo Finance chart API (配当・分割調整後の終値)",
            "first_decision": str(rows["d"].min().date()),
            "last_decision": str(rows["d"].max().date()),
            "decision_dates": int(rows["d"].nunique()),
            "step_sessions": step,
            "cells_per_date_median": int(rows.groupby("d").size().median()),
            "regions": sorted(rows["region"].unique().tolist()),
            "symbols": int(rows["sym"].nunique()),
        },
        "n_tests": n_tests,
        "verified_pillars": list(PRICE_PILLARS),
        "unverified_pillars": UNVERIFIED_PILLARS,
        "ic": table,
        "quintile_price8": spreads,
        "quintile_baseline_mom_12_1": spreads_mom,
        "direction_hits": {f"h{hz}": direction_hits(rows, hz) for hz in horizons},
        "by_trend_regime_h21": by_group(rows, main, "x21", "trend", horizon=21, step=step),
        "by_volatility_regime_h21": by_group(rows, main, "x21", "vol", horizon=21, step=step),
        "by_region_h21": by_group(rows, main, "x21", "region", horizon=21, step=step),
        "by_year_h21": by_group(rows, main, "x21", "year", horizon=21, step=step),
        "limits": [
            "検証したのは 13 本の柱のうち価格だけで決まる 8 本。画面の合成スコア全体は未検証のまま。",
            "対象は今あるセクター代表 ETF・指数。途中で廃止された ETF は入っていない (生存者バイアス)。",
            "ウェイトはこの検証より後 (2026 年) に人が決めた設計値。過去を知った上で決めた可能性を排除できない。",
            f"コストは片道 {COST_BPS_ONE_WAY:.0f}bp の仮定。実測ではない。空売りの貸株料・執行の制約は引いていない。",
            "順位は地域の中で標準化されているので、IC も地域の中で取った。地域をまたぐ順位の意味は検証していない。",
            "判断日は 5 営業日ごとで、21 日以上の地平は区間が重なる。t 値は Newey-West で補正した。",
        ],
    }
