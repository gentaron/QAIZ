"""現実世界の観測の「歴史的な正常水準」を作る。

## なぜ要るか

Worker が手元に持つ履歴は約 430 日。それだけで「いつもと比べてどうか」を測ると、
**すでに崩れた状態を正常として学習してしまう**。たとえば通航量が 1 年以上前に半減して
そのまま戻っていない海峡は、前年同期比でも直近 1 年の分布でも「変化なし」に見える。

そこで、公開元が配っている全期間の履歴 (PortWatch は 2019 年〜、NASA POWER は 2015 年〜)
から、**季節ごとの正常水準** を別に作っておく。

    週 w の正常水準 = 各年の「週 w の平均」の、年をまたいだ中央値
    ばらつき        = 同じく年をまたいだ MAD (中央絶対偏差)

中央値と MAD を使うのは、7 年のうち 1〜2 年が異常でも基準が引きずられないため
(平均と標準偏差だと、異常な年そのものが「正常の幅」を広げてしまう)。

## 先読みにならないか

基準は `to` 年までの完了した年だけから作る。その基準と比べてよいのは `to` より後の観測だけ。
基準を作った期間の中の日を、その基準で「異常」と判定してはいけない (自分を含む分布との比較になる)。

## 週の数え方

ISO 週は年によって 52 週と 53 週があり、言語ごとに実装が食い違いやすい。ここでは
`週 = (その年の通日 − 1) // 7` (0〜52) と決め、TypeScript 側 (src/physical/baseline.ts) と
同じ式にしている。
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

#: 週平均を作るのに要る有効日数 (欠測を 0 として数えない)
MIN_DAYS_PER_WEEK = 5
#: 基準として出すのに要る年数。これ未満の週は基準を出さない (= 基準不足)
MIN_YEARS = 3


def week_index(dates: pd.DatetimeIndex) -> np.ndarray:
    return (dates.day_of_year.to_numpy() - 1) // 7


def weekly_baseline(s: pd.Series, first_year: int, last_year: int) -> list[list[float | int] | None]:
    """日次系列 → 週 0..52 の [中央値, MAD, 年数]。年数が足りない週は None。"""
    s = s.dropna()
    s = s[(s.index.year >= first_year) & (s.index.year <= last_year)]
    out: list[list[float | int] | None] = [None] * 53
    if s.empty:
        return out
    df = pd.DataFrame({"v": s.to_numpy(), "y": s.index.year, "w": week_index(pd.DatetimeIndex(s.index))})
    g = df.groupby(["y", "w"])["v"].agg(["mean", "count"])
    g = g[g["count"] >= MIN_DAYS_PER_WEEK]["mean"]
    for w, vals in g.groupby(level="w"):
        x = vals.to_numpy(dtype=float)
        if len(x) < MIN_YEARS:
            continue
        med = float(np.median(x))
        mad = float(np.median(np.abs(x - med)))
        out[int(w)] = [_sig(med), _sig(mad), int(len(x))]
    return out


def _sig(x: float, digits: int = 5) -> float:
    if x == 0 or not np.isfinite(x):
        return 0.0
    return float(f"{x:.{digits}g}")


def sum_series(parts: list[pd.Series]) -> pd.Series:
    """日ごとの合計。**全系列の値が揃った日だけ** (1 本でも欠けた日は作らない)。"""
    df = pd.concat(parts, axis=1)
    return df.dropna(how="any").sum(axis=1)


def ratio_series(a: pd.Series, b: pd.Series) -> pd.Series:
    df = pd.concat([a, b], axis=1, keys=["a", "b"]).dropna()
    df = df[df["b"] > 1e-9]
    return df["a"] / df["b"]


def _pivot(rows: list[dict], id_col: str, value_col: str) -> pd.DataFrame:
    df = pd.DataFrame(rows)
    df["date"] = pd.to_datetime(df["date"])
    if df.duplicated(subset=["date", id_col]).any():
        raise ValueError(f"(date, {id_col}) の重複がある。履歴の取得が二重になっている")
    return df.pivot(index="date", columns=id_col, values=value_col).sort_index()


def build(raw_dir: Path, *, first_year: int, last_year: int) -> dict:
    cat = json.loads((raw_dir / "catalog.json").read_text(encoding="utf-8"))
    series: dict[str, pd.Series] = {}

    # ---- 海峡・運河 ----
    chk = json.loads((raw_dir / "chokepoints.json").read_text(encoding="utf-8"))
    cap = _pivot(chk, "portid", "capacity")
    for m in ("n_total", "n_tanker", "n_container"):
        p = _pivot(chk, "portid", m)
        missing = [c for c in cat["chokepoints"] if c not in p.columns]
        if missing:
            raise ValueError(f"履歴に無い海峡がある: {missing}")
        for c in cat["chokepoints"]:
            series[f"pw.chk.{c}.{m}"] = p[c]
        series[f"pw.chk.all.{m}"] = sum_series([p[c] for c in cat["chokepoints"]])
    total = _pivot(chk, "portid", "n_total")
    series["pw.chk.reroute.cape_over_suez"] = ratio_series(total["chokepoint7"], total["chokepoint1"])

    # ---- 港 (地域ごとの合計) ----
    ports = json.loads((raw_dir / "ports.json").read_text(encoding="utf-8"))
    regions: dict[str, list[str]] = {}
    for p in cat["ports"]:
        regions.setdefault(p["region"], []).append(p["id"])
    for m in ("portcalls", "import", "export"):
        pv = _pivot(ports, "portid", m)
        for region, ids in regions.items():
            series[f"pw.port.{region}.{m}"] = sum_series([pv[i] for i in ids])

    # ---- 日射 ----
    for site in json.loads((raw_dir / "power.json").read_text(encoding="utf-8")):
        fill = site["fill"]

        def to_series(table: dict, fill=fill) -> pd.Series:
            s = pd.Series({pd.Timestamp(k): v for k, v in table.items()}, dtype=float).sort_index()
            return s.where(s != fill)

        allsky = to_series(site["p"]["ALLSKY_SFC_SW_DWN"])
        clr = to_series(site["p"]["CLRSKY_SFC_SW_DWN"])
        series[f"power.{site['id']}.ALLSKY_SFC_SW_DWN"] = allsky
        series[f"power.{site['id']}.clearness"] = ratio_series(allsky, clr)

    out_series = {}
    for sid, s in series.items():
        weeks = weekly_baseline(s, first_year, last_year)
        years = sorted({int(y) for y in s.dropna().index.year if first_year <= y <= last_year})
        out_series[sid] = {"years": [years[0], years[-1]] if years else None, "weeks": weeks}

    # 海峡の「物流上の大きさ」: 基準期間の 1 日あたり積載能力が、28 か所の合計に占める割合。
    # 市場への影響の大きさではない (それは未検証)。同じ「30% 減」でも規模が違うことを示すため。
    capb = cap[(cap.index.year >= first_year) & (cap.index.year <= last_year)].mean()
    share = (capb / capb.sum()).round(4)
    return {
        "_generated_by": "python -m qaiz_lab.cli physical-baseline",
        "_note": "手で編集しない。公開元の全履歴から作り直す (lab/qaiz_lab/physical_baseline.py)。",
        "schema": "qaiz.physical-baseline/1",
        "period": {"first_year": first_year, "last_year": last_year},
        "method": "週 = (通日 − 1) // 7。各年の週平均 (有効 5 日以上) の、年をまたいだ中央値と MAD。"
                  f"年数が {MIN_YEARS} 未満の週は基準を出さない。",
        "use_after": f"{last_year + 1}-01-01",
        "throughput_share": {f"pw.chk.{c}": float(share[c]) for c in cat["chokepoints"]},
        "series": out_series,
    }
