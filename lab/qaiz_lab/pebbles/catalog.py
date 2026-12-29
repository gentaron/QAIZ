"""石ころ台帳: 系列の定義と、応答の読み方。

ここに書いてある応答の形は 2026-12-29 に実物で確かめたものだけ
(test/fixtures/pebbles/ に抜粋がある)。確かめていないデータ源は足さない。
"""

from __future__ import annotations

import csv
import io
import json
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import partial
from math import cos, pi

#: USGS の地震カタログは 1 回の応答がこの件数で打ち切られる
FDSN_LIMIT = 20_000
#: USGS Water Data API に渡す 1 ページの上限
WATER_LIMIT = 10_000


class ShapeError(ValueError):
    """応答の形が、実測して確かめたものと違う。黙って空にしない。"""


@dataclass(frozen=True)
class Row:
    series: str
    effective_date: str          # YYYY-MM-DD。いつ時点の事実か
    value: float
    published_at: str | None = None  # 出所が書いた更新時刻。無ければ None (推測しない)


@dataclass(frozen=True)
class Series:
    id: str
    label: str
    unit: str
    measures: str
    does_not_measure: str
    place: str
    #: 裾の重い量 (流量・件数) は log1p してから比べる
    log: bool = False


@dataclass(frozen=True)
class Feed:
    id: str
    source: str                  # configs/data_rights.json の id
    series: tuple[Series, ...]
    urls: Callable[[date, date], list[str]]
    parse: Callable[[bytes, date, date], list[Row]]
    #: 過去に遡れるか。False の系列は、今日から貯めないと永久に手に入らない
    backfill: bool = True
    #: 「いまの状態」しか返さない入口。effective_date は取った日になる
    snapshot: bool = False
    #: 毎回取り直す日数。掲載の遅れと、後から届く訂正より長くする
    live_days: int = 14
    notes: str = ""


def _days(start: date, end: date) -> list[str]:
    return [(start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1)]


def _num(x: object) -> float | None:
    """数に読めないものは None (0 にしない)。"""
    if x is None or (isinstance(x, str) and not x.strip()):
        return None
    try:
        v = float(x)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def _csv(body: bytes, need: set[str]) -> list[dict]:
    r = csv.DictReader(io.StringIO(body.decode("utf-8")))
    if not need <= set(r.fieldnames or []):
        raise ShapeError(f"列が足りない: {sorted(need - set(r.fieldnames or []))}")
    return list(r)


# ---------------------------------------------------------------- USGS 地震カタログ (地震でない揺れ)

GROUND = {
    "quarry blast": "ground.quarry_blast",
    "mining explosion": "ground.mining_explosion",
    "explosion": "ground.explosion",
    "ice quake": "ground.ice_quake",
}
BORON = (34.9, 35.2, -117.9, -117.5)  # 米カリフォルニア州ボロン周辺の露天掘り地帯


def _fdsn(query: str, start: date, end: date) -> list[str]:
    """年ごとに分ける。1 回 20,000 件の上限で黙って切れるのを避ける。"""
    out, y = [], start
    while y <= end:
        stop = min(date(y.year, 12, 31), end)
        out.append("https://earthquake.usgs.gov/fdsnws/event/1/query?format=csv"
                   f"&starttime={y}&endtime={stop}T23:59:59.999&limit={FDSN_LIMIT}&{query}")
        y = stop + timedelta(days=1)
    return out


def _events(body: bytes) -> list[dict]:
    rows = _csv(body, {"time", "latitude", "longitude", "updated", "type"})
    if len(rows) >= FDSN_LIMIT:
        raise ShapeError(f"応答が上限 {FDSN_LIMIT} 件に達した。期間を分けないと取りこぼす")
    return rows


def parse_ground(body: bytes, start: date, end: date) -> list[Row]:
    """種類ごとの日別件数。応答が返った期間の「0 件の日」は、欠損ではなく本物の 0。"""
    n: Counter[tuple[str, str]] = Counter()
    for e in _events(body):
        kind = e["type"].lower()  # 実データに "Ice Quake" と "ice quake" が混在する
        if kind not in GROUND:
            raise ShapeError(f"頼んでいない種類が来た: {e['type']!r}")
        d = e["time"][:10]
        n[GROUND[kind], d] += 1
        if kind == "quarry blast":
            lat, lon = _num(e["latitude"]), _num(e["longitude"])
            if lat is not None and lon is not None and BORON[0] <= lat <= BORON[1] and BORON[2] <= lon <= BORON[3]:
                n["ground.boron_blast", d] += 1
    return [Row(s, d, float(n[s, d])) for s in (*GROUND.values(), "ground.boron_blast") for d in _days(start, end)]


def parse_quakes(body: bytes, start: date, end: date) -> list[Row]:
    n = Counter(e["time"][:10] for e in _events(body))
    return [Row("ground.quake_m45", d, float(n[d])) for d in _days(start, end)]


# ---------------------------------------------------------------- USGS 水

def _water_urls(site: str, codes: tuple[str, ...], start: date, end: date) -> list[str]:
    return ["https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items?f=csv&skipGeometry=true"
            f"&limit={WATER_LIMIT}&monitoring_location_id=USGS-{site}&parameter_code={c}"
            f"&statistic_id=00003&time={start}/{end}" for c in codes]


def parse_water(names: dict[str, str], body: bytes, start: date, end: date) -> list[Row]:
    rows = _csv(body, {"time", "value", "parameter_code", "statistic_id", "last_modified", "time_series_id"})
    if len(rows) >= WATER_LIMIT:
        raise ShapeError("1 ページに収まっていない")
    # 同じ項目に複数のセンサーがあると、どれを採ったか分からなくなる。行数の多い 1 本に固定する
    per = Counter((r["parameter_code"], r["time_series_id"]) for r in rows)
    keep = {}
    for (code, ts), k in sorted(per.items(), key=lambda x: (-x[1], x[0])):
        keep.setdefault(code, (ts, k))
    out = []
    for r in rows:
        code, v = r["parameter_code"], _num(r["value"])
        if r["statistic_id"] != "00003" or code not in names:
            raise ShapeError(f"頼んでいない項目が来た: {code}/{r['statistic_id']}")
        d = r["time"][:10]
        if v is None or keep[code][0] != r["time_series_id"] or not start.isoformat() <= d <= end.isoformat():
            continue
        out.append(Row(names[code], d, v, r["last_modified"].replace(" ", "T") or None))
    return out


def _water(site: str, place: str, names: dict[str, Series], notes: str = "") -> Feed:
    return Feed(f"usgs-water-{site}", "usgs-water", tuple(names.values()),
                partial(_water_urls, site, tuple(names)),
                partial(parse_water, {c: s.id for c, s in names.items()}), notes=notes or place)


# ---------------------------------------------------------------- NOAA GHCN-Daily (S3)

#: 要素 → 元の値に掛ける係数 (readme.txt: 気温は 0.1℃、風は 0.1 m/s、降水は 0.1 mm、積雪は mm)
GHCN_SCALE = {"TMAX": 0.1, "TMIN": 0.1, "AWND": 0.1, "PRCP": 0.1, "SNWD": 1.0}


def parse_ghcn(names: dict[str, str], body: bytes, start: date, end: date) -> list[Row]:
    out = []
    for r in _csv(body, {"ID", "DATE", "ELEMENT", "DATA_VALUE", "Q_FLAG"}):
        el, d = r["ELEMENT"], r["DATE"]
        if el not in names or r["Q_FLAG"]:  # 品質検査に落ちた値は使わない
            continue
        iso, v = f"{d[:4]}-{d[4:6]}-{d[6:]}", _num(r["DATA_VALUE"])
        if v is None or v == -9999 or not start.isoformat() <= iso <= end.isoformat():
            continue
        out.append(Row(names[el], iso, round(v * GHCN_SCALE[el], 4)))
    return out


def _ghcn(station: str, names: dict[str, Series]) -> Feed:
    url = f"https://noaa-ghcn-pds.s3.amazonaws.com/csv/by_station/{station}.csv"
    return Feed(f"ghcn-{station}", "noaa-ghcn-daily", tuple(names.values()), lambda a, b: [url],
                partial(parse_ghcn, {e: s.id for e, s in names.items()}),
                # 実測 (2026-12-29): 気温は約 2 週間、山頂の風は約 3 か月遅れて載る
                live_days=150, notes="観測所の全期間が 1 ファイル")


# ---------------------------------------------------------------- NOAA SWPC (遡れない = 貯める価値がある)

def _json_list(body: bytes, need: set[str]) -> list[dict]:
    d = json.loads(body)
    if not isinstance(d, list) or not d or not need <= set(d[0]):
        raise ShapeError(f"想定した配列ではない (要る列: {sorted(need)})")
    return d


def parse_f107(body: bytes, start: date, end: date) -> list[Row]:
    """太陽電波。1 日 3 回の測定のうち、公式の日値とされる正午 (Noon) だけを採る。"""
    return [Row("sky.solar_radio", r["time_tag"][:10], v) for r in _json_list(body, {"time_tag", "flux", "reporting_schedule"})
            if r["reporting_schedule"] == "Noon" and (v := _num(r["flux"])) is not None
            and start.isoformat() <= r["time_tag"][:10] <= end.isoformat()]


def parse_flares(body: bytes, start: date, end: date) -> list[Row]:
    """7 日ぶんの一覧。最初の日は途中から始まるので捨てる。残りの 0 件の日は本物の 0。"""
    rows = _json_list(body, {"begin_time", "max_class"})
    n = Counter(r["begin_time"][:10] for r in rows)
    first = date.fromisoformat(min(n)) + timedelta(days=1)
    return [Row("sky.solar_flares", d, float(n[d])) for d in _days(max(first, start), end)]


SWPC = "https://services.swpc.noaa.gov"

# ---------------------------------------------------------------- 空・海・大地・街 (2026-12-29 に実物を確認)

#: 火球は掲載が何週間も遅れる。毎回この日数ぶん遡って、後から載ったものを拾う
FIREBALL_BACK = 400


def _fireball_start(start: date, end: date) -> date:
    return min(start, end - timedelta(days=FIREBALL_BACK))


def parse_fireball(body: bytes, start: date, end: date) -> list[Row]:
    """火球の日別件数。最後に載った日より後は「0 件」か「まだ載っていない」か区別できないので出さない。"""
    d = json.loads(body)
    if not isinstance(d, dict) or "date" not in d.get("fields", []) or not d.get("data"):
        raise ShapeError("火球の一覧ではない")
    if int(d["count"]) != len(d["data"]):
        raise ShapeError("件数と中身が合わない")
    i = d["fields"].index("date")
    n = Counter(r[i][:10] for r in d["data"])
    last = min(date.fromisoformat(max(n)), end)
    return [Row("sky.fireballs", x, float(n[x])) for x in _days(_fireball_start(start, end), last)]


def parse_buoy(body: bytes, start: date, end: date) -> list[Row]:
    """有義波高の日平均 (世界時)。18 時間ぶん以上そろった日だけ。"""
    lines = body.decode("latin-1").splitlines()
    head = lines[0].lstrip("#").split() if lines else []
    if head[:5] != ["YY", "MM", "DD", "hh", "mm"] or "WVHT" not in head or lines[1].split()[head.index("WVHT")] != "m":
        raise ShapeError("ブイの表の見出しが違う")
    k, by = head.index("WVHT"), {}
    for ln in lines[2:]:
        p = ln.split()
        if len(p) == len(head) and (v := _num(p[k])) is not None:  # 欠測は "MM"
            by.setdefault(f"{p[0]}-{p[1]}-{p[2]}", {}).setdefault(p[3], []).append(v)
    return [Row("sea.monterey_waves", d, round(sum(x for h in hs.values() for x in h) / sum(map(len, hs.values())), 4))
            for d, hs in sorted(by.items()) if len(hs) >= 18 and start.isoformat() <= d <= end.isoformat()]


COOPS = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"


def _tide_urls(start: date, end: date) -> list[str]:
    """6 分ごとの速報値。1 回の要求を 30 日に収める。"""
    out, a = [], start
    while a <= end:
        b = min(a + timedelta(days=29), end)
        out.append(f"{COOPS}?product=water_level&station=8518750&begin_date={a:%Y%m%d}&end_date={b:%Y%m%d}"
                   "&datum=MLLW&time_zone=gmt&units=metric&format=json")
        a = b + timedelta(days=1)
    return out


def parse_tide(body: bytes, start: date, end: date) -> list[Row]:
    """水位の日平均 (世界時)。240 点のうち 216 点以上そろった日だけ。"""
    d = json.loads(body)
    if d.get("metadata", {}).get("id") != "8518750" or not d.get("data"):
        raise ShapeError(f"水位の応答ではない: {str(d)[:120]}")
    by: dict[str, list[float]] = {}
    for r in d["data"]:
        if (v := _num(r["v"])) is not None:
            by.setdefault(r["t"][:10], []).append(v)
    return [Row("sea.newyork_level", x, round(sum(v) / len(v), 4)) for x, v in sorted(by.items())
            if len(v) >= 216 and start.isoformat() <= x <= end.isoformat()]


def parse_co2(body: bytes, start: date, end: date) -> list[Row]:
    """年, 月, 日, 小数の年, ppm。測れなかった日は行そのものが無い。"""
    out, seen = [], 0
    for ln in body.decode("utf-8").splitlines():
        if not ln.strip() or ln.startswith("#"):
            continue
        p = ln.split(",")
        if len(p) != 5 or not 300 < (_num(p[4]) or 0) < 600:
            raise ShapeError(f"CO₂ の行が違う: {ln[:60]!r}")
        seen += 1
        d = date(int(p[0]), int(p[1]), int(p[2]))
        if start <= d <= end:
            out.append(Row("air.co2_maunaloa", d.isoformat(), float(p[4])))
    if not seen:
        raise ShapeError("CO₂ の行が 1 つも無い")
    return out


def parse_volcano(body: bytes, start: date, end: date) -> list[Row]:
    rows = _json_list(body, {"vnum", "color_code", "alert_level"})
    if any(r["color_code"] not in {"YELLOW", "ORANGE", "RED"} for r in rows):
        raise ShapeError("知らない警戒の色が来た")
    return [Row("ground.volcanoes_elevated", end.isoformat(), float(len({r["vnum"] for r in rows})))]


def parse_alerts(body: bytes, start: date, end: date) -> list[Row]:
    d = json.loads(body)
    if type(d.get("total")) is not int or not {"land", "marine"} <= set(d):
        raise ShapeError("気象警報の件数ではない")
    return [Row("air.us_alerts", end.isoformat(), float(d["total"]))]


def parse_shortages(body: bytes, start: date, end: date) -> list[Row]:
    """件数の付く日は、取った日ではなく出所が書いた更新日。"""
    d = json.loads(body)
    n = {r["term"]: r["count"] for r in d.get("results", [])}
    day = d.get("meta", {}).get("last_updated")
    if "Current" not in n or not day:
        raise ShapeError("薬の供給不足の集計ではない")
    return [Row("town.drug_shortages", date.fromisoformat(day).isoformat(), float(n["Current"]))]


# ---------------------------------------------------------------- 月 (自前の計算。外部データなし)

SYNODIC = 29.530588853
NEW_MOON = datetime(2000, 1, 6, 18, 14, tzinfo=UTC)


def moon_age_fraction(d: date) -> float:
    """平均朔望月による月の満ち欠け (0 = 新月, 1 = 満月)。最大で半日ほどずれる近似。"""
    t = datetime(d.year, d.month, d.day, 12, tzinfo=UTC)
    phase = ((t - NEW_MOON).total_seconds() / 86400 / SYNODIC) % 1
    return round((1 - cos(2 * pi * phase)) / 2, 4)


MOON = Series("sky.moon", "月の満ち欠け", "0〜1", "月の照らされている割合 (自前の計算)",
              "月までの距離・潮位", "どこでも")

# ---------------------------------------------------------------- 台帳

_COUNT = "件/日"
_ANTHRO = "測定網の密度と分析者の分類に左右される。検出されない小さな発破は数えられない"

FEEDS: tuple[Feed, ...] = (
    Feed("usgs-nonquakes", "usgs-earthquakes", (
        Series("ground.quarry_blast", "採石場の発破", _COUNT, "地震計が拾い、採石場の発破と分類された揺れ", _ANTHRO + "。採れた石の量ではない", "主に米国西部", True),
        Series("ground.mining_explosion", "鉱山の爆発", _COUNT, "地震計が拾い、鉱山の爆発と分類された揺れ", _ANTHRO + "。採掘量ではない", "主に米国の内陸", True),
        Series("ground.explosion", "分類されない爆発", _COUNT, "地震計が拾った、種類を特定していない爆発", _ANTHRO, "主に米国", True),
        Series("ground.ice_quake", "氷河の軋み", _COUNT, "氷の割れ・崩落による揺れ (ice quake)", "氷の量。測点の近くの氷河だけが見える", "主にアラスカ", True),
        Series("ground.boron_blast", "ホウ素の鉱床の発破", _COUNT, "米カリフォルニア州ボロン周辺 (緯度経度の枠内) の発破", "どの会社の作業か。採掘量", "米カリフォルニア州ボロン", True),
    ), lambda a, b: _fdsn("eventtype=quarry%20blast,mining%20explosion,explosion,ice%20quake", a, b), parse_ground,
        live_days=150, notes="速報から数日〜数か月かけて分類し直される。改訂は別の行で残す"),
    Feed("usgs-quakes", "usgs-earthquakes", (
        Series("ground.quake_m45", "世界の地震 M4.5+", _COUNT, "世界で起きた M4.5 以上の地震の数", "揺れの強さ・被害", "世界", True),
    ), lambda a, b: _fdsn("eventtype=earthquake&minmagnitude=4.5", a, b), parse_quakes),
    _water("07374000", "ミシシッピ川 バトンルージュ", {
        "63680": Series("water.batonrouge_turbidity", "ミシシッピ河口の濁り", "FNU", "水の濁度の日平均", "何が濁らせているか", "米バトンルージュ", True),
        "00095": Series("water.batonrouge_conductance", "ミシシッピ河口の電気の通しやすさ", "µS/cm", "水に溶けたイオンの多さ (25℃換算)", "どの物質か", "米バトンルージュ"),
        "99133": Series("water.batonrouge_nitrate", "ミシシッピ河口の硝酸", "mg/L", "硝酸・亜硝酸 (窒素換算)", "肥料由来かどうか", "米バトンルージュ"),
    }),
    _water("07032000", "ミシシッピ川 メンフィス", {
        "00060": Series("water.memphis_flow", "ミシシッピ中流の流量", "ft³/s", "川の流量の日平均", "はしけの隻数", "米メンフィス", True),
    }),
    _water("09380000", "コロラド川 リーズフェリー", {
        "00060": Series("water.leesferry_flow", "巨大ダム直下の放流", "ft³/s", "グレンキャニオン・ダムのすぐ下流の流量", "発電量そのもの", "米リーズフェリー", True),
        "00010": Series("water.leesferry_temp", "巨大ダム直下の水温", "℃", "ダムの深い所から出てくる水の温度", "気温", "米リーズフェリー"),
    }),
    _water("14105700", "コロンビア川 ザ・ダレス", {
        "00060": Series("water.dalles_flow", "北西部の水力地帯の流量", "ft³/s", "コロンビア川の流量の日平均", "発電量そのもの", "米ザ・ダレス", True),
    }),
    _water("06037500", "マディソン川 イエローストーン", {
        "00010": Series("water.yellowstone_temp", "イエローストーンの川の水温", "℃", "間欠泉地帯を流れてきた川の水温", "地熱だけの寄与 (気温も効く)", "米イエローストーン"),
    }),
    _water("01646500", "ポトマック川 リトルフォールズ", {
        "00300": Series("water.potomac_oxygen", "首都の川の酸素", "mg/L", "水に溶けた酸素の日平均", "魚の数", "米ワシントン近郊"),
        "63680": Series("water.potomac_turbidity", "首都の川の濁り", "FNU", "水の濁度の日平均", "何が濁らせているか", "米ワシントン近郊", True),
    }),
    _water("10010000", "グレートソルト湖", {
        "62614": Series("water.saltlake_level", "グレートソルト湖の水位", "ft", "塩湖の水面の標高", "水量 (岸の形による)", "米ユタ州"),
    }),
    _ghcn("USC00042319", {"TMAX": Series("air.deathvalley_tmax", "デスバレーの最高気温", "℃", "観測所の日最高気温", "周辺の都市の気温", "米デスバレー")}),
    _ghcn("USW00014755", {
        "AWND": Series("air.mtwashington_wind", "ワシントン山頂の風", "m/s", "山頂の日平均風速", "平地の風", "米ワシントン山", True),
        "TMIN": Series("air.mtwashington_tmin", "ワシントン山頂の最低気温", "℃", "山頂の日最低気温", "平地の気温", "米ワシントン山")}),
    _ghcn("USW00026411", {
        "TMAX": Series("air.fairbanks_tmax", "フェアバンクスの最高気温", "℃", "アラスカ内陸の日最高気温", "海沿いの氷河の気温", "米フェアバンクス"),
        "SNWD": Series("air.fairbanks_snow", "フェアバンクスの積雪", "mm", "積もっている雪の深さ", "降った量", "米フェアバンクス", True)}),
    Feed("swpc-f107", "noaa-swpc", (
        Series("sky.solar_radio", "太陽の電波", "sfu", "波長 10.7cm の太陽電波 (正午の測定)", "地上の障害", "太陽"),
    ), lambda a, b: [f"{SWPC}/json/f107_cm_flux.json"], parse_f107, backfill=False,
        notes="この入口は直近の約 40 日だけ"),
    Feed("swpc-flares", "noaa-swpc", (
        Series("sky.solar_flares", "太陽フレア", _COUNT, "静止衛星の X 線で検出したフレアの数", "強さ・通信障害", "太陽", True),
    ), lambda a, b: [f"{SWPC}/json/goes/primary/xray-flares-7-day.json"], parse_flares, backfill=False,
        notes="この入口は直近 7 日だけ。消える前に貯める"),
    Feed("jpl-fireball", "nasa-jpl-fireball", (
        Series("sky.fireballs", "宇宙から落ちてきた石", _COUNT, "大気に突入して強く光った火球の数", "小さな流れ星。掲載されなかったもの", "世界", True),
    ), lambda a, b: [f"https://ssd-api.jpl.nasa.gov/fireball.api?date-min={_fireball_start(a, b)}"], parse_fireball,
        notes="掲載が何週間も遅れる"),
    Feed("ndbc-46042", "noaa-ndbc", (
        Series("sea.monterey_waves", "太平洋の沖の波", "m", "モントレー沖のブイの波の高さ (有義波高) の日平均", "岸に届く波", "米カリフォルニア沖", True),
    ), lambda a, b: ["https://www.ndbc.noaa.gov/data/realtime2/46042.txt"], parse_buoy, backfill=False,
        notes="この入口は直近の約 45 日だけ"),
    Feed("coops-8518750", "noaa-coops", (
        Series("sea.newyork_level", "ニューヨークの港の水位", "m", "マンハッタン南端の水位の日平均 (満ち引きはほぼ均される)", "高潮の最大値", "米ニューヨーク"),
    ), _tide_urls, parse_tide, notes="速報値。確定値で直されることがある"),
    Feed("gml-co2", "noaa-gml", (
        Series("air.co2_maunaloa", "マウナロア山の CO₂", "ppm", "太平洋の真ん中の空気に含まれる CO₂ の日平均", "どこから出たか", "ハワイ"),
    ), lambda a, b: ["https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_daily_mlo.csv"], parse_co2,
        live_days=150, notes="直近数か月は速報値。2022-12〜2023-07 は噴火のため近くのマウナケアで測定"),
    Feed("usgs-volcano", "usgs-volcano", (
        Series("ground.volcanoes_elevated", "目を覚ましている火山", "山", "米国の観測所が、平常より警戒を上げている火山の数", "噴火の大きさ。米国の観測所が受け持たない火山", "米国と周辺"),
    ), lambda a, b: ["https://volcanoes.usgs.gov/hans-public/api/volcano/getElevatedVolcanoes"], parse_volcano,
        backfill=False, snapshot=True, notes="いまの状態だけ"),
    Feed("nws-alerts", "noaa-nws", (
        Series("air.us_alerts", "発令中の気象警報", "件", "取った時点で米国に出ている警報・注意報の数", "被害。1 日の合計", "米国", True),
    ), lambda a, b: ["https://api.weather.gov/alerts/active/count"], parse_alerts,
        backfill=False, snapshot=True, notes="取った時刻の一瞬の値。時刻がずれると値もずれる"),
    Feed("openfda-shortages", "openfda", (
        Series("town.drug_shortages", "足りない薬", "件", "米国で供給不足と届け出られている薬の届出の数", "薬の種類の数 (同じ薬に複数の届出がある)。患者への影響", "米国"),
    ), lambda a, b: ["https://api.fda.gov/drug/shortages.json?count=status"], parse_shortages,
        backfill=False, snapshot=True, notes="いまの集計だけ"),
)


def all_series() -> dict[str, Series]:
    out = {s.id: s for f in FEEDS for s in f.series}
    out[MOON.id] = MOON
    return out


def source_of(series_id: str) -> str:
    for f in FEEDS:
        if any(s.id == series_id for s in f.series):
            return f.id
    return "own"
