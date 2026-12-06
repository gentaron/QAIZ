"""データの権利台帳 (configs/data_rights.json) を研究ラボ側で読む。

Worker 側 (src/compliance/rights.ts) と同じ判定をする。所有者が許諾を確認して
確認者・確認日・証拠を記録した出所だけを、その用途で使ってよい。
それ以外は外へ要求を出す前に RightsNotClearedError で止める。
黙って別の取得先にフォールバックしない (CLAUDE.md)。
"""

from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime
from functools import lru_cache
from pathlib import Path

REGISTRY_PATH = Path(__file__).resolve().parents[2] / "configs" / "data_rights.json"
USES = ("collect", "publish", "mcp")


class RightsNotClearedError(RuntimeError):
    """許諾を確認していない出所を使おうとした。"""


@lru_cache(maxsize=1)
def load_registry(path: str | None = None) -> dict:
    return validate_registry(json.loads(Path(path or REGISTRY_PATH).read_text(encoding="utf-8")))


def _nonblank(v: object) -> bool:
    return isinstance(v, str) and bool(v.strip())


def _strings(v: object) -> bool:
    return isinstance(v, list) and all(_nonblank(x) for x in v)


def _calendar(v: object) -> bool:
    if not isinstance(v, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", v):
        return False
    try:
        return date.fromisoformat(v).isoformat() == v
    except ValueError:
        return False


def validate_registry(value: object) -> dict:
    statuses = ("cleared", "unverified", "blocked")
    permissions = ("allowed", "prohibited", "unknown")
    review_keys = {"reviewer", "reviewedAt", "evidence", "notes", "expiresAt", "nextReviewAt", "revokedAt"}

    def fail():
        raise ValueError("Invalid rights registry; publication and collection disabled")

    def review(v, cleared):
        return (
            "reviewer" in v and (v["reviewer"] is None or _nonblank(v["reviewer"]))
            and "reviewedAt" in v and (v["reviewedAt"] is None or _calendar(v["reviewedAt"]))
            and _strings(v.get("evidence")) and isinstance(v.get("notes"), str)
            and all(v.get(k) is None or _calendar(v[k]) for k in ("expiresAt", "nextReviewAt", "revokedAt"))
            and (not cleared or (
                _nonblank(v["reviewer"]) and _calendar(v["reviewedAt"]) and bool(v["evidence"])
                and _calendar(v.get("expiresAt")) and _calendar(v.get("nextReviewAt"))
                and v["expiresAt"] >= v["reviewedAt"] and v["nextReviewAt"] >= v["reviewedAt"]
            ))
        )

    if not isinstance(value, dict):
        fail()
    if (
        set(value) - {"schema", "policy", "updatedAt", "howToClear", "statuses", "features", "sources"}
        or value.get("schema") != "qaiz.data-rights/1" or value.get("policy") != "deny-by-default"
        or not _calendar(value.get("updatedAt"))
        or ("howToClear" in value and not _nonblank(value["howToClear"]))
        or ("statuses" in value and (not isinstance(value["statuses"], dict)
            or not all(k in statuses and _nonblank(v) for k, v in value["statuses"].items())))
        or not isinstance(value.get("features"), dict) or not isinstance(value.get("sources"), list)
    ):
        fail()
    for key, f in value["features"].items():
        if (not _nonblank(key) or not isinstance(f, dict) or set(f) - ({"status"} | review_keys)
                or f.get("status") not in statuses or not review(f, f["status"] == "cleared")):
            fail()
    ids = set()
    for s in value["sources"]:
        if (
            not isinstance(s, dict)
            or set(s) - ({"id", "name", "category", "hosts", "usedFor", "licenseStatus", "automatedAccess",
                          "commercialUse", "redistribution", "mcpDistribution", "attributionRequired", "attribution"} | review_keys)
            or not _nonblank(s.get("id")) or s["id"] in ids
            or not _nonblank(s.get("name")) or not _nonblank(s.get("category"))
            or not _strings(s.get("hosts"))
            or not all(re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", h) for h in s["hosts"])
            or not _strings(s.get("usedFor")) or s.get("licenseStatus") not in statuses
            or any(s.get(k) not in permissions for k in ("automatedAccess", "commercialUse", "redistribution"))
            or s.get("mcpDistribution") not in (*permissions, "blocked")
            or not isinstance(s.get("attributionRequired"), bool)
            or "attribution" not in s or (s["attribution"] is not None and not _nonblank(s["attribution"]))
            or not review(s, s["licenseStatus"] == "cleared")
        ):
            fail()
        ids.add(s["id"])
    return value


def _reviewed(x: dict) -> bool:
    reviewer = x.get("reviewer")
    reviewed_at = x.get("reviewedAt")
    evidence = x.get("evidence")
    if not isinstance(reviewer, str) or not reviewer.strip():
        return False
    if not isinstance(reviewed_at, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", reviewed_at):
        return False
    if not _strings(evidence) or not evidence:
        return False
    today = datetime.now(UTC).date()
    if x.get("revokedAt") is not None:
        return False
    for deadline in (x.get("expiresAt"), x.get("nextReviewAt")):
        if deadline is not None and (not _calendar(deadline) or deadline < reviewed_at or date.fromisoformat(deadline) <= today):
            return False
    try:
        return date.fromisoformat(reviewed_at) <= today
    except ValueError:
        return False


def allows(source: dict | None, use: str = "collect") -> bool:
    if use not in USES:
        raise ValueError(f"use は {USES} のいずれか")
    if not isinstance(source, dict) or source.get("licenseStatus") != "cleared" or not _reviewed(source):
        return False
    if source.get("automatedAccess") != "allowed":
        return False
    if use == "collect":
        return True
    if source.get("redistribution") != "allowed" or source.get("commercialUse") != "allowed":
        return False
    return use == "publish" or source.get("mcpDistribution") == "allowed"


def find(source_id: str, registry: dict | None = None) -> dict | None:
    reg = load_registry() if registry is None else registry
    return next((s for s in reg.get("sources", []) if isinstance(s, dict) and s.get("id") == source_id), None)


def require(source_id: str, use: str = "collect", registry: dict | None = None) -> None:
    """許諾が無ければ止める。止めるときは理由と台帳の場所を書く。"""
    src = find(source_id, registry)
    if not allows(src, use):
        status = src.get("licenseStatus") if src else "未登録"
        raise RightsNotClearedError(
            f"{source_id} は {use} の許諾を確認していない (状態: {status})。"
            f"所有者が規約・契約を確認して {REGISTRY_PATH} に記録するまで使わない (COMPLIANCE.md)。"
        )
