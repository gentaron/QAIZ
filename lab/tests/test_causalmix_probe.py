"""CausalMix 数値ベースラインプローブのテスト。"""

from __future__ import annotations

from qaiz_lab.causalmix_probe import DEFAULT_SEED, TRUE_EDGES, lag_baseline, make_series, run


def test_lag_baseline_recovers_planted_edges_within_expected_range() -> None:
    for seed in (DEFAULT_SEED, 0, 1, 2):
        report = run(seed=seed)
        assert report["synthetic"] is True
        assert report["true_edges"] == [list(edge) for edge in sorted(TRUE_EDGES)]
        assert 0.8 <= report["edge_recovery_f1"] <= 1.0
        assert report["precision"] >= 0.8
        assert report["recall"] >= 0.8


def test_run_is_reproducible_with_a_fixed_seed() -> None:
    assert run() == run()
    assert run(seed=7) == run(seed=7)


def test_empty_series_does_not_produce_edges() -> None:
    x = make_series(n_steps=3, seed=3)
    assert lag_baseline(x) == set()
