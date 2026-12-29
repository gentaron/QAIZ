"""3D の関係地図を 1 ファイルの HTML に書き出す。外部ライブラリもサーバーも要らない。

軸は見た目のための次元圧縮ではなく、意味のある 3 つの性質 (relate.profile)。

    手前へ  人の気配 (曜日の癖)    自然の系列は奥の壁に貼りつく
    横      季節の強さ
    上      記憶の長さ (7 日前との相関)
"""

from __future__ import annotations

import json
from pathlib import Path

from .catalog import FEEDS, all_series

TEMPLATE = Path(__file__).with_name("map3d.html")
MARK = "/*__DATA__*/null"


def payload(relations: dict, hypotheses: list[dict], generated_at: str) -> dict:
    spec, k = all_series(), len(relations["series"])
    nodes = [{"id": s, "label": spec[s].label, "unit": spec[s].unit, "place": spec[s].place,
              "measures": spec[s].measures, "not": spec[s].does_not_measure,
              **{x: round(p[x], 3) for x in ("human", "season", "memory")}, "p": p["human_p"],
              # 系列の本数ぶん厳しくする。通らないものは「人の気配あり」と呼ばない
              "human_ok": p["human_p"] * k < 0.05, "n": p["n"], "week": [round(v, 3) for v in p["weekday"]]}
             for s, p in relations["profile"].items()]
    return {"generated_at": generated_at, "nodes": nodes, "edges": relations["edges"], "hypotheses": hypotheses,
            "pairs": relations["pairs"], "max_lag": relations["max_lag"], "discovery": relations["discovery"],
            "confirm": relations["confirm"], "false_alarm_rate": relations["false_alarm_rate"],
            # まだ 1 度も取っていない系列も「待っている石」に含める
            "waiting": [s.label for f in FEEDS for s in f.series if s.id not in relations["series"]]}


def render(data: dict) -> str:
    t = TEMPLATE.read_text(encoding="utf-8")
    if t.count(MARK) != 1:
        raise ValueError("テンプレートの差し込み口が 1 か所ではない")
    # </script> や <!-- で文書を抜け出せないようにする
    return t.replace(MARK, json.dumps(data, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c"))
