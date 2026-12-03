"""データの権利台帳 (configs/data_rights.json) を研究ラボ側で読む。

Worker 側 (src/compliance/rights.ts) と同じ判定をする。所有者が許諾を確認して
確認者・確認日・証拠を記録した出所だけを、その用途で使ってよい。
それ以外は外へ要求を出す前に RightsNotClearedError で止める。
黙って別の取得先にフォールバックしない (CLAUDE.md)。
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

REGISTRY_PATH = Path(__file__).resolve().parents[2] / "configs" / "data_rights.json"
USES = ("collect", "publish", "mcp")


class RightsNotClearedError(RuntimeError):
    """許諾を確認していない出所を使おうとした。"""


@lru_cache(maxsize=1)
def load_registry(path: str | None = None) -> dict:
    return json.loads(Path(path or REGISTRY_PATH).read_text(encoding="utf-8"))


def _reviewed(x: dict) -> bool:
    reviewer = (x.get("reviewer") or "").strip()
    reviewed_at = x.get("reviewedAt") or ""
    evidence = [e for e in (x.get("evidence") or []) if isinstance(e, str) and e.strip()]
    return bool(reviewer) and bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}", reviewed_at)) and bool(evidence)


SOURCE_CHECKS = ["necessity","licenseScope","storageAndDeletion","processingAndDerivatives","privacyAndAttribution"]


def _checks_complete(source: dict) -> bool:
    checks = source.get("reviewChecks")
    return isinstance(checks, dict) and all(
        isinstance(checks.get(key), str) and checks[key].strip() for key in SOURCE_CHECKS
    )


def allows(source: dict | None, use: str = "collect") -> bool:
    if use not in USES:
        raise ValueError(f"use は {USES} のいずれか")
    if not source or source.get("licenseStatus") != "cleared" or not _reviewed(source) or not _checks_complete(source):
        return False
    if source.get("automatedAccess") != "allowed":
        return False
    if use == "collect":
        return True
    if source.get("redistribution") != "allowed" or source.get("commercialUse") != "allowed":
        return False
    return use == "publish" or source.get("mcpDistribution") == "allowed"


def find(source_id: str, registry: dict | None = None) -> dict | None:
    reg = registry or load_registry()
    return next((s for s in reg["sources"] if s["id"] == source_id), None)


def require(source_id: str, use: str = "collect", registry: dict | None = None) -> None:
    """許諾が無ければ止める。止めるときは理由と台帳の場所を書く。"""
    src = find(source_id, registry)
    if not allows(src, use):
        status = src.get("licenseStatus") if src else "未登録"
        raise RightsNotClearedError(
            f"{source_id} は {use} の許諾を確認していない (状態: {status})。"
            f"所有者が規約・契約を確認して {REGISTRY_PATH} に記録するまで使わない (COMPLIANCE.md)。"
        )
