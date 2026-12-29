"""石ころどうしの関係。何百通りも見れば必ず「それらしい一致」が出るので、数えてから言う。

手順:
1. 季節 (年 2 次までの調和) と曜日の癖を発見期間だけで推定して除き、直前 28 日の平均からのずれにする。
   どちらも夏に増えるだけの 2 本を「関係がある」と言わないため
2. 発見期間で、全ペア × 前後 14 日のずれの順位相関を測る
3. 系列を円環状にずらして関係だけを壊した帰無分布と比べ、**全ペアをまとめて**誤検出率を 5% に抑える
4. 残ったものを、見ていない確認期間で、同じずれ・同じ符号だけで検定し直す

因果は言わない。available_at は取得した日なので、これは記述であって、予測力の検証ではない。
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

from .catalog import all_series, moon_age_fraction, source_of

DISCOVERY = ("2021-01-01", "2024-12-31")
CONFIRM_FROM = "2025-01-29"   # 28 日平均が発見期間をまたがないように空ける
WINDOW = 28
MAX_LAG = 14
MIN_OVERLAP = 200
ALPHA = 0.05


def add_moon(panel: pd.DataFrame) -> pd.DataFrame:
    return panel.assign(**{"sky.moon": [moon_age_fraction(d.date()) for d in panel.index]})


def _transform(panel: pd.DataFrame) -> pd.DataFrame:
    spec = all_series()
    out = {}
    for c in panel:
        x = panel[c].astype(float)
        if c in spec and spec[c].log:
            x = np.log1p(x.where(x >= 0))  # 逆流などの負値は対数を取れない。欠損にする
        out[c] = x
    return pd.DataFrame(out, index=panel.index)


def _season(idx: pd.DatetimeIndex) -> np.ndarray:
    t = 2 * np.pi * idx.dayofyear.to_numpy() / 365.25
    return np.column_stack([np.sin(t), np.cos(t), np.sin(2 * t), np.cos(2 * t)])


def _weekday(idx: pd.DatetimeIndex) -> np.ndarray:
    return (idx.dayofweek.to_numpy()[:, None] == np.arange(1, 7)).astype(float)


def _fit(X: np.ndarray, y: np.ndarray, ok: np.ndarray) -> np.ndarray:
    return np.linalg.lstsq(X[ok], y[ok], rcond=None)[0]


def usable(panel: pd.DataFrame) -> list[str]:
    """発見と確認の両方に、比べられるだけの日数がある系列。"""
    a, b = panel.loc[DISCOVERY[0]:DISCOVERY[1]].count(), panel.loc[CONFIRM_FROM:].count()
    return [c for c in panel if a[c] >= 2 * MIN_OVERLAP and b[c] >= MIN_OVERLAP]


def residuals(panel: pd.DataFrame) -> pd.DataFrame:
    x = _transform(panel)
    X = np.column_stack([np.ones(len(x)), _season(x.index), _weekday(x.index)])
    disc = (x.index >= DISCOVERY[0]) & (x.index <= DISCOVERY[1])
    out = {}
    for c in x:
        y = x[c].to_numpy()
        r = pd.Series(y - X @ _fit(X, y, disc & ~np.isnan(y)), index=x.index)
        out[c] = r - r.shift(1).rolling(WINDOW, min_periods=WINDOW // 2).mean()  # 当日を含まない
    return pd.DataFrame(out)


def _weekday_share(s: pd.Series, perms: int = 999, seed: int = 11) -> tuple[float, float]:
    """欠けのない週だけを 週 × 曜日 の表にし、週平均からのずれを曜日で説明できる割合と p 値。"""
    s = s[int((7 - s.index[0].dayofweek) % 7):]
    t = s.to_numpy()[: len(s) // 7 * 7].reshape(-1, 7)
    t = t[~np.isnan(t).any(axis=1)]
    t = t - t.mean(axis=1, keepdims=True)
    weeks, total = len(t), float((t ** 2).sum())
    if weeks < 30 or total == 0:
        return 0.0, 1.0

    def r2(u: np.ndarray) -> float:
        return float(weeks * (u.mean(axis=0) ** 2).sum() / total)

    rng = np.random.default_rng(seed)
    real, row = r2(t), np.arange(weeks)[:, None]
    null = [r2(t[row, (np.arange(7) + rng.integers(0, 7, (weeks, 1))) % 7]) for _ in range(perms)]
    df = 6 * weeks
    return max(0.0, 1 - (1 - real) * df / (df - 6)), (1 + sum(v >= real for v in null)) / (perms + 1)


def profile(panel: pd.DataFrame) -> pd.DataFrame:
    """3D の軸になる 3 つの性質 (発見期間だけで計算)。どれも 0〜1。

    human   1 週間の中の揺れのうち、曜日で説明できる割合 (自由度調整ずみ)。自然は曜日を知らない
            human_p は、週ごとに曜日をでたらめに回した帰無分布に対する p 値
    season  季節で説明できる割合
    memory  季節を除いたあとの、7 日前との相関
    """
    x = _transform(panel).loc[DISCOVERY[0]:DISCOVERY[1]]
    one = np.ones(len(x))
    S = np.column_stack([one, _season(x.index)])
    rows = {}
    for c in x:
        y = x[c].to_numpy()
        ok = ~np.isnan(y)
        r = y - S @ _fit(S, y, ok)
        s = pd.Series(r, index=x.index)
        human, human_p = _weekday_share(s)
        week = [float(np.nanmean(y[x.index.dayofweek == k])) for k in range(7)]
        rows[c] = {"human": human, "human_p": human_p,
                   "season": max(0.0, 1 - np.var(r[ok]) / np.var(y[ok])),
                   "memory": max(0.0, float(s.corr(s.shift(7)))), "n": int(ok.sum()),
                   "weekday": [float(np.expm1(v)) if all_series()[c].log else v for v in week] if c in all_series() else week}
    return pd.DataFrame(rows).T


def _rankz(v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """列ごとの順位を標準化する。欠損の重みは 0 (値を 0 とみなすのではなく、マスクで分母からも外す)。"""
    r = pd.DataFrame(v).rank().to_numpy()
    r = (r - np.nanmean(r, axis=0)) / np.nanstd(r, axis=0)
    m = ~np.isnan(r)
    return np.where(m, r, 0.0), m.astype(float)


def _lagged(X: np.ndarray, M: np.ndarray, max_lag: int) -> np.ndarray:
    """[lag, a, b] = 「a の lag 日後の b」との順位相関 (lag >= 0)。重なりが足りなければ NaN。"""
    n, X2, out = len(X), X * X, []
    for k in range(max_lag + 1):
        a, b = slice(0, n - k), slice(k, n)
        cnt = M[a].T @ M[b]
        den = np.sqrt((X2[a].T @ M[b]) * (M[a].T @ X2[b]))
        with np.errstate(invalid="ignore", divide="ignore"):
            out.append(np.where((cnt >= MIN_OVERLAP) & (den > 0), (X[a].T @ X[b]) / den, np.nan))
    return np.stack(out)


def _peak(r: np.ndarray) -> np.ndarray:
    """ペアごとの max|r| (前後どちらのずれも含む)。"""
    m = np.nanmax(np.where(np.isnan(r), -1.0, np.abs(r)), axis=0)
    return np.maximum(m, m.T)


def _shifted(X: np.ndarray, M: np.ndarray, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """各系列を別々の量だけ円環状にずらす。自分の中の持続性は残り、系列どうしの関係だけが壊れる。"""
    n, k = X.shape
    step = n // k
    if step < 2 * MAX_LAG + 2:
        raise ValueError("系列の数に対して期間が短い。ずらしても元の関係が残る")
    off = rng.permutation(k) * step + rng.integers(0, step - 2 * MAX_LAG, k)
    idx = (np.arange(n)[:, None] - off) % n
    return np.take_along_axis(X, idx, 0), np.take_along_axis(M, idx, 0)


@dataclass
class Edge:
    a: str          # 先に動く側 (lag = 0 なら順序に意味は無い)
    b: str
    lag: int
    rho: float      # 発見期間
    p_family: float  # 全ペアをまとめた誤検出率
    sibling: bool   # 同じ観測所・同じ一覧から来た。関係があって当たり前
    rho_confirm: float | None = None
    p_confirm: float | None = None
    confirmed: bool = False


def discover(res: pd.DataFrame, *, perms: int = 400, seed: int = 20261229) -> list[Edge]:
    cols = list(res)
    X, M = _rankz(res.to_numpy())
    r = _lagged(X, M, MAX_LAG)
    rng = np.random.default_rng(seed)
    iu = np.triu_indices(len(cols), 1)
    null = np.stack([_peak(_lagged(*_shifted(X, M, rng), MAX_LAG))[iu] for _ in range(perms)])
    # 持続性の強いペアほど偶然の相関が大きい。ペアごとの帰無分布で標準化してから最大値を取る
    # 実測も同じ母集団に入れて標準化する。帰無側だけで平均と散らばりを推定すると、推定に使われて
    # いない実測だけが外れて見え、並べ替えが少ないとき誤検出が 5% を大きく超える (実際に 20% になった)
    pool = np.vstack([_peak(r)[iu], null])
    pool = (pool - pool.mean(0)) / pool.std(0)
    z, top = pool[0], pool[1:].max(1)
    out = []
    for i, j, zi in zip(*iu, z, strict=True):
        p = (1 + int((top >= zi).sum())) / (perms + 1)
        if p > ALPHA:
            continue
        ij, ji = r[:, i, j], r[:, j, i]
        fwd = np.nanmax(np.abs(ij)) >= np.nanmax(np.abs(ji))
        v = ij if fwd else ji
        k = int(np.nanargmax(np.abs(v)))
        a, b = (cols[i], cols[j]) if fwd else (cols[j], cols[i])
        out.append(Edge(a, b, k, round(float(v[k]), 3), round(p, 4), source_of(a) == source_of(b)))
    return sorted(out, key=lambda e: -abs(e.rho))


def fixed_lag_test(res: pd.DataFrame, a: str, b: str, lag: int, sign: int) -> tuple[float | None, float | None]:
    """ずれと符号を固定した片側検定。(相関, p)。

    取りうる円環シフトを全部試した帰無分布の平均と散らばりで標準化し、正規分布の裾で p を出す。
    """
    n = len(res)
    if min(res[a].count(), res[b].count()) < MIN_OVERLAP:
        return None, None
    X, M = _rankz(res[[a, b]].to_numpy())

    def corr(x: np.ndarray, m: np.ndarray, y: np.ndarray, q: np.ndarray) -> float:
        x, m, y, q = x[:n - lag], m[:n - lag], y[lag:], q[lag:]
        den = math.sqrt(float((x * x) @ q) * float((y * y) @ m))
        return float(x @ y) / den if float(m @ q) >= MIN_OVERLAP and den > 0 else math.nan

    r = corr(X[:, 0], M[:, 0], X[:, 1], M[:, 1])
    if math.isnan(r):
        return None, None
    null = np.array([corr(X[:, 0], M[:, 0], np.roll(X[:, 1], s), np.roll(M[:, 1], s)) for s in range(30, n - 30)])
    null = null[~np.isnan(null)]
    if len(null) < 100:
        return round(r, 3), None
    z = sign * (r - null.mean()) / null.std()
    return round(r, 3), 0.5 * math.erfc(z / math.sqrt(2))


def confirm(res: pd.DataFrame, edges: list[Edge]) -> list[Edge]:
    for e in edges:
        e.rho_confirm, e.p_confirm = fixed_lag_test(res, e.a, e.b, e.lag, 1 if e.rho > 0 else -1)
        e.confirmed = e.p_confirm is not None and e.p_confirm * len(edges) < ALPHA
    return edges


def false_alarm_rate(res: pd.DataFrame, *, sims: int = 40, perms: int = 100, seed: int = 7) -> float:
    """関係を壊したデータで discover を回し、1 本でも「見つけた」割合。0.05 前後でなければ検定が壊れている。"""
    rng = np.random.default_rng(seed)
    v = res.to_numpy()
    hit = 0
    for i in range(sims):
        x, _ = _shifted(v, v, rng)
        hit += bool(discover(pd.DataFrame(x, columns=res.columns), perms=perms, seed=seed + i))
    return hit / sims


def analyse(panel: pd.DataFrame, *, perms: int = 400, sims: int = 40) -> dict:
    p = add_moon(panel)
    cols = usable(p)
    dropped = {c: int(p[c].count()) for c in p if c not in cols}
    p = p[cols]
    res = residuals(p)
    disc, conf = res.loc[DISCOVERY[0]:DISCOVERY[1]], res.loc[CONFIRM_FROM:]
    edges = confirm(conf, discover(disc, perms=perms))
    return {"schema": "qaiz.pebble-relations/1", "discovery": list(DISCOVERY),
            "confirm": [CONFIRM_FROM, str(p.index.max().date())], "series": cols, "too_short": dropped,
            "pairs": len(cols) * (len(cols) - 1) // 2, "max_lag": MAX_LAG,
            "false_alarm_rate": false_alarm_rate(disc, sims=sims) if sims else None,
            "profile": profile(p).to_dict("index"), "edges": [asdict(e) for e in edges]}
