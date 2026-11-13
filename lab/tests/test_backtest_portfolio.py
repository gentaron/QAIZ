"""ポートフォリオ構築とバックテストのテスト。"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from qaiz_lab.backtest import BacktestConfig, capacity_curve, run_backtest
from qaiz_lab.calendar import ExecutionConvention
from qaiz_lab.costs import CostModel
from qaiz_lab.leakage import LeakageError
from qaiz_lab.portfolio import (
    PortfolioConstraints,
    exposures,
    neutralize,
    quantile_weights,
    score_weights,
)
from qaiz_lab.prices import build_price_panel
from qaiz_lab.providers.synthetic import SyntheticConfig, make_market
from qaiz_lab.universe import UniverseRules, build_universe


@pytest.fixture(scope="module")
def market():
    return make_market(SyntheticConfig(n_codes=50, n_days=420, margin_effect=0.0, seed=99))


@pytest.fixture(scope="module")
def panel(market):
    return build_price_panel(market["bars"])


# ------------------------------------------------------ ウェイト構築 --


def test_quantile_weights_are_dollar_neutral_and_gross_one() -> None:
    scores = pd.Series(np.arange(50, dtype=float), index=[f"C{i}" for i in range(50)])
    w = quantile_weights(scores, quantiles=5, constraints=PortfolioConstraints(max_position=1.0))
    assert w.abs().sum() == pytest.approx(1.0, abs=1e-9)
    assert w.sum() == pytest.approx(0.0, abs=1e-9)
    assert (w > 0).sum() == 10 and (w < 0).sum() == 10


def test_position_cap_reduces_gross_instead_of_reconcentrating() -> None:
    """上限で切った結果グロスが 1 未満になるのは正しい状態。

    ここで 1 に戻すと、切ったはずのウェイトが残りの銘柄に集中して
    上限が解ける (制約を当てた意味が消える)。残りは現金として持つ。
    """
    scores = pd.Series(np.arange(20, dtype=float), index=[f"C{i}" for i in range(20)])
    w = quantile_weights(scores, quantiles=5,
                         constraints=PortfolioConstraints(max_position=0.10))
    assert w.abs().max() <= 0.10 + 1e-9
    assert w.abs().sum() == pytest.approx(0.8, abs=1e-9)
    assert w.abs().sum() < 1.0


def test_max_position_constraint_is_enforced() -> None:
    scores = pd.Series(np.arange(20, dtype=float), index=[f"C{i}" for i in range(20)])
    w = quantile_weights(scores, quantiles=5,
                         constraints=PortfolioConstraints(max_position=0.10))
    assert w.abs().max() <= 0.10 + 1e-9


def test_adv_constraint_blocks_illiquid_names() -> None:
    """ADV 不明の銘柄には建てない (制約なしにしない)。"""
    codes = [f"C{i}" for i in range(20)]
    scores = pd.Series(np.arange(20, dtype=float), index=codes)
    adv = pd.Series([np.nan] * 10 + [1e12] * 10, index=codes)
    w = quantile_weights(
        scores, quantiles=5, adv=adv, capital_jpy=1e7,
        constraints=PortfolioConstraints(max_adv_participation=0.05),
    )
    assert w[codes[:10]].abs().sum() == 0.0, "ADV 不明の銘柄に建玉が入っている"


def test_sector_exposure_constraint() -> None:
    codes = [f"C{i}" for i in range(30)]
    scores = pd.Series(np.arange(30, dtype=float), index=codes)
    # 上位も下位も同じ業種に偏らせる
    sectors = pd.Series(["S1"] * 30, index=codes)
    w = quantile_weights(scores, quantiles=5, sectors=sectors,
                         constraints=PortfolioConstraints(max_sector_net=0.10))
    assert abs(w.sum()) <= 0.10 + 1e-9


def test_score_weights_are_cross_sectionally_neutral() -> None:
    scores = pd.Series(np.random.default_rng(1).standard_normal(60),
                       index=[f"C{i}" for i in range(60)])
    w = score_weights(scores)
    assert abs(w.sum()) < 1e-9
    assert w.abs().sum() == pytest.approx(1.0, abs=1e-9)


# ------------------------------------------------------------ 中立化 --


def test_neutralization_removes_sector_effect() -> None:
    """業種ダミーで説明できる成分が残差から消えること。"""
    codes = [f"C{i}" for i in range(60)]
    sectors = pd.Series([f"S{i % 4}" for i in range(60)], index=codes)
    # スコアが完全に業種で決まる系列
    raw = pd.Series([{"S0": 3.0, "S1": 1.0, "S2": -1.0, "S3": -3.0}[s] for s in sectors],
                    index=codes)
    resid = neutralize(raw, sectors=sectors)
    assert resid.abs().max() < 1e-8, (
        "業種だけで決まるスコアが業種中立化後も残っている"
    )


def test_neutralization_keeps_idiosyncratic_component() -> None:
    codes = [f"C{i}" for i in range(60)]
    sectors = pd.Series([f"S{i % 4}" for i in range(60)], index=codes)
    rng = np.random.default_rng(4)
    idio = pd.Series(rng.standard_normal(60), index=codes)
    raw = pd.Series([{"S0": 3.0, "S1": 1.0, "S2": -1.0, "S3": -3.0}[s] for s in sectors],
                    index=codes) + idio
    resid = neutralize(raw, sectors=sectors)
    assert resid.std() > 0.5, "個別成分まで潰されている"
    assert resid.corr(idio) > 0.95


def test_neutralization_skips_thin_sectors() -> None:
    """銘柄数が足りない業種はダミーを立てない (残差が定義上 0 になるのを防ぐ)。"""
    codes = [f"C{i}" for i in range(20)]
    sectors = pd.Series(["S0"] * 17 + ["S1", "S2", "S3"], index=codes)
    raw = pd.Series(np.arange(20, dtype=float), index=codes)
    resid = neutralize(raw, sectors=sectors, min_names_per_sector=5)
    assert resid.notna().sum() >= 15


def test_exposures_reports_residual_beta() -> None:
    codes = [f"C{i}" for i in range(10)]
    w = pd.Series([0.1] * 5 + [-0.1] * 5, index=codes)
    factors = pd.DataFrame({"beta": [1.5] * 5 + [0.5] * 5}, index=codes)
    e = exposures(w, factors)
    assert e["net"] == pytest.approx(0.0, abs=1e-12)
    assert e["beta"] == pytest.approx(0.5, abs=1e-9), (
        "ネット 0 でも β が残っていることを検出できていない"
    )


# ------------------------------------------------------ バックテスト --


def test_backtest_rejects_same_day_execution(panel) -> None:
    scores = pd.DataFrame(1.0, index=panel.dates[:100], columns=panel.codes)
    cfg = BacktestConfig(conv=ExecutionConvention(execution_lag_sessions=0))
    with pytest.raises(LeakageError):
        run_backtest(scores, panel, CostModel(), cfg, weight_fn=quantile_weights)


def test_backtest_costs_reduce_returns(panel) -> None:
    rng = np.random.default_rng(3)
    scores = pd.DataFrame(
        rng.standard_normal((len(panel.dates), len(panel.codes))),
        index=panel.dates, columns=panel.codes,
    )
    cfg = BacktestConfig(rebalance_days=20, capital_jpy=1e7)
    res = run_backtest(scores, panel, CostModel(), cfg, weight_fn=quantile_weights)

    assert (res.costs >= 0).all(), "負のコストが発生している"
    assert (res.returns <= res.gross_returns + 1e-12).all(), (
        "ネットリターンがグロスを上回っている (コストが引かれていない)"
    )
    assert res.meta["cost_drag_annual"] > 0


def test_backtest_turnover_is_bounded(panel) -> None:
    rng = np.random.default_rng(8)
    scores = pd.DataFrame(
        rng.standard_normal((len(panel.dates), len(panel.codes))),
        index=panel.dates, columns=panel.codes,
    )
    res = run_backtest(scores, panel, CostModel(), BacktestConfig(rebalance_days=20),
                       weight_fn=quantile_weights)
    assert (res.turnover >= 0).all()
    assert (res.turnover <= 1.0 + 1e-9).all(), (
        "片道回転率が 100% を超えている (ドリフト計算がおかしい)"
    )


def test_random_signal_sharpe_is_near_zero(panel) -> None:
    """乱数シグナルのシャープがゼロ近傍になること。

    これが常にプラスに出るなら、戦略ではなく**評価系**が壊れている。
    """
    sharpes = []
    for seed in range(6):
        rng = np.random.default_rng(seed)
        scores = pd.DataFrame(
            rng.standard_normal((len(panel.dates), len(panel.codes))),
            index=panel.dates, columns=panel.codes,
        )
        res = run_backtest(scores, panel, CostModel(commission_bps=0, half_spread_bps=0,
                                                    impact_coefficient_bps=0, borrow_annual_bps=0),
                           BacktestConfig(rebalance_days=20), weight_fn=quantile_weights)
        if res.stats["sharpe"] is not None:
            sharpes.append(res.stats["sharpe"])

    assert len(sharpes) >= 4
    assert abs(float(np.mean(sharpes))) < 1.0, (
        f"乱数シグナルの平均シャープが {np.mean(sharpes):.2f}。"
        "評価系にバイアスが入っている疑いがある。"
    )


def test_capacity_degrades_at_large_size(panel) -> None:
    """規模を上げるとコストドラッグが増えること。"""
    rng = np.random.default_rng(12)
    scores = pd.DataFrame(
        rng.standard_normal((len(panel.dates), len(panel.codes))),
        index=panel.dates, columns=panel.codes,
    )
    curve = capacity_curve(
        scores, panel, CostModel(), BacktestConfig(rebalance_days=20),
        weight_fn=quantile_weights, capitals=[1e6, 1e10],
    )
    assert curve["cost_drag_annual"].notna().sum() == 2
    small, large = curve.iloc[0], curve.iloc[-1]
    # 規模を上げると (a) 売買 1 単位あたりのコストが上がり、(b) ADV 上限に当たって
    # 建てられる割合が下がる。資本全体に対するコスト率は (b) のせいで下がりうるので、
    # それを「キャパシティがある」と読み違えないよう両方を見る。
    assert large["cost_per_turnover_bps"] > small["cost_per_turnover_bps"], (
        "資産規模を 1万倍にしても売買あたりのコストが増えていない (インパクトが効いていない)"
    )
    assert large["gross_mean"] < small["gross_mean"], (
        "資産規模を 1万倍にしても建玉が流動性上限で縮んでいない"
    )


def test_backtest_meta_records_assumptions(panel) -> None:
    """結果に前提が刻まれていること。刻まれていない結果は再現できない。"""
    scores = pd.DataFrame(
        np.random.default_rng(1).standard_normal((len(panel.dates), len(panel.codes))),
        index=panel.dates, columns=panel.codes,
    )
    res = run_backtest(scores, panel, CostModel(), BacktestConfig(rebalance_days=20),
                       weight_fn=quantile_weights)
    for key in ("execution", "cost_model", "price_adjustment_mode", "constraints", "seed",
                "turnover_source"):
        assert key in res.meta, f"meta に {key} が無い"
    assert "D+1" in res.meta["execution"] and "始値" in res.meta["execution"]


# -------------------------------------------------------- ユニバース --


def test_universe_flags_survivorship_when_no_delistings(panel, market) -> None:
    from qaiz_lab.providers import normalize

    listed = normalize.listed_frame(market["listed"])
    uni = build_universe(panel, UniverseRules(), listed=listed)
    assert uni.diagnostics["survivorship_bias"] == "PRESENT", (
        "上場廃止銘柄が 1 件も無いのに生存者バイアスを警告していない"
    )


def test_universe_masking_uses_nan_not_zero(panel) -> None:
    uni = build_universe(panel, UniverseRules())
    frame = pd.DataFrame(1.0, index=panel.dates, columns=panel.codes)
    masked = uni.masked(frame)
    excluded = masked.isna()
    assert excluded.any().any()
    assert not (masked == 0).any().any(), "ユニバース外が 0 で埋められている"


# ------------------------------------------- 未来参照と会計の回帰テスト --


def _flat_bars(n_days: int = 80, codes=("A", "B", "C", "D")) -> pd.DataFrame:
    """価格が一切動かない市場。会計の検算用 (リターンはコストだけで決まる)。"""
    dates = pd.bdate_range("2024-01-01", periods=n_days)
    rows = [
        {"date": d, "code": c, "open": 100.0, "high": 100.0, "low": 100.0,
         "close": 100.0, "volume": 1_000_000.0}
        for d in dates for c in codes
    ]
    return pd.DataFrame(rows)


def _fixed_weights(target: dict[str, float]):
    def fn(row, **_kw):
        return pd.Series(target).reindex(row.index).fillna(0.0)
    return fn


_WARMUP = 15

_FREE = dict(commission_bps=0.0, half_spread_bps=0.0, impact_coefficient_bps=0.0,
             borrow_annual_bps=0.0)


def test_drift_keeps_cash_and_gross_exposure() -> None:
    """ロング 20% / ショート 20% を価格変化ゼロで持ち越しても、売買は発生しない。

    ドリフト後のウェイトをグロスで割り直す実装だと 50% / -50% になり、
    2 期目以降に回転率 30% が毎回計上される。
    """
    p = build_price_panel(_flat_bars())
    # ADV の助走期間 (10 営業日) を過ぎてから始める。助走中は ADV が不明で、
    # コスト不明の仮定 (片道 100bp) が乗る。
    scores = pd.DataFrame(1.0, index=p.dates[_WARMUP:], columns=p.codes)
    res = run_backtest(scores, p, CostModel(**_FREE), BacktestConfig(rebalance_days=10),
                       weight_fn=_fixed_weights({"A": 0.2, "B": -0.2}))
    assert res.turnover.iloc[0] == pytest.approx(0.2)
    assert (res.turnover.iloc[1:].abs() < 1e-12).all(), (
        "同じ目標を維持しているだけなのに売買が計上されている"
    )
    assert (res.costs.iloc[1:].abs() < 1e-12).all()


def test_nav_matches_hand_calculation() -> None:
    """A だけが 2 期目に +10%。手計算した NAV と一致すること。"""
    bars = _flat_bars(n_days=60, codes=("A", "B"))
    dates = sorted(bars["date"].unique())
    # 約定は翌営業日の寄り。2 回目の約定日以降の A を 110 にする
    jump = dates[_WARMUP + 11]
    m = (bars["code"] == "A") & (bars["date"] >= jump)
    bars.loc[m, ["open", "high", "low", "close"]] = 110.0
    p = build_price_panel(bars)
    scores = pd.DataFrame(1.0, index=p.dates[_WARMUP:_WARMUP + 21], columns=p.codes)
    res = run_backtest(scores, p, CostModel(**_FREE), BacktestConfig(rebalance_days=10),
                       weight_fn=_fixed_weights({"A": 0.5}))
    # 1 期目: 約定 100 → 出口 110。50% × 10% = +5%
    assert res.gross_returns.iloc[0] == pytest.approx(0.05)
    # 2 期目の開始ウェイトは 0.55/1.05。目標 0.5 に戻す売買が片道で出る
    expected_turnover = abs(0.5 - 0.55 / 1.05) / 2.0
    assert res.turnover.iloc[1] == pytest.approx(expected_turnover)
    assert res.meta["final_nav"] == pytest.approx(1.05)


def test_entry_day_turnover_does_not_change_orders(panel, market) -> None:
    """約定日当日の売買代金を書き換えても、その日の発注は変わらない。

    寄り付きで発注する時点で、当日の出来高はまだ分からない。
    """
    rng = np.random.default_rng(21)
    scores = pd.DataFrame(
        rng.standard_normal((len(panel.dates), len(panel.codes))),
        index=panel.dates, columns=panel.codes,
    )
    cfg = BacktestConfig(rebalance_days=20, capital_jpy=5e9,
                         constraints=PortfolioConstraints(max_adv_participation=0.01))
    base = run_backtest(scores, panel, CostModel(), cfg, weight_fn=quantile_weights)

    # 最後の約定日だけを書き換える (それより後の期の ADV には正当に効くため、
    # 途中の日を書き換えると後続の期が変わるのは正しい挙動)
    bars = market["bars"].copy()
    last_entry = panel.calendar.shift(base.weights.index[-1], 1)
    hit = pd.to_datetime(bars["date"]).dt.normalize() == last_entry
    assert hit.any()
    bars.loc[hit, "volume"] = bars.loc[hit, "volume"] * 1000.0
    if "turnover" in bars.columns:
        bars.loc[hit, "turnover"] = bars.loc[hit, "turnover"] * 1000.0
    tampered = run_backtest(scores, build_price_panel(bars), CostModel(), cfg,
                            weight_fn=quantile_weights)

    pd.testing.assert_frame_equal(base.weights, tampered.weights)
    np.testing.assert_allclose(base.costs.to_numpy(), tampered.costs.to_numpy(), rtol=0, atol=1e-15)


def test_future_price_gap_does_not_remove_position() -> None:
    """保有中に価格が消える銘柄を、建てる時点で避けてはいけない。

    出口価格の欠損で tradable を決める実装だと、この銘柄には最初から建たず、
    上場廃止の損失がバックテストから消える。
    """
    bars = _flat_bars(n_days=40, codes=("A", "B"))
    dates = sorted(bars["date"].unique())
    # A は 6 営業日目に 60 まで下げ、その後は価格が付かない (売買停止 → 廃止)
    bars.loc[(bars["code"] == "A") & (bars["date"] == dates[5]),
             ["open", "high", "low", "close"]] = 60.0
    bars = bars[~((bars["code"] == "A") & (bars["date"] > dates[5]))]
    p = build_price_panel(bars)
    scores = pd.DataFrame(1.0, index=p.dates[:21], columns=p.codes)
    res = run_backtest(scores, p, CostModel(**_FREE), BacktestConfig(rebalance_days=10),
                       weight_fn=_fixed_weights({"A": 0.5, "B": 0.5}))
    assert res.weights.iloc[0]["A"] == pytest.approx(0.5), "将来の欠損を見て建玉を外している"
    # 最後に付いた価格 60 で評価: 0.5 × -40% = -20%
    assert res.gross_returns.iloc[0] == pytest.approx(-0.20)
    assert res.meta["holding_events"]["stale_exit"] == 1


def test_position_with_no_price_after_entry_is_written_off() -> None:
    bars = _flat_bars(n_days=40, codes=("A", "B"))
    dates = sorted(bars["date"].unique())
    bars = bars[~((bars["code"] == "A") & (bars["date"] > dates[1]))]
    p = build_price_panel(bars)
    scores = pd.DataFrame(1.0, index=p.dates[:21], columns=p.codes)
    res = run_backtest(scores, p, CostModel(**_FREE), BacktestConfig(rebalance_days=10),
                       weight_fn=_fixed_weights({"A": 0.3, "B": -0.3}))
    # ロング A は全損 (-30%)。ショート B は価格不変で 0。
    assert res.gross_returns.iloc[0] == pytest.approx(-0.30)
    assert res.meta["holding_events"]["missing_exit"] == 1


def test_unknown_cost_is_not_free() -> None:
    """ADV が無い銘柄の発注を 0 円にしない。"""
    bars = _flat_bars(n_days=40, codes=("A", "B"))
    bars.loc[bars["code"] == "A", "volume"] = np.nan
    p = build_price_panel(bars)
    scores = pd.DataFrame(1.0, index=p.dates, columns=p.codes)
    fn = _fixed_weights({"A": 0.5})
    res = run_backtest(scores, p, CostModel(), BacktestConfig(rebalance_days=10), weight_fn=fn)
    # 片道 100bp × 発注 50% = 0.5%
    assert res.costs.iloc[0] == pytest.approx(0.005)
    assert res.meta["holding_events"]["unknown_cost_trades"] >= 1
    with pytest.raises(ValueError, match="コストが"):
        run_backtest(scores, p, CostModel(),
                     BacktestConfig(rebalance_days=10, unknown_cost_policy="raise"), weight_fn=fn)
