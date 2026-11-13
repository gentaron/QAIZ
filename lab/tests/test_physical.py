"""現実世界の観測の検証器のテスト。

正常系より「壊したら落ちる・先読みしたら結果が変わる」ほうを確かめる。
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from qaiz_lab.experiments.log import EVIDENCE_LEVELS
from qaiz_lab.physical import (
    PhysicalDataError,
    as_of_series,
    forward_return,
    judge,
    lead_lag_table,
    load_series,
    placebo_p_value,
    point_in_time_feature,
)


def _points(n: int, value=lambda i: 100.0, lag_days: int = 5, start: str = "2024-01-01") -> list[list]:
    """観測日から lag_days 後に初めて見えた、という系列。"""
    d0 = pd.Timestamp(start)
    return [
        [(d0 + pd.Timedelta(days=i)).strftime("%Y-%m-%d"), value(i),
         (d0 + pd.Timedelta(days=i + lag_days)).strftime("%Y-%m-%dT12:00Z")]
        for i in range(n)
    ]


def test_load_rejects_fabricated_seen_time() -> None:
    """観測日より前に「見た」ことになっている系列は受け付けない。"""
    pts = _points(10)
    pts[3][2] = "2023-12-01T00:00Z"
    with pytest.raises(PhysicalDataError, match="捏造"):
        load_series(pts)
    with pytest.raises(PhysicalDataError, match="要素数"):
        load_series([["2024-01-01", 1.0]])
    with pytest.raises(PhysicalDataError, match="同じ日付"):
        load_series(_points(3) + _points(1))


def test_as_of_hides_unpublished_points_and_later_revisions() -> None:
    pts = _points(20)
    # 10 日目の値は、最初 100 と見え、30 日後に 140 へ訂正された
    pts[10] = [pts[10][0], 100.0, pts[10][2], 140.0, "2024-02-10T12:00Z"]
    df = load_series(pts)

    early = as_of_series(df, pd.Timestamp("2024-01-10 23:00"))
    assert early.index.max() == pd.Timestamp("2024-01-05"), "まだ公開されていない観測が見えている"

    before_rev = as_of_series(df, pd.Timestamp("2024-02-01"))
    assert before_rev.loc["2024-01-11"] == 100.0, "訂正が届く前に訂正後の値が見えている"
    after_rev = as_of_series(df, pd.Timestamp("2024-02-11"))
    assert after_rev.loc["2024-01-11"] == 140.0


def test_feature_uses_publication_lag_not_effective_date() -> None:
    """公開の遅れを無視して観測日で揃えると、特徴量が変わること (= 先読みになること)。"""
    # 100 日目に水準が倍になる系列。公開は 5 日遅れ
    df = load_series(_points(140, value=lambda i: 200.0 if i >= 100 else 100.0, lag_days=5))
    step = pd.Timestamp("2024-01-01") + pd.Timedelta(days=100)
    t = step + pd.Timedelta(days=2)  # 段差の 2 日後。公開はまだ

    honest = point_in_time_feature(df, pd.DatetimeIndex([t]), kind="mom")
    assert abs(honest.iloc[0]) < 1e-9, "まだ公開されていない段差が特徴量に入っている"

    leaky = df.copy()
    leaky["first_seen_at"] = leaky["date"]  # 観測日 = 利用可能日、と偽る
    cheat = point_in_time_feature(leaky, pd.DatetimeIndex([t]), kind="mom")
    assert cheat.iloc[0] > 0.1, "先読みした場合に結果が変わらないなら、この検査は何も検出していない"


def test_feature_does_not_treat_missing_as_zero() -> None:
    pts = _points(60)
    for i in (50, 51, 52, 53):
        pts[i][1] = None
    df = load_series(pts)
    # 54 日目の観測が見えるのは 59 日目の正午。その日の夜に判断する
    t = pd.DatetimeIndex([pd.Timestamp("2024-01-01") + pd.Timedelta(days=54 + 5, hours=23)])
    assert as_of_series(df, t[0]).index.max() == pd.Timestamp("2024-01-01") + pd.Timedelta(days=54)
    # 直近 7 日のうち有効なのは 3 日。5 日に満たないので値を出さない
    assert point_in_time_feature(df, t, kind="level").empty


def _market(n: int, seed: int) -> tuple[pd.DatetimeIndex, np.random.Generator]:
    return pd.bdate_range("2020-01-01", periods=n), np.random.default_rng(seed)


def test_lead_lag_recovers_an_embedded_lead_and_rejects_noise() -> None:
    idx, rng = _market(900, 7)
    signal = pd.Series(rng.standard_normal(len(idx)), index=idx).rolling(10).mean().fillna(0.0)
    noise = rng.standard_normal(len(idx)) * 0.01
    # 今日のシグナルが、明日から 21 日間のリターンを少しずつ押す
    daily = pd.Series(noise, index=idx) + 0.02 * signal.shift(1).fillna(0.0)
    prices = 100.0 * (1.0 + daily).cumprod()

    tab = lead_lag_table(signal, prices, horizon=21)
    at0 = float(tab.loc[tab["shift"] == 0, "rank_corr"].iloc[0])
    assert at0 > 0.2, f"埋め込んだ先行関係を検出できていない: {at0:.2f}"
    assert placebo_p_value(signal, prices, horizon=21)["p_value"] < 0.05

    # 無関係な系列では、相関もプラセボも何も言わない
    other = pd.Series(np.random.default_rng(99).standard_normal(len(idx)), index=idx).rolling(10).mean().fillna(0.0)
    p = placebo_p_value(other, prices, horizon=21)
    assert abs(p["rank_corr"]) < 0.15
    v = judge(lead_lag_table(other, prices, horizon=21), p, n_tests=20)
    assert v.evidence_level in ("no evidence", "inconclusive")


def test_judge_flags_market_leading_the_observation() -> None:
    """市場が先に動き、観測が後から追う関係を「使える」と読まない。"""
    idx, rng = _market(900, 3)
    daily = pd.Series(rng.standard_normal(len(idx)) * 0.01, index=idx)
    prices = 100.0 * (1.0 + daily).cumprod()
    # 観測 = 過去 21 日のリターンの写し (市場の後追い)
    lagging = prices.pct_change(21).fillna(0.0)
    tab = lead_lag_table(lagging, prices, horizon=21)
    future = tab[tab["shift"] < 0]["rank_corr"].abs().max()
    at0 = abs(float(tab.loc[tab["shift"] == 0, "rank_corr"].iloc[0]))
    assert future > at0, "前提: 未来の特徴量のほうが強く相関している"
    v = judge(tab, placebo_p_value(lagging, prices, horizon=21), n_tests=1)
    assert v.evidence_level not in ("weak evidence", "predictive evidence", "robust evidence")


def test_judge_uses_only_the_allowed_vocabulary_and_counts_tests() -> None:
    idx, rng = _market(120, 1)
    prices = pd.Series(100.0 + np.cumsum(rng.standard_normal(len(idx))), index=idx)
    f = pd.Series(rng.standard_normal(len(idx)), index=idx)
    short = judge(lead_lag_table(f, prices, horizon=5), placebo_p_value(f, prices, horizon=5), n_tests=1)
    assert short.evidence_level == "insufficient evidence"
    assert short.evidence_level in EVIDENCE_LEVELS

    # 同じ結果でも、試した数が多ければ結論は弱くなる
    tab = pd.DataFrame([{"shift": 0, "n": 600, "rank_corr": 0.25, "t_nw": 4.0},
                        {"shift": -21, "n": 600, "rank_corr": 0.05, "t_nw": 0.5}])
    once = judge(tab, {"p_value": 0.01}, n_tests=1)
    many = judge(tab, {"p_value": 0.01}, n_tests=50)
    assert once.evidence_level == "weak evidence"
    assert many.evidence_level != "weak evidence", "試した数で補正していない"
    for v in (once, many):
        assert v.evidence_level in EVIDENCE_LEVELS


def test_forward_return_starts_after_the_decision_bar() -> None:
    p = pd.Series([100.0, 110.0, 121.0, 133.1], index=pd.bdate_range("2024-01-01", periods=4))
    r = forward_return(p, 1)
    # 判断日の終値 100 ではなく、翌日の終値 110 が起点
    assert r.iloc[0] == pytest.approx(0.1)
    assert pd.isna(r.iloc[-2])
