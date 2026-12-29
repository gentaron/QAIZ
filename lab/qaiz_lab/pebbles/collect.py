"""取得。外へ出る前に権利台帳を確かめる。

2 つの入口がある。

    collect()         自動取得。台帳で許諾された出所だけを取りに行く。止まった出所は理由ごと返す
    write_manifest()  人が手で落とすための URL の一覧を書く (通信しない)
    import_dir()      手で落としたファイルを読む (通信しない)。結果は公開しない
"""

from __future__ import annotations

import json
import time
import urllib.request
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

from .. import rights
from . import store
from .catalog import FEEDS, Feed

MAX_BYTES = 40_000_000


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """許諾したホストの外へ、転送で連れて行かれないようにする。"""

    def redirect_request(self, *a, **k):  # noqa: ANN002, ANN003, ANN201
        return None


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "pebble-collector/1", "Accept": "*/*"})
    with urllib.request.build_opener(_NoRedirect).open(req, timeout=60) as r:
        if r.status == 204:
            raise RuntimeError("中身の無い応答 (204)。0 件と取得失敗を区別できないので使わない")
        body = r.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise RuntimeError(f"応答が {MAX_BYTES} バイトを超えた")
    return body


def _check_host(feed: Feed, url: str, registry: dict | None) -> None:
    src = rights.find(feed.source, registry) or {}
    u = urlsplit(url)
    if u.scheme != "https" or u.hostname not in src.get("hosts", []) or u.port or u.username:
        raise rights.RightsNotClearedError(f"{feed.id}: 台帳に無い接続先 {url}")


def collect(out_dir: Path, *, use: str = "collect", get: Callable[[str], bytes] = _get, now: datetime | None = None,
            registry: dict | None = None, pause: float = 1.0) -> dict:
    """許諾された出所を 1 巡する。1 つの失敗で全体を止めず、失敗は必ず報告に残す。"""
    at = now or datetime.now(UTC)
    end = at.date() - timedelta(days=1)  # 今日はまだ終わっていない。途中の件数を記録しない
    report: dict = {"at": at.isoformat(timespec="seconds"), "collected": {}, "empty": [], "blocked": {}, "failed": {}}
    for feed in FEEDS:
        try:
            rights.require(feed.source, use, registry)
            start = end - timedelta(days=feed.live_days - 1)
            rows = []
            for url in feed.urls(start, end):
                _check_host(feed, url, registry)
                # 「いまの状態」は今日のもの。昨日の値として記録しない
                part = (at.date(), at.date()) if feed.snapshot else _span(url, start, end)
                rows += feed.parse(get(url), *part)
                time.sleep(pause)
            # available_at は「取り終えた時刻」。始めた時刻にすると、早く知っていたことになる
            report["collected"][feed.id] = store.append(out_dir, rows, mode="live", now=now)
            # 取れたのに 1 行も無い系列。掲載の遅れか、出所が止まったか。黙って成功にしない
            report["empty"] += [s.id for s in feed.series if not any(r.series == s.id for r in rows)]
        except rights.RightsNotClearedError as e:
            report["blocked"][feed.id] = str(e)
        except Exception as e:  # noqa: BLE001  1 つの出所の不調で他を止めない。報告には必ず出す
            report["failed"][feed.id] = f"{type(e).__name__}: {e}"
    _attribute(out_dir, {f.source for f in FEEDS if f.id in report["collected"]}, registry)
    return report


def _attribute(out_dir: Path, sources: set[str], registry: dict | None) -> None:
    """出典と、加工済みであることをデータの隣に書く。前に書いた出所は消さない。"""
    if not sources:
        return
    p = out_dir / "ATTRIBUTION.md"
    old = set(p.read_text(encoding="utf-8").splitlines()) if p.exists() else set()
    lines = {f"- {(s := rights.find(i, registry) or {}).get('attribution') or s.get('name')}" for i in sources}
    lines |= {x for x in old if x.startswith("- ")}
    p.write_text("# 出典\n\n日別の件数や日平均に加工した値で、原本ではない。各機関の公式見解・推奨・提携を示すものではない。\n"
                 "米国政府の作成物は米国の著作権の対象外 (17 U.S.C. 403)。速報値を含む。\n\n"
                 + "\n".join(sorted(lines)) + "\n", encoding="utf-8")


def _span(url: str, start: date, end: date) -> tuple[date, date]:
    """期間を分けた URL は、その URL が受け持つ期間だけを 0 件と言える。"""
    q = dict(p.split("=", 1) for p in urlsplit(url).query.split("&") if "=" in p)
    if "begin_date" in q:
        return date.fromisoformat(q["begin_date"]), date.fromisoformat(q["end_date"])
    if "starttime" not in q:
        return start, end
    return date.fromisoformat(q["starttime"][:10]), date.fromisoformat(q["endtime"][:10])


def write_manifest(raw_dir: Path, start: date, end: date) -> list[dict]:
    items = [{"file": f"{f.id}--{i}", "feed": f.id, "url": u, "start": str(start), "end": str(end)}
             for f in FEEDS if not f.snapshot  # いつ落としたか分からなくなるので、手動の対象にしない
             for i, u in enumerate(f.urls(start, end))]
    raw_dir.mkdir(parents=True, exist_ok=True)
    (raw_dir / "manifest.json").write_text(json.dumps(items, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return items


def import_dir(raw_dir: Path, out_dir: Path, *, now: datetime | None = None) -> dict:
    """手で落としたファイルを取り込む。available_at は取り込んだ今。"""
    feeds = {f.id: f for f in FEEDS}
    report: dict = {"imported": {}, "missing": []}
    rows = []
    for it in json.loads((raw_dir / "manifest.json").read_text(encoding="utf-8")):
        p = raw_dir / it["file"]
        if not p.exists():
            report["missing"].append(it["file"])
            continue
        span = _span(it["url"], date.fromisoformat(it["start"]), date.fromisoformat(it["end"]))
        got = feeds[it["feed"]].parse(p.read_bytes(), *span)
        report["imported"][it["file"]] = len(got)
        rows += got
    report["store"] = store.append(out_dir, rows, mode="manual", now=now)
    return report
