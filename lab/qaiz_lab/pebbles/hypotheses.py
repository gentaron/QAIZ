"""AI をデータサイエンティストとして使う口。AI は仮説を出すだけで、判定は機械がする。

LLM の API は呼ばない (無料の原則)。brief() が書く 1 枚の依頼文を、手元の任意の AI に渡し、
返ってきた JSON を check() で検査して、judge() が「AI に見せていない期間」だけで判定する。
依頼文には系列の定義しか書かない。相関や確認期間の数字を見せると、答えを見てから仮説を書ける。
"""

from __future__ import annotations

import json
import re

import pandas as pd

from . import relate
from .catalog import all_series

SCHEMA = "qaiz.pebble-hypotheses/1"
#: 2025-01-29 以降の確認期間は、この日に開けて見た。これより後に書かれた仮説には使えない
OPENED = "2026-12-29"
FIELDS = {"id", "a", "b", "lag", "sign", "why", "ambiguity"}


def brief(series: list[str]) -> str:
    spec = all_series()
    lines = [f"- `{s}` {spec[s].label} ({spec[s].unit}・{spec[s].place}): {spec[s].measures}。測っていないもの: {spec[s].does_not_measure}"
             for s in series]
    return "\n".join([
        "# 石ころの関係を推理する", "",
        "次の日次系列のあいだにありそうな関係を、最大 10 本提案する。相関の数字は渡さない。",
        "季節・曜日・28 日より遅い動きは取り除いてから検定する。判定には、登録日より後に貯まったデータだけを使う。", "",
        "- 仕組みを 1 文で書けないものは出さない",
        "- 逆の符号になりうる理由 (ambiguity) を必ず書く",
        f"- lag は「a の何日後の b か」(0〜{relate.MAX_LAG})。sign は 1 か -1",
        "- 少なくとも 1 本は「成り立たないはず」の対照にする", "",
        "## 系列", "", *lines, "", "## 返す形 (JSON だけ)", "",
        json.dumps({"schema": SCHEMA, "registered_at": "YYYY-MM-DD", "proposed_by": "モデル名",
                    "hypotheses": [{"id": "X01", "a": "…", "b": "…", "lag": 0, "sign": 1, "why": "…", "ambiguity": "…"}]},
                   ensure_ascii=False, indent=1), ""])


def check(doc: dict) -> list[dict]:
    """AI の返事をそのまま信じない。存在しない系列・範囲外・重複で止める。"""
    if doc.get("schema") != SCHEMA or not doc.get("proposed_by"):
        raise ValueError("schema / proposed_by が要る")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(doc.get("registered_at"))):
        raise ValueError("registered_at は YYYY-MM-DD")
    hs, known, seen = doc["hypotheses"], all_series(), set()
    for h in hs:
        if set(h) != FIELDS:
            raise ValueError(f"{h.get('id')}: 項目が違う {sorted(set(h) ^ FIELDS)}")
        if h["a"] not in known or h["b"] not in known or h["a"] == h["b"]:
            raise ValueError(f"{h['id']}: 台帳に無い系列、または同じ系列どうし")
        if type(h["lag"]) is not int or not 0 <= h["lag"] <= relate.MAX_LAG or h["sign"] not in (1, -1):
            raise ValueError(f"{h['id']}: lag / sign が範囲外")
        if not str(h["why"]).strip() or not str(h["ambiguity"]).strip():
            raise ValueError(f"{h['id']}: why と ambiguity は必須")
        if h["id"] in seen:
            raise ValueError(f"{h['id']}: id が重複")
        seen.add(h["id"])
    return hs


def judge(doc: dict, panel: pd.DataFrame) -> list[dict]:
    """確認期間だけで判定する。本数ぶん厳しくする (ボンフェローニ)。

    確認期間を開けた日より後に登録された仮説は、登録日の翌日からのデータだけで判定する。
    貯まるまで (約 200 日) は「データ不足」のまま。答えを見てから書いた仮説を通さないため。
    """
    hs = check(doc)
    res = relate.residuals(relate.add_moon(panel)).loc[relate.CONFIRM_FROM:]
    if doc["registered_at"] > OPENED:
        res = res.loc[pd.Timestamp(doc["registered_at"]) + pd.Timedelta(days=1):]
    out = []
    for h in hs:
        r, p = (relate.fixed_lag_test(res, h["a"], h["b"], h["lag"], h["sign"])
                if h["a"] in res and h["b"] in res else (None, None))
        verdict = "データ不足" if p is None else "残った" if p * len(hs) < relate.ALPHA else "落ちた"
        out.append({**h, "rho": r, "p": p, "verdict": verdict})
    return out
