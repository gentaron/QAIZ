"""相関レポートのテスト。"""

from __future__ import annotations

import numpy as np
import pandas as pd

from qaiz_lab.correlation_report import MIN_N, build_regimes, corr_with_ci, pair_report


def _closes(n: int = 900, seed: int = 4) -> pd.DataFrame:
    """B は A の前日の動きを 1 日遅れで写す (時差のある 2 市場の形)。"""
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range("2020-01-01", periods=n)
    ra = rng.standard_normal(n) * 0.01
    rb = 0.8 * np.roll(ra, 1) + rng.standard_normal(n) * 0.004
    rb[0] = 0.0
    spx = 100 * np.exp(np.cumsum(ra))
    return pd.DataFrame(
        {"A": spx, "B": 100 * np.exp(np.cumsum(rb)), "^GSPC": spx,
         "^VIX": 18 + rng.standard_normal(n), "^TNX": 4 + np.cumsum(rng.standard_normal(n)) * 0.01},
        index=idx,
    )


def test_same_day_correlation_understates_a_lagged_relationship() -> None:
    c = _closes()
    rep = pair_report(c, "A", "B", build_regimes(c))
    assert abs(rep["same_day"]["corr"]) < 0.15, "前提: 同じ暦日では無関係に見える"
    assert rep["a_leads_1d"]["corr"] > 0.8, "1 日遅れの連動を見つけられていない"
    assert abs(rep["b_leads_1d"]["corr"]) < 0.15, "向きを取り違えている"
    # 2 日ぶんをまとめると、時差があっても連動が見えてくる
    assert rep["two_day"]["corr"] > rep["same_day"]["corr"] + 0.2


def test_small_samples_are_flagged_and_tiny_ones_give_no_value() -> None:
    rng = np.random.default_rng(1)
    a = pd.Series(rng.standard_normal(40))
    thin = corr_with_ci(a, a * 0.5 + rng.standard_normal(40))
    assert thin["n"] == 40 and thin["reliable"] is False
    assert thin["hi"] - thin["lo"] > 0.3, "標本が少ないのに信頼区間が狭い"
    assert MIN_N == 60
    assert corr_with_ci(a.iloc[:10], a.iloc[:10])["corr"] is None


def test_regimes_use_only_information_available_before_the_day() -> None:
    """局面の区切りに当日の値を使わない (急落日の区切りだけは定義上、当日)。"""
    c = _closes()
    reg = build_regimes(c)
    changed = c.copy()
    last = changed.index[-1]
    changed.loc[last, "^VIX"] = 80.0
    changed.loc[last, "^TNX"] = 99.0
    reg2 = build_regimes(changed)
    for col in ("trend", "vol", "rates"):
        assert reg.loc[last, col] == reg2.loc[last, col], f"{col} が当日の値で決まっている"
    assert reg["trend"].iloc[:150].isna().all(), "200 日線が出る前に区切っている"
