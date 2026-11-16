"""DuckDB is an independent SQL engine for fail-closed PIT data audits."""
import pandas as pd
import pytest

from qaiz_lab.pit_sql_audit import audit_pit_frame


def observations():
    return pd.DataFrame([
        {
            "date": "2026-11-13", "symbol": "AAA", "observed_at": "2026-11-13T12:00:00+09:00",
            "published_at": "2026-11-13T10:00:00+09:00",
            "available_at": "2026-11-13T10:05:00+09:00",
        },
        {
            "date": "2026-11-13", "symbol": "BBB", "observed_at": "2026-11-13T12:00:00+09:00",
            "published_at": "2026-11-13T10:00:00+09:00",
            "available_at": "2026-11-13T10:05:00+09:00",
        },
    ])


def test_independent_sql_gate_accepts_well_formed_observations():
    result = audit_pit_frame(observations())
    assert result["ok"]
    assert result["rows"] == 2
    assert result["research_performance_verified"] is False
    assert not any(result["checks"].values())


def test_sql_gate_blocks_replayed_daily_symbols():
    frame = pd.concat([observations(), observations().iloc[[0]]], ignore_index=True)
    result = audit_pit_frame(frame)
    assert not result["ok"]
    assert result["checks"]["duplicate_daily_symbol_rows"] == 1


def test_sql_gate_blocks_publication_available_before_release():
    frame = observations()
    frame.loc[0, "available_at"] = "2026-11-13T09:00:00+09:00"
    result = audit_pit_frame(frame)
    assert not result["ok"]
    assert result["checks"]["available_before_published"] == 1


def test_sql_gate_blocks_invalid_observation_timestamp_and_missing_symbol():
    frame = observations()
    frame.loc[0, "observed_at"] = "not-a-timestamp"
    frame.loc[1, "symbol"] = ""
    result = audit_pit_frame(frame)
    assert not result["ok"]
    assert result["checks"]["invalid_observed_at"] == 1
    assert result["checks"]["missing_required"] == 1


def test_sql_gate_rejects_missing_columns_or_empty_data():
    with pytest.raises(ValueError, match="Missing required"):
        audit_pit_frame(pd.DataFrame([{"symbol": "AAA"}]))
    assert not audit_pit_frame(observations().iloc[:0])["ok"]
