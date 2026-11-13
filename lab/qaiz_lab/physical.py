"""現実世界の観測 (海運・日射・災害) が、市場より先に動いているかを確かめる器。

Worker の観測ボード (`/api/physical`) は、観測と市場の値動きを **並べるだけ** で、
両者の関係を主張しない。関係があるかどうかを調べるのがこのモジュールの仕事。

## 検証の順序 (どこで降りるかを先に決めておく)

    1. その時点で見えていた値だけで特徴量を作る (`as_of_series`)
    2. 特徴量と、その後のリターンの時系列相関を、ずらしながら測る (`lead_lag_table`)
    3. 同じ手順を、時間をずらして壊した特徴量でも測る (`placebo_p_value`)
    4. 結論を EVIDENCE_LEVELS の語彙で書く (`judge`)

## 先読みが入り込む場所は 2 つある

**公開の遅れ**: PortWatch の通航は 5 日遅れ、NASA POWER の日射は 9 日遅れで公開される
(2026-11-13 実測)。観測日 (effective_date) で揃えると、まだ公開されていない値で
過去の市場を「予測」してしまう。使ってよいのは first_seen_at (= available_at) だけ。

**後からの訂正**: AIS の集計は後から増える。最終値で検証すると、当時は見えていなかった
数字を使うことになる。`as_of_series` は、その時点で見えていた値 (訂正が届く前は最初の値)
を返す。

## これは 1 本の時系列の検証である

銘柄の横断 (クロスセクション) と違い、標本は「日数」しか無い。しかも観測もリターンも
強く自己相関する。件数が多く見えても独立な標本は少ないので、有意性は Newey-West で
補正し、さらにプラセボで確かめる。それでも **1 系列 × 1 資産の相関は、探せば必ず何か
見つかる**。試した組み合わせの数を必ず数えること (`n_tests`)。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .validation.ic import newey_west_t

#: Worker の /api/physical/series/{id} が返す列の並び
SERIES_COLUMNS = ("date", "first_value", "first_seen_at", "revised_value", "revised_seen_at")


class PhysicalDataError(ValueError):
    """観測系列の形が壊れている。"""


def load_series(points: list[list]) -> pd.DataFrame:
    """Worker の points (配列の配列) を検証して DataFrame にする。

    1 行は [date, first_value, first_seen_at] か、訂正つきの 5 要素。
    それ以外の長さ・時刻として読めない値は、黙って落とさず例外にする。
    """
    rows = []
    for p in points:
        if len(p) == 3:
            rows.append([p[0], p[1], p[2], None, None])
        elif len(p) == 5:
            rows.append(list(p))
        else:
            raise PhysicalDataError(f"点の要素数が 3 でも 5 でもない: {p!r}")
    df = pd.DataFrame(rows, columns=list(SERIES_COLUMNS))
    if df.empty:
        raise PhysicalDataError("観測が 1 点も無い")
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df["first_seen_at"] = pd.to_datetime(df["first_seen_at"], utc=True, errors="coerce").dt.tz_localize(None)
    df["revised_seen_at"] = pd.to_datetime(df["revised_seen_at"], utc=True, errors="coerce").dt.tz_localize(None)
    if df["date"].isna().any() or df["first_seen_at"].isna().any():
        raise PhysicalDataError("date または first_seen_at が時刻として読めない行がある")
    if df["date"].duplicated().any():
        raise PhysicalDataError("同じ日付が 2 行ある (1 日 1 観測の規律が破れている)")
    # 観測日より前に「見た」ことはありえない (1 日の余裕は時差のため)
    early = df["first_seen_at"] < df["date"] - pd.Timedelta(days=1)
    if early.any():
        raise PhysicalDataError(
            f"first_seen_at が観測日より前の行が {int(early.sum())} 件。見た時刻が捏造されている"
        )
    for c in ("first_value", "revised_value"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    return df.sort_values("date").reset_index(drop=True)


def as_of_series(df: pd.DataFrame, when: pd.Timestamp) -> pd.Series:
    """`when` の時点で見えていた系列 (index=観測日)。

    - first_seen_at が `when` より後の点は、まだ存在しない
    - 訂正は revised_seen_at が `when` 以前のときだけ反映する
    """
    seen = df[df["first_seen_at"] <= when]
    revised = seen["revised_seen_at"].notna() & (seen["revised_seen_at"] <= when)
    value = seen["first_value"].where(~revised, seen["revised_value"])
    return pd.Series(value.to_numpy(), index=pd.DatetimeIndex(seen["date"]), name="value")


def weekly_level(s: pd.Series, end: pd.Timestamp, *, min_days: int = 5) -> float | None:
    """`end` までの 7 日間の平均。有効日が足りなければ None (欠測を 0 にしない)。"""
    window = s[(s.index > end - pd.Timedelta(days=7)) & (s.index <= end)].dropna()
    return float(window.mean()) if len(window) >= min_days else None


def point_in_time_feature(
    df: pd.DataFrame,
    decision_times: pd.DatetimeIndex,
    *,
    kind: str = "yoy",
) -> pd.Series:
    """各判断時点で、その時点に見えていた観測だけから特徴量を作る。

    kind:
      "yoy"   … 直近 7 日平均 ÷ 364 日前の 7 日平均 − 1 (季節性を除いた変化)
      "mom"   … 直近 7 日平均 ÷ その直前 28 日平均 − 1
      "level" … 直近 7 日平均

    「直近」は、その時点で見えていた最後の観測日。公開が 5 日遅れなら 5 日前までの値になる。
    """
    if kind not in ("yoy", "mom", "level"):
        raise ValueError(f"未知の kind: {kind}")
    out: dict[pd.Timestamp, float] = {}
    for t in decision_times:
        s = as_of_series(df, t).dropna()
        if s.empty:
            continue
        end = s.index[-1]
        cur = weekly_level(s, end)
        if cur is None:
            continue
        if kind == "level":
            out[t] = cur
            continue
        if kind == "yoy":
            base = weekly_level(s, end - pd.Timedelta(days=364))
        else:
            prev = s[(s.index > end - pd.Timedelta(days=35)) & (s.index <= end - pd.Timedelta(days=7))]
            base = float(prev.mean()) if len(prev) >= 20 else None
        if base is None or abs(base) < 1e-12:
            continue
        out[t] = cur / base - 1.0
    return pd.Series(out, name=kind, dtype=float)


def _rank(v: np.ndarray) -> np.ndarray:
    """平均順位 (同順位は平均)。scipy を使わない。"""
    return pd.Series(v).rank(method="average").to_numpy()


def _spearman(a: np.ndarray, b: np.ndarray) -> float | None:
    if len(a) < 10:
        return None
    ra, rb = _rank(a), _rank(b)
    sa, sb = ra.std(), rb.std()
    if sa < 1e-12 or sb < 1e-12:
        return None
    return float(((ra - ra.mean()) * (rb - rb.mean())).mean() / (sa * sb))


def forward_return(prices: pd.Series, horizon: int) -> pd.Series:
    """t の翌営業日の終値から、その horizon 営業日後までのリターン (index=t)。

    t の終値を見てから t の終値では建てられないので、起点は 1 本ずらす。
    """
    p = prices.dropna()
    return (p.shift(-(1 + horizon)) / p.shift(-1) - 1.0).rename(f"fwd{horizon}")


def lead_lag_table(
    feature: pd.Series,
    prices: pd.Series,
    *,
    horizon: int = 21,
    shifts: tuple[int, ...] = (-42, -21, -10, 0, 10, 21, 42),
) -> pd.DataFrame:
    """特徴量と、その後のリターンの順位相関を、特徴量をずらしながら測る。

    shift = 0  … 判断時点の特徴量 → その後 horizon 日のリターン (本来の問い)
    shift > 0  … 特徴量を shift 営業日 **古い** ものに差し替える (もっと前から分かっていたか)
    shift < 0  … 特徴量を |shift| 営業日 **未来** のものに差し替える (わざとの先読み)

    shift < 0 で相関が強く、shift = 0 で消えるなら、市場のほうが先に動いている
    (観測は市場の後追い)。これは「使えない」という結論で、立派な結果。
    """
    fwd = forward_return(prices, horizon)
    f = feature.reindex(fwd.index.union(feature.index)).sort_index().ffill(limit=5).reindex(fwd.index)
    rows = []
    for k in shifts:
        pair = pd.concat([f.shift(k), fwd], axis=1).dropna()
        n = len(pair)
        ic = _spearman(pair.iloc[:, 0].to_numpy(), pair.iloc[:, 1].to_numpy()) if n >= 10 else None
        t = None
        if ic is not None:
            # 順位の積の系列に Newey-West を当てる (重なり = horizon)
            ra = _rank(pair.iloc[:, 0].to_numpy())
            rb = _rank(pair.iloc[:, 1].to_numpy())
            za = (ra - ra.mean()) / ra.std()
            zb = (rb - rb.mean()) / rb.std()
            t = newey_west_t(pd.Series(za * zb), overlap=horizon)
        rows.append({"shift": k, "n": n, "rank_corr": ic, "t_nw": t})
    return pd.DataFrame(rows)


def placebo_p_value(
    feature: pd.Series,
    prices: pd.Series,
    *,
    horizon: int = 21,
    n_shuffles: int = 200,
    seed: int = 20261113,
) -> dict:
    """特徴量を時間方向に大きく回して壊し、本物の相関がその分布の外にあるかを見る。

    並べ替え (シャッフル) ではなく巡回シフトを使う。シャッフルは自己相関を壊すので、
    自己相関の強い系列では「本物」がいつも有意に見えてしまう。
    """
    fwd = forward_return(prices, horizon)
    f = feature.reindex(fwd.index.union(feature.index)).sort_index().ffill(limit=5).reindex(fwd.index)
    pair = pd.concat([f, fwd], axis=1).dropna()
    n = len(pair)
    if n < 60:
        return {"n": n, "rank_corr": None, "p_value": None, "note": "標本が 60 日に満たない"}
    a, b = pair.iloc[:, 0].to_numpy(), pair.iloc[:, 1].to_numpy()
    real = _spearman(a, b)
    if real is None:
        return {"n": n, "rank_corr": None, "p_value": None, "note": "相関が定義できない"}
    rng = np.random.default_rng(seed)
    lo = max(horizon * 2, n // 10)
    if n - lo <= lo:
        return {"n": n, "rank_corr": real, "p_value": None, "note": "ずらせる幅が無い"}
    fake = []
    for _ in range(n_shuffles):
        k = int(rng.integers(lo, n - lo))
        v = _spearman(np.roll(a, k), b)
        if v is not None:
            fake.append(abs(v))
    p = (1 + sum(1 for v in fake if v >= abs(real))) / (1 + len(fake))
    return {"n": n, "rank_corr": real, "p_value": float(p), "note": f"巡回シフト {len(fake)} 回"}


@dataclass(frozen=True)
class LeadLagVerdict:
    evidence_level: str
    reason: str


def judge(table: pd.DataFrame, placebo: dict, *, n_tests: int) -> LeadLagVerdict:
    """結果を EVIDENCE_LEVELS の語彙に落とす。迷ったら弱いほうへ倒す。

    n_tests は、この結論に至るまでに試した (系列 × 資産 × 特徴量 × 地平) の組み合わせの数。
    プラセボの p 値は n_tests を掛けて補正する (ボンフェローニ)。
    """
    row0 = table[table["shift"] == 0]
    if row0.empty or row0["rank_corr"].isna().all():
        return LeadLagVerdict("insufficient evidence", "判断時点の相関を計算できるだけの標本が無い")
    n = int(row0["n"].iloc[0])
    ic = float(row0["rank_corr"].iloc[0])
    t = row0["t_nw"].iloc[0]
    p = placebo.get("p_value")
    if n < 250:
        return LeadLagVerdict("insufficient evidence", f"標本 {n} 日。1 年ぶんの判断時点に満たない")
    if p is None or t is None or pd.isna(t):
        return LeadLagVerdict("inconclusive", "有意性を評価できない")
    p_adj = min(1.0, float(p) * max(1, n_tests))
    future = table[table["shift"] < 0]["rank_corr"].abs().max()
    if pd.notna(future) and future > 2 * abs(ic) and future > 0.1:
        return LeadLagVerdict(
            "no evidence",
            f"未来の特徴量との相関 ({future:.2f}) が判断時点 ({ic:.2f}) の 2 倍超。観測は市場の後追い",
        )
    if p_adj < 0.05 and abs(float(t)) >= 3:
        return LeadLagVerdict(
            "weak evidence",
            f"順位相関 {ic:.2f} / t(NW) {float(t):.1f} / 補正後 p {p_adj:.3f}。"
            "1 系列の時系列相関なので、別期間での再現を確かめるまではここまで",
        )
    if p_adj < 0.2:
        return LeadLagVerdict("inconclusive", f"補正後 p {p_adj:.2f}。偶然と区別できない")
    return LeadLagVerdict("no evidence", f"順位相関 {ic:.2f} / 補正後 p {p_adj:.2f}")
