"""World Field (R003) のテスト。正常系だけでなく、わざと壊したデータで落ちることを確かめる。"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd
import pytest

from qaiz_lab import worldfield as wf


def _state(observed_at: str, values: dict | None = None, source_at: str | None = None) -> dict:
    values = values or {}
    return {
        "schema": wf.SCHEMA, "observedAt": observed_at,
        "features": {k: {"value": values.get(k), "n": 100, "sourceAt": source_at or observed_at, "reason": ""}
                     for k in wf.KEYS},
    }


def _closes(days: list[str], px: list[float]) -> pd.Series:
    return pd.Series(px, index=pd.to_datetime(days), dtype=float)


# 2026-11-20 (金) / 23 (月) / 24 (火) のセッション
CLOSES = _closes(["2026-11-20", "2026-11-23", "2026-11-24"], [100.0, 101.0, 99.0])


def _frame(rows: list[tuple[str, float]]) -> pd.DataFrame:
    df = pd.DataFrame({"observed_at": [pd.Timestamp(t) for t, _ in rows]})
    for k in wf.KEYS:
        df[k] = [v for _, v in rows]
    return df


def test_label_is_the_session_right_after_the_observation():
    rows = wf.align(_frame([("2026-11-24T00:23:00Z", 0.5)]), CLOSES)
    assert len(rows) == 1
    assert rows["session"].iloc[0] == pd.Timestamp("2026-11-24")
    assert rows["ret"].iloc[0] == pytest.approx(np.log(99 / 101))


def test_observation_after_the_open_is_dropped_not_relabelled():
    # 火曜 14:00 UTC の観測は火曜の寄り付きに間に合わない。火曜のリターンに付けたら先読み
    rows = wf.align(_frame([("2026-11-24T14:00:00Z", 0.5)]), CLOSES)
    assert rows.empty


def test_weekend_observations_collapse_to_the_latest_before_monday_open():
    rows = wf.align(_frame([("2026-11-21T00:23:00Z", 0.1), ("2026-11-22T00:23:00Z", 0.2),
                            ("2026-11-23T00:23:00Z", 0.3)]), CLOSES)
    assert len(rows) == 1
    assert rows["session"].iloc[0] == pd.Timestamp("2026-11-23")
    assert rows["breadth200"].iloc[0] == 0.3
    assert rows["ret"].iloc[0] == pytest.approx(np.log(101 / 100))


def test_load_rejects_future_source_and_renamed_files(tmp_path):
    (tmp_path / "2026-11-24.json").write_text(json.dumps(
        _state("2026-11-24T00:23:00Z", {"breadth200": 0.5}, source_at="2026-11-24T05:00:00Z")))
    with pytest.raises(ValueError, match="未来"):
        wf.load_states(tmp_path)
    (tmp_path / "2026-11-24.json").unlink()
    (tmp_path / "2026-11-25.json").write_text(json.dumps(_state("2026-11-24T00:23:00Z", {"breadth200": 0.5})))
    with pytest.raises(ValueError, match="食い違う"):
        wf.load_states(tmp_path)


def test_missing_values_stay_nan(tmp_path):
    (tmp_path / "2026-11-24.json").write_text(json.dumps(_state("2026-11-24T00:23:00Z", {"breadth200": 0.5})))
    df = wf.load_states(tmp_path)
    assert df["breadth200"].iloc[0] == 0.5
    assert df["attention"].isna().all()


def test_sync_never_overwrites_an_existing_day(tmp_path):
    (tmp_path / "2026-11-24.json").write_text("ORIGINAL")
    pages = iter([
        {"schema": "qaiz.worldfield-history/1", "count": 2, "previousEnd": "2026-10-25",
         "states": [_state("2026-11-23T00:23:00Z"), _state("2026-11-24T03:23:00Z")]},
        {"schema": "qaiz.worldfield-history/1", "count": 0, "previousEnd": "2026-09-25", "states": []},
        {"schema": "qaiz.worldfield-history/1", "count": 0, "previousEnd": "2026-08-26", "states": []},
    ])
    res = wf.sync("https://example.invalid", tmp_path, opener=lambda _u: next(pages))
    assert res == {"written": 1, "skipped_existing": 1, "dir": str(tmp_path)}
    assert (tmp_path / "2026-11-24.json").read_text() == "ORIGINAL"


def _rows(n: int, effect: float, seed: int) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    v = wf.null_features(n, rng)
    df = pd.DataFrame(v, columns=list(wf.KEYS))
    df["ret"] = effect * (df["attention"] - 0.5) + 0.01 * rng.standard_normal(n)
    df["session"] = pd.date_range("2020-01-01", periods=n, freq="B")
    return df


def test_no_judgement_before_the_preregistered_minimum():
    res = wf.evaluate(_rows(wf.MIN_ROWS - 1, 0.05, 1))
    assert res["evidence_level"] == "insufficient evidence"


def test_planted_effect_is_found_and_noise_is_not():
    hit = wf.evaluate(_rows(500, 0.02, 2))
    assert hit["evidence_level"] == "weak evidence"
    assert "attention" in hit["reason"]
    assert wf.evaluate(_rows(500, 0.0, 3))["evidence_level"] == "no evidence"


def test_required_days_matches_the_closed_form():
    # (2.576 + 0.842)^2 / 0.1^2 ≈ 1168
    assert wf.required_days(0.10) == pytest.approx(1168, abs=2)
    assert wf.required_days(0.05) > 4 * wf.required_days(0.10) - 5


def test_pr87_rule_is_ported_faithfully_enough_to_need_history():
    rng = np.random.default_rng(0)
    v = wf.null_features(80, rng)
    assert wf.pr87_rule(v, (rng.standard_normal(80) > 0).astype(float)) == "insufficient-history"
