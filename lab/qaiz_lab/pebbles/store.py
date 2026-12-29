"""追記専用の保存。1 行 1 観測の JSONL。

    effective_date  いつ時点の事実か
    published_at    出所が書いた更新時刻 (無ければ null)
    available_at    我々が実際に手に入れた時刻。バックテストが見てよいのはこれだけ
    rev             同じ日の値が変わったとき 1 ずつ増える。前の行は消さない

過去に遡って取った値の available_at も「取った今」になる。昔から知っていたことにはしない。
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import pandas as pd

from .catalog import Row

SCHEMA = "qaiz.pebble/1"


def _rows(out_dir: Path) -> Iterator[dict]:
    for f in sorted(out_dir.glob("pebbles-*.jsonl")) if out_dir.exists() else []:
        with f.open(encoding="utf-8") as fh:
            for i, line in enumerate(fh, 1):
                r = json.loads(line)
                if r.get("schema") != SCHEMA:
                    raise ValueError(f"{f}:{i}: 想定外のスキーマ {r.get('schema')!r}")
                yield r


def append(out_dir: Path, rows: Iterable[Row], *, mode: str, now: datetime | None = None) -> dict:
    """新しい観測と、値が変わった観測だけを足す。既存の行は書き換えない。"""
    if mode not in ("live", "manual"):
        raise ValueError(f"mode: {mode!r}")
    at = (now or datetime.now(UTC)).astimezone(UTC)
    last: dict[tuple[str, str], tuple[float, int]] = {}
    for r in _rows(out_dir):
        k = (r["series"], r["effective_date"])
        if k not in last or r["rev"] > last[k][1]:
            last[k] = (r["value"], r["rev"])
    new = revised = same = 0
    lines = []
    for r in rows:
        if r.effective_date > at.date().isoformat():
            raise ValueError(f"{r.series}: 未来の日付 {r.effective_date}")
        k = (r.series, r.effective_date)
        prev = last.get(k)
        if prev and prev[0] == r.value:
            same += 1
            continue
        rev = prev[1] + 1 if prev else 0
        new, revised = new + (prev is None), revised + (prev is not None)
        last[k] = (r.value, rev)
        lines.append(json.dumps({"schema": SCHEMA, "series": r.series, "effective_date": r.effective_date,
                                 "value": r.value, "published_at": r.published_at,
                                 "available_at": at.isoformat(timespec="seconds"), "rev": rev, "mode": mode},
                                ensure_ascii=False))
    if lines:
        out_dir.mkdir(parents=True, exist_ok=True)
        with (out_dir / f"pebbles-{at:%Y-%m}.jsonl").open("a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    return {"new": new, "revised": revised, "unchanged": same}


def panel(out_dir: Path, *, as_of: datetime | None = None) -> pd.DataFrame:
    """日付 × 系列。as_of を渡すと、その時刻までに手元にあった版だけで組む。欠損は NaN。"""
    best: dict[tuple[str, str], dict] = {}
    for r in _rows(out_dir):
        if as_of is not None and datetime.fromisoformat(r["available_at"]) > as_of:
            continue
        k = (r["series"], r["effective_date"])
        if k not in best or r["rev"] > best[k]["rev"]:
            best[k] = r
    if not best:
        return pd.DataFrame()
    df = pd.DataFrame([(d, s, r["value"]) for (s, d), r in best.items()], columns=["date", "series", "value"])
    wide = df.pivot(index="date", columns="series", values="value")
    wide.index = pd.to_datetime(wide.index)
    return wide.reindex(pd.date_range(wide.index.min(), wide.index.max(), freq="D")).sort_index(axis=1)
