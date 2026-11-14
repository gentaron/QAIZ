"""歴史的な正常水準の生成のテスト。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from qaiz_lab.physical_baseline import (
    MIN_YEARS,
    ratio_series,
    sum_series,
    week_index,
    weekly_baseline,
)

REPO = Path(__file__).resolve().parents[2]


def _daily(start: str, end: str, value) -> pd.Series:
    idx = pd.date_range(start, end, freq="D")
    return pd.Series([value(d) for d in idx], index=idx, dtype=float)


def test_week_index_formula() -> None:
    idx = pd.DatetimeIndex(["2026-01-01", "2026-01-07", "2026-01-08", "2026-12-31", "2024-12-31"])
    assert week_index(idx).tolist() == [0, 0, 1, 52, 52]


def test_week_index_matches_the_worker_side() -> None:
    """TypeScript 側 (src/physical/baseline.ts) と同じ週番号になること。

    食い違うと、Worker が別の週の基準と比べることになり、季節の山谷が異常に見える。
    """
    dates = ["2026-01-01", "2026-02-28", "2024-02-29", "2026-07-04", "2026-11-08", "2026-12-31", "2024-12-31"]
    script = (
        'import("./src/physical/baseline.ts").then(m=>console.log(JSON.stringify('
        + json.dumps(dates)
        + ".map(m.weekIndex))))"
    )
    try:
        out = subprocess.run(["node", "-e", script], cwd=REPO, capture_output=True, text=True, timeout=60)
    except FileNotFoundError:
        pytest.skip("node が無い環境 (TypeScript 側の式は test/physical.test.ts が固定値で縛っている)")
    if out.returncode != 0:
        pytest.skip(f"node で TypeScript 側を実行できない: {out.stderr[:120]}")
    ts = json.loads(out.stdout.strip().splitlines()[-1])
    assert ts == week_index(pd.DatetimeIndex(dates)).tolist()


def test_baseline_is_robust_to_an_abnormal_year() -> None:
    """7 年のうち 1 年が半減していても、正常水準は引きずられない。"""
    s = _daily("2019-01-01", "2025-12-31", lambda d: 50.0 if d.year == 2024 else 100.0)
    weeks = weekly_baseline(s, 2019, 2025)
    med, mad, n = weeks[10]
    assert med == pytest.approx(100.0)
    assert n == 7
    # 平均なら 92.9 になり、異常な年が「正常」を下げてしまう
    assert med > 99


def test_missing_days_are_not_counted_as_zero_and_thin_weeks_are_dropped() -> None:
    s = _daily("2019-01-01", "2025-12-31", lambda d: 100.0)
    # 2020 年の第 3 週 (1/15〜1/21) のうち 4 日を欠測に → 有効 3 日で、その年の週平均は作らない
    s.loc["2020-01-15":"2020-01-18"] = np.nan
    weeks = weekly_baseline(s, 2019, 2025)
    assert weeks[2][0] == pytest.approx(100.0), "欠測が 0 として平均に入っている"
    assert weeks[2][2] == 6, "有効日が足りない年を数えている"


def test_too_few_years_gives_no_baseline() -> None:
    s = _daily("2024-01-01", "2025-12-31", lambda d: 100.0)
    assert MIN_YEARS == 3
    assert all(w is None for w in weekly_baseline(s, 2019, 2025)), "2 年ぶんで基準を出している"


def test_sum_requires_every_component_and_ratio_skips_zero_denominator() -> None:
    idx = pd.date_range("2026-01-01", periods=3)
    a = pd.Series([10.0, 10.0, 10.0], index=idx)
    b = pd.Series([5.0, np.nan, 0.0], index=idx)
    assert sum_series([a, b]).to_dict() == {idx[0]: 15.0, idx[2]: 10.0}
    assert ratio_series(a, b).to_dict() == {idx[0]: 2.0}


def test_committed_baseline_file_is_well_formed() -> None:
    b = json.loads((REPO / "configs" / "physical_baselines.json").read_text(encoding="utf-8"))
    assert b["schema"] == "qaiz.physical-baseline/1"
    assert b["use_after"] == f"{b['period']['last_year'] + 1}-01-01"
    assert abs(sum(b["throughput_share"].values()) - 1.0) < 0.01
    for sid, s in b["series"].items():
        assert len(s["weeks"]) == 53, sid
        for w in s["weeks"]:
            assert w is None or (len(w) == 3 and w[2] >= MIN_YEARS and w[1] >= 0), (sid, w)
