"""R002 (見通しの実データ検証) の採点コードのテスト。

本物のデータは使わない。採点の約束 — 起点は判断日の次のバー、満期前は採点しない、
地域の中で順位を取る — が守られているか、壊したら落ちるかを確かめる。
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from qaiz_lab.experiments import r002_outlook as r
from qaiz_lab.experiments.log import EVIDENCE_LEVELS


def test_forward_return_starts_at_the_bar_after_the_decision() -> None:
    idx = pd.bdate_range("2024-01-01", periods=8)
    px = pd.Series([100, 100, 200, 200, 200, 200, 400, 400], index=idx, dtype=float)
    fr = r.forward_returns(px, None, pd.DatetimeIndex([idx[1]]), horizon=4)
    # 判断日 (100) の次のバー (200) が起点。4 本後は 400 → +100%
    assert fr["r"].iloc[0] == pytest.approx(1.0)
    # 判断日の終値を起点にすると +300% になり、判断の後には取れない値動きが入る
    assert fr["r"].iloc[0] != pytest.approx(3.0)
    assert pd.isna(fr["x"].iloc[0]), "ベンチマークが無いのに超過リターンが入っている"


def test_forward_return_is_nan_until_the_horizon_has_passed() -> None:
    idx = pd.bdate_range("2024-01-01", periods=10)
    px = pd.Series(np.arange(10, dtype=float) + 100, index=idx)
    fr = r.forward_returns(px, None, pd.DatetimeIndex([idx[2], idx[7], idx[9]]), horizon=5)
    assert pd.notna(fr["r"].iloc[0])
    assert pd.isna(fr["r"].iloc[1]), "満期が来ていないのに短い地平で埋めている"
    assert pd.isna(fr["r"].iloc[2])


def test_excess_return_subtracts_the_benchmark_over_the_same_dates() -> None:
    idx = pd.bdate_range("2024-01-01", periods=6)
    px = pd.Series([100, 100, 110, 110, 110, 110], index=idx, dtype=float)
    bench = pd.Series([50, 50, 55, 55, 55, 55], index=idx, dtype=float)
    fr = r.forward_returns(px, bench, pd.DatetimeIndex([idx[0]]), horizon=1)
    assert fr["r"].iloc[0] == pytest.approx(0.1)
    assert fr["x"].iloc[0] == pytest.approx(0.0)


def test_composite_renormalizes_over_available_pillars_only() -> None:
    rows = pd.DataFrame({"p_trend": [1.0, 1.0], "p_relative": [3.0, np.nan]})
    c = r.composite(rows, {"trend": 1.0, "relative": 1.0}, ("trend", "relative"))
    assert c.iloc[0] == pytest.approx(2.0)
    # 欠けた柱を 0 として平均に入れると 0.5 になる。取れた柱だけで割る
    assert c.iloc[1] == pytest.approx(1.0)


def _world(effect: float, n_dates: int = 260, n_names: int = 12, seed: int = 5):
    """地域 2 つ・銘柄 n_names ずつ。signal が次の 5 日の超過リターンを effect だけ押す。"""
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range("2020-01-01", periods=n_dates * 5)[::5]
    recs = []
    for d in dates:
        for region in ("AA", "BB"):
            s = rng.standard_normal(n_names)
            y = effect * s + rng.standard_normal(n_names)
            recs.extend(
                {"d": d, "region": region, "sym": f"{region}{k}", "s": s[k], "x5": y[k] * 0.01}
                for k in range(n_names)
            )
    return pd.DataFrame(recs)


def test_ic_detects_an_embedded_effect_and_stays_quiet_on_noise() -> None:
    real = _world(0.5)
    ic = r.ic_series(real, real["s"], "x5")
    summ = r.summarize_ic(ic, horizon=5, step=5)
    assert summ["mean_ic"] > 0.3 and summ["t_nw"] > 10
    assert r.judge_signal(summ, n_tests=84)[0] == "weak evidence"

    noise = _world(0.0)
    s0 = r.summarize_ic(r.ic_series(noise, noise["s"], "x5"), horizon=5, step=5)
    assert abs(s0["mean_ic"]) < 0.05
    assert r.judge_signal(s0, n_tests=84)[0] in ("no evidence", "inconclusive")


def test_ic_is_taken_within_region_not_across() -> None:
    """地域ごとに水準が違うだけの信号を、予測力と読まない。"""
    w = _world(0.0, seed=9)
    # 地域 AA の信号とリターンを両方かさ上げする (地域間の差だけがある)
    aa = w["region"] == "AA"
    w.loc[aa, "s"] += 5.0
    w.loc[aa, "x5"] += 0.05
    pooled = r.spearman(w["s"].to_numpy(), w["x5"].to_numpy())
    assert pooled > 0.5, "前提: 地域をまたいで取ると強い相関に見える"
    within = r.summarize_ic(r.ic_series(w, w["s"], "x5"), horizon=5, step=5)
    assert abs(within["mean_ic"]) < 0.05, "地域間の水準差を予測力として拾っている"


def test_judgement_gets_weaker_as_more_things_are_tried() -> None:
    summ = {"n_dates": 500, "mean_ic": 0.04, "t_nw": 2.6, "hit": 0.56}
    assert r.judge_signal(summ, n_tests=1)[0] == "weak evidence"
    level, reason = r.judge_signal(summ, n_tests=84)
    assert level == "inconclusive", "84 回試した中の 1 つを、1 回だけ試したのと同じに扱っている"
    assert "補正後" in reason
    wrong_sign = {"n_dates": 500, "mean_ic": -0.06, "t_nw": -4.5, "hit": 0.4}
    assert r.judge_signal(wrong_sign, n_tests=84)[0] == "no evidence"
    assert r.judge_signal({"n_dates": 30, "mean_ic": 0.3, "t_nw": 5.0}, n_tests=1)[0] == "insufficient evidence"
    for s in (summ, wrong_sign):
        assert r.judge_signal(s, n_tests=84)[0] in EVIDENCE_LEVELS


def test_quintile_spread_charges_costs_and_uses_non_overlapping_periods() -> None:
    w = _world(0.6)
    q = r.quintile_spread(w, w["s"], 5, step=5)
    assert q["long_short_gross_per_period"] > 0
    assert q["long_short_net_per_period"] < q["long_short_gross_per_period"], "コストが引かれていない"
    assert 0 < q["turnover_one_way"] <= 1.0
    assert q["n_periods"] == w["d"].nunique()
    # 地平が刻みの 4 倍なら、4 回に 1 回しか使わない (重ねて数えない)
    w["x20"] = w["x5"]
    assert r.quintile_spread(w, w["s"], 20, step=5)["n_periods"] == pytest.approx(w["d"].nunique() / 4, abs=1)


def test_normal_quantile_matches_known_values() -> None:
    assert r._normal_quantile(0.975) == pytest.approx(1.95996, abs=1e-4)
    assert r._normal_quantile(0.5) == pytest.approx(0.0, abs=1e-9)
    assert r._normal_quantile(0.0003) == pytest.approx(-3.4316, abs=1e-3)
