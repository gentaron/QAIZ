"""データの権利台帳 (configs/data_rights.json) を研究ラボ側で読む。

Worker 側 (src/compliance/rights.ts) と同じ判定をする。所有者が許諾を確認して
確認者・確認日・証拠を記録した出所だけを、その用途で使ってよい。
それ以外は外へ要求を出す前に RightsNotClearedError で止める。
黙って別の取得先にフォールバックしない (CLAUDE.md)。
"""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timezone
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
    reviewer = x.get("reviewer")
    reviewed_at = x.get("reviewedAt")
    evidence = x.get("evidence")
    if not isinstance(reviewer, str) or not reviewer.strip():
        return False
    if not isinstance(reviewed_at, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", reviewed_at):
        return False
    if not isinstance(evidence, list) or not any(isinstance(e, str) and e.strip() for e in evidence):
        return False
    try:
        return date.fromisoformat(reviewed_at) <= datetime.now(timezone.utc).date()
    except ValueError:
        return False


def allows(source: dict | None, use: str = "collect") -> bool:
    if use not in USES:
        raise ValueError(f"use は {USES} のいずれか")
    if not source or source.get("licenseStatus") != "cleared" or not _reviewed(source):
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
