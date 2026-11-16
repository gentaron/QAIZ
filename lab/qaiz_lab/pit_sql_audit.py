"""Independent, offline SQL audit for point-in-time research inputs.

DuckDB is free OSS; this audit never downloads prices, trades, or modifies datasets.
It complements (rather than replaces) the pandas PIT journal verifier.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import duckdb
import pandas as pd

REQUIRED = ("date", "symbol", "observed_at")


def audit_pit_frame(frame: pd.DataFrame) -> dict:
    """Reject duplicate daily symbols, absent timestamps and impossible publication order."""
    missing_columns = [name for name in REQUIRED if name not in frame.columns]
    if missing_columns:
        raise ValueError(f"Missing required PIT columns: {missing_columns}")

    con = duckdb.connect(database=":memory:")
    try:
        con.register("pit", frame)
        totals = con.execute(
            """
            SELECT
                count(*)::BIGINT AS rows,
                count(DISTINCT date)::BIGINT AS days,
                count(DISTINCT symbol)::BIGINT AS symbols,
                count(*) FILTER (
                    WHERE date IS NULL OR symbol IS NULL OR observed_at IS NULL
                       OR trim(cast(symbol AS VARCHAR)) = ''
                )::BIGINT AS missing_required,
                count(*) FILTER (
                    WHERE observed_at IS NOT NULL
                      AND try_cast(observed_at AS TIMESTAMPTZ) IS NULL
                )::BIGINT AS invalid_observed_at
            FROM pit
            """
        ).fetchone()
        duplicate_rows = con.execute(
            """
            SELECT coalesce(sum(n - 1), 0)::BIGINT
            FROM (SELECT count(*) AS n FROM pit
                  WHERE date IS NOT NULL AND symbol IS NOT NULL
                  GROUP BY date, symbol HAVING count(*) > 1)
            """
        ).fetchone()[0]
        premature = 0
        if {"available_at", "published_at"}.issubset(frame.columns):
            premature = con.execute(
                """
                SELECT count(*)::BIGINT FROM pit
                WHERE published_at IS NOT NULL AND available_at IS NOT NULL
                  AND try_cast(published_at AS TIMESTAMPTZ) IS NOT NULL
                  AND try_cast(available_at AS TIMESTAMPTZ) IS NOT NULL
                  AND try_cast(available_at AS TIMESTAMPTZ)
                    < try_cast(published_at AS TIMESTAMPTZ)
                """
            ).fetchone()[0]

        errors = {
            "missing_required": int(totals[3]),
            "invalid_observed_at": int(totals[4]),
            "duplicate_daily_symbol_rows": int(duplicate_rows),
            "available_before_published": int(premature),
        }
        if totals[0] == 0:
            errors["empty_input"] = 1
        return {
            "schema": "qaiz.pit-duckdb-audit/1",
            "rows": int(totals[0]),
            "days": int(totals[1]),
            "symbols": int(totals[2]),
            "checks": errors,
            "ok": not any(errors.values()),
            "data_is_synthetic": None,  # caller must supply provenance; never guess
            "research_performance_verified": False,
        }
    finally:
        con.close()


def load_local(path: Path) -> pd.DataFrame:
    """Load an existing local file only. No remote input, SQL strings, or network."""
    if not path.is_file():
        raise ValueError(f"Not an existing local file: {path}")
    if path.suffix == ".csv":
        return pd.read_csv(path)
    if path.suffix == ".parquet":
        return pd.read_parquet(path)
    if path.suffix in {".jsonl", ".ndjson"}:
        return pd.read_json(path, lines=True)
    raise ValueError("Only local CSV, Parquet and JSONL/NDJSON are supported")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="existing local PIT file (CSV, Parquet, NDJSON)")
    args = parser.parse_args()
    try:
        result = audit_pit_frame(load_local(args.file))
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
