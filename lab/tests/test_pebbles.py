"""石ころ層。正常系より、わざと壊したデータで止まること・偽の関係を通さないことを確かめる。"""

import copy
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from qaiz_lab import rights
from qaiz_lab.pebbles import catalog, collect, hypotheses, map3d, relate, store
from qaiz_lab.pebbles.catalog import FEEDS, Row, ShapeError

ROOT = Path(__file__).resolve().parents[2]
FX = ROOT / "test" / "fixtures" / "pebbles"
NOW = datetime(2026, 12, 29, 5, tzinfo=UTC)
feed = {f.id: f for f in FEEDS}


def cleared(*ids: str) -> dict:
    """指定した出所だけが、取得だけ許された台帳。実際の台帳の許諾に左右されない。"""
    reg = copy.deepcopy(rights.load_registry())
    for s in reg["sources"]:
        s.update(licenseStatus="unverified", commercialUse="unknown", redistribution="unknown")
        if s["id"] in ids:
            s.update(licenseStatus="cleared", automatedAccess="allowed", reviewer="owner",
                     reviewedAt="2026-12-29", evidence=["テスト用"])
    return reg


# ---------------------------------------------------------------- 応答の読み方 (実物の抜粋)

def test_ground_counts_real_zero_days_and_case_variants():
    rows = catalog.parse_ground((FX / "nonquakes.csv").read_bytes(), date(2026, 12, 22), date(2026, 12, 24))
    v = {(r.series, r.effective_date): r.value for r in rows}
    assert len(rows) == 5 * 3
    assert v["ground.quarry_blast", "2026-12-24"] == 0.0, "応答が覆う日の 0 件は本物の 0"
    assert v["ground.quarry_blast", "2026-12-23"] > 0 and v["ground.boron_blast", "2026-12-23"] >= 1
    rows = catalog.parse_ground((FX / "nonquakes_case.csv").read_bytes(), date(2021, 4, 25), date(2021, 4, 25))
    assert {r.series: r.value for r in rows}["ground.ice_quake"] == 1.0


def test_shape_changes_stop_instead_of_becoming_zero():
    d = date(2026, 12, 23)
    with pytest.raises(ShapeError):
        catalog.parse_ground(b"", d, d)  # 空の応答を「0 件の日」にしない
    with pytest.raises(ShapeError):
        catalog.parse_ground((FX / "nonquakes.csv").read_bytes().replace(b",quarry blast,", b",wedding,"), d, d)
    with pytest.raises(ShapeError):
        catalog.parse_f107(b"[]", d, d)
    head, row = (FX / "quakes.csv").read_text().splitlines()[:2]
    with pytest.raises(ShapeError, match="上限"):
        catalog.parse_quakes("\n".join([head] + [row] * catalog.FDSN_LIMIT).encode(), d, d)


def test_water_missing_value_is_not_zero():
    f = feed["usgs-water-09380000"]
    body = (FX / "water_daily.csv").read_text()
    rows = f.parse(body.encode(), date(2026, 10, 1), date(2026, 12, 28))
    assert len(rows) == 6 and rows[0].series == "water.leesferry_flow" and rows[0].published_at.startswith("2026-12-22T")
    gone = f.parse(body.replace(",6870,", ",,").encode(), date(2026, 10, 1), date(2026, 12, 28))
    assert len(gone) == 5


def test_ghcn_scale_and_quality_flag():
    rows = feed["ghcn-USW00014755"].parse((FX / "ghcn_station.csv").read_bytes(), date(1940, 1, 1), date(2026, 12, 28))
    v = {r.effective_date: r.value for r in rows}
    assert v["2026-12-01"] == -14.4, "0.1℃ 単位"
    assert "1949-04-09" not in v, "品質検査に落ちた値は使わない"


def test_swpc_drops_partial_days():
    end = date(2026, 12, 28)
    fl = catalog.parse_flares((FX / "flares.json").read_bytes(), date(2026, 12, 1), end)
    assert [r.effective_date for r in fl] == [f"2026-12-{d}" for d in range(23, 29)], "途中から始まる初日と、終わっていない今日を除く"
    f107 = catalog.parse_f107((FX / "f107.json").read_bytes(), date(2026, 12, 1), end)
    assert [(r.effective_date, r.value) for r in f107] == [("2026-12-28", 105.0), ("2026-12-27", 103.0)]


def test_fireballs_do_not_call_unpublished_days_zero():
    rows = catalog.parse_fireball((FX / "fireball.json").read_bytes(), date(2026, 8, 1), date(2026, 12, 28))
    v = {r.effective_date: r.value for r in rows}
    assert v["2026-09-11"] == 2.0 and v["2026-09-12"] == 0.0
    assert max(v) == "2026-10-04", "最後に載った日より後は、0 件かどうか分からない"
    with pytest.raises(ShapeError):
        catalog.parse_fireball(b'{"count":"0"}', date(2026, 8, 1), date(2026, 12, 28))


def test_buoy_and_tide_need_a_nearly_full_day():
    a, b = date(2026, 12, 1), date(2026, 12, 29)
    body = (FX / "buoy.txt").read_bytes()
    rows = catalog.parse_buoy(body, a, b)
    assert [r.effective_date for r in rows] == ["2026-12-28"], "4 時間ぶんしか無い 29 日は出さない"
    assert 1 < rows[0].value < 10
    with pytest.raises(ShapeError):
        catalog.parse_buoy(body.replace(b"  WVHT", b"  XXXX", 1), a, b)

    d = json.loads((FX / "tide.json").read_text())
    assert catalog.parse_tide(json.dumps(d).encode(), a, b) == [], "10 点だけでは日平均にしない"
    full = {**d, "data": d["data"] * 24}
    assert [r.effective_date for r in catalog.parse_tide(json.dumps(full).encode(), a, b)] == ["2026-12-28"]
    full["data"] = [{**r, "v": ""} for r in full["data"]]
    assert catalog.parse_tide(json.dumps(full).encode(), a, b) == [], "空の値を 0 にしない"
    with pytest.raises(ShapeError):
        catalog.parse_tide(b'{"error": {"message": "No data was found."}}', a, b)


def test_co2_absent_day_stays_absent():
    body = (FX / "co2.csv").read_bytes()
    v = {r.effective_date: r.value for r in catalog.parse_co2(body, date(2026, 12, 20), date(2026, 12, 28))}
    assert v["2026-12-27"] == 431.31 and "2026-12-28" not in v
    with pytest.raises(ShapeError):
        catalog.parse_co2(body.replace(b"431.31", b"-999.99"), date(2026, 12, 20), date(2026, 12, 28))


def test_snapshots_are_dated_the_day_they_were_taken(tmp_path):
    names = {"volcanoes": "volcano.json", "weather": "alerts.json", "fda": "shortages.json"}

    def get(url: str) -> bytes:
        return (FX / next(f for k, f in names.items() if k in url)).read_bytes()

    rep = collect.collect(tmp_path, get=get, now=NOW, registry=cleared("usgs-volcano", "noaa-nws", "openfda"), pause=0)
    assert not rep["failed"] and len(rep["collected"]) == 3
    p = store.panel(tmp_path)
    assert p.loc["2026-12-29", "ground.volcanoes_elevated"] == 3 and p.loc["2026-12-29", "air.us_alerts"] == 696
    assert p.loc["2026-12-28", "town.drug_shortages"] == 1112, "出所が書いた更新日"
    assert not any(feed[i["feed"]].snapshot for i in collect.write_manifest(tmp_path, date(2026, 1, 1), date(2026, 2, 1)))
    with pytest.raises(ShapeError):
        catalog.parse_volcano(b"[]", NOW.date(), NOW.date())
    with pytest.raises(ShapeError):
        catalog.parse_alerts(b'{"total": null, "land": 0, "marine": 0}', NOW.date(), NOW.date())


def test_moon():
    assert catalog.moon_age_fraction(date(2000, 1, 6)) < 0.01
    assert catalog.moon_age_fraction(date(2000, 1, 21)) > 0.98


# ---------------------------------------------------------------- 権利の関門

def test_every_feed_is_registered_and_uncleared_hosts_are_never_called(tmp_path):
    a, b = date(2026, 1, 1), date(2026, 1, 5)
    for f in FEEDS:
        src = rights.find(f.source)
        assert src and "pebbles" in src["usedFor"], f.id
        for u in f.urls(a, b):
            collect._check_host(f, u, None)
    called = []
    rep = collect.collect(tmp_path, get=lambda u: called.append(u), now=NOW, pause=0)
    closed = {f.id for f in FEEDS if not rights.allows(rights.find(f.source))}
    assert set(rep["blocked"]) == closed and "jpl-fireball" in closed
    assert not any("jpl.nasa.gov" in u for u in called)
    called.clear()
    rep = collect.collect(tmp_path, get=lambda u: called.append(u), now=NOW, registry=cleared(), pause=0)
    assert called == [] and set(rep["blocked"]) == set(feed) and not list(tmp_path.iterdir())


def test_late_station_data_is_caught_and_silence_is_reported(tmp_path):
    """気温は 2 週間以上遅れて載る。直近 14 日だけを見ると、成功と言いながら永遠に 0 件になる。"""
    body = (FX / "ghcn_station.csv").read_bytes()
    rep = collect.collect(tmp_path, get=lambda u: body, now=NOW, registry=cleared("noaa-ghcn-daily"), pause=0)
    assert rep["collected"]["ghcn-USW00014755"]["new"] > 0 and "2026-12-01" in store.panel(tmp_path).index
    rep = collect.collect(tmp_path, get=lambda u: body, now=NOW + timedelta(days=900), registry=cleared("noaa-ghcn-daily"), pause=0)
    assert "air.mtwashington_tmin" in rep["empty"]


def test_published_archive_carries_attribution(tmp_path):
    collect.collect(tmp_path, get=lambda u: (FX / "shortages.json").read_bytes(), now=NOW, registry=cleared("openfda"), pause=0)
    note = (tmp_path / "ATTRIBUTION.md").read_text(encoding="utf-8")
    assert "Food and Drug Administration" in note and "Geological Survey" not in note, "集めた出所だけを書く"


def test_collects_only_cleared_and_reports_failures(tmp_path):
    seen = []

    def get(url: str) -> bytes:
        seen.append(url)
        if "xray" in url:
            raise OSError("落ちている")
        return (FX / "f107.json").read_bytes()

    rep = collect.collect(tmp_path, get=get, now=NOW, registry=cleared("noaa-swpc"), pause=0)
    assert rep["collected"] == {"swpc-f107": {"new": 2, "revised": 0, "unchanged": 0}}
    assert "OSError" in rep["failed"]["swpc-flares"]
    assert all(u.startswith("https://services.swpc.noaa.gov/") for u in seen)
    rep = collect.collect(tmp_path / "p", use="publish", get=get, now=NOW, registry=cleared("noaa-swpc"), pause=0)
    assert "swpc-f107" in rep["blocked"], "取得の許諾だけでは、公開リポジトリに積まない"


def test_foreign_host_is_refused():
    with pytest.raises(rights.RightsNotClearedError):
        collect._check_host(feed["swpc-f107"], "https://example.com/x", None)
    with pytest.raises(rights.RightsNotClearedError):
        collect._check_host(feed["swpc-f107"], "https://services.swpc.noaa.gov:8443/x", None)


def test_manual_import(tmp_path):
    items = collect.write_manifest(tmp_path, date(2025, 12, 1), date(2026, 12, 28))
    assert sum(i["feed"] == "usgs-quakes" for i in items) == 2, "年で分ける"
    (tmp_path / "swpc-f107--0").write_bytes((FX / "f107.json").read_bytes())
    rep = collect.import_dir(tmp_path, tmp_path / "out", now=NOW)
    assert rep["store"]["new"] == 2 and "usgs-quakes--1" in rep["missing"]


# ---------------------------------------------------------------- 保存 (point-in-time)

def test_revisions_are_kept_and_as_of_never_sees_the_future(tmp_path):
    r = Row("sky.solar_radio", "2026-12-01", 100.0)
    t0, t1 = NOW, NOW + timedelta(days=5)
    assert store.append(tmp_path, [r], mode="live", now=t0)["new"] == 1
    before = next(tmp_path.glob("*.jsonl")).read_text()
    assert store.append(tmp_path, [r], mode="live", now=t1)["unchanged"] == 1
    assert store.append(tmp_path, [Row(r.series, r.effective_date, 120.0)], mode="live", now=t1)["revised"] == 1
    assert next(tmp_path.glob("pebbles-2026-12.jsonl")).read_text() == before, "前の行を書き換えない"
    assert store.panel(tmp_path).iloc[0, 0] == 120.0
    assert store.panel(tmp_path, as_of=t0 + timedelta(days=1)).iloc[0, 0] == 100.0
    assert store.panel(tmp_path, as_of=t0 - timedelta(days=1)).empty, "取る前は知らなかった"
    with pytest.raises(ValueError, match="未来"):
        store.append(tmp_path, [Row("x", "2027-06-01", 1.0)], mode="live", now=t0)


# ---------------------------------------------------------------- 関係の検定

IDX = pd.date_range("2021-01-01", "2026-12-28", freq="D")


def ar(rng: np.random.Generator, phi: float) -> np.ndarray:
    e, x = rng.standard_normal(len(IDX)), np.zeros(len(IDX))
    for i in range(1, len(x)):
        x[i] = phi * x[i - 1] + e[i]
    return x


def world(seed: int = 1) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    season = 5 * np.sin(2 * np.pi * IDX.dayofyear / 365.25)
    work = np.where(IDX.dayofweek < 5, 3.0, 0.0)
    a = ar(rng, .7)
    return pd.DataFrame({
        "lead": a, "follow": np.roll(a, 4) + .7 * rng.standard_normal(len(IDX)),
        # 季節だけ・曜日だけを共有する無関係なペア
        "summer1": season + ar(rng, .8), "summer2": season + ar(rng, .8),
        "work1": work + rng.standard_normal(len(IDX)), "work2": work + rng.standard_normal(len(IDX)),
        "noise": ar(rng, .9)}, index=IDX)


def test_finds_planted_lag_and_ignores_shared_season_and_weekday():
    res = relate.residuals(world())
    edges = relate.confirm(res.loc[relate.CONFIRM_FROM:],
                           relate.discover(res.loc[relate.DISCOVERY[0]:relate.DISCOVERY[1]], perms=100))
    ok = [(e.a, e.b, e.lag) for e in edges if e.confirmed]
    assert ok == [("lead", "follow", 4)]


def test_false_alarm_rate_is_controlled():
    res = relate.residuals(world(3)).loc[relate.DISCOVERY[0]:relate.DISCOVERY[1]]
    # 二項分布 (n=40, p=0.05) で 7 本以上は 0.4% 未満
    assert relate.false_alarm_rate(res, sims=40, perms=60) * 40 < 7


def test_weekday_axis_separates_work_from_nature():
    p = relate.profile(world())
    assert p.loc["work1", "human"] > .5 and p.loc["work1", "human_p"] < .01
    for c in ("lead", "summer1", "noise"):
        assert p.loc[c, "human"] < .02, c


def test_residuals_do_not_use_the_confirmation_period():
    a, b = world(), world()
    b.loc[relate.CONFIRM_FROM:] *= 50
    pd.testing.assert_frame_equal(relate.residuals(a).loc[:relate.DISCOVERY[1]], relate.residuals(b).loc[:relate.DISCOVERY[1]])


def test_gaps_stay_missing():
    w = world()
    w.loc["2022-03-01":"2022-05-01", "lead"] = np.nan
    assert relate.residuals(w).loc["2022-03-01":"2022-05-01", "lead"].isna().all()


# ---------------------------------------------------------------- AI の仮説

def _doc(**kw) -> dict:
    h = {"id": "T1", "a": "water.memphis_flow", "b": "water.batonrouge_turbidity", "lag": 4, "sign": 1, "why": "川", "ambiguity": "逆"}
    return {"schema": hypotheses.SCHEMA, "registered_at": "2026-12-29", "proposed_by": "test", "hypotheses": [{**h, **kw}]}


def test_registered_hypotheses_file_is_valid():
    hypotheses.check(json.loads((ROOT / "research" / "pebbles" / "hypotheses.json").read_text(encoding="utf-8")))


@pytest.mark.parametrize("bad", [{"a": "stock.apple"}, {"lag": 99}, {"lag": True}, {"sign": 0}, {"why": " "}, {"b": "water.memphis_flow"}, {"extra": 1}])
def test_bad_ai_replies_are_rejected(bad):
    with pytest.raises(ValueError):
        hypotheses.check(_doc(**bad))


def test_late_hypotheses_cannot_use_the_opened_period():
    w = world()
    p = pd.DataFrame({"water.memphis_flow": np.exp(w["lead"]), "water.batonrouge_turbidity": np.exp(w["follow"])})
    assert hypotheses.judge(_doc(), p)[0]["verdict"] == "残った"
    assert hypotheses.judge(_doc(sign=-1), p)[0]["verdict"] == "落ちた"
    late = _doc()
    late["registered_at"] = "2026-12-30"
    assert hypotheses.judge(late, p)[0]["verdict"] == "データ不足"


def test_map_escapes_script_and_has_no_external_request():
    rel = {"series": ["sky.moon"], "too_short": {}, "pairs": 0, "max_lag": 14, "discovery": [], "confirm": [], "false_alarm_rate": None,
           "edges": [], "profile": {"sky.moon": {"human": 0.0, "human_p": 1.0, "season": 0.0, "memory": 0.1, "n": 9, "weekday": [0.5] * 7}}}
    html = map3d.render(map3d.payload(rel, [{"why": "</script><script>alert(1)"}], "2026-12-29"))
    assert "</script><script>alert(1)" not in html and html.count("</script>") == 1
    assert "http://" not in html and "https://" not in html
