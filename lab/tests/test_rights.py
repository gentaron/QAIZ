"""権利台帳の関門 (lab 側)。わざと許諾の無い出所を使って落ちることを確かめる。"""

import copy

import pytest

from qaiz_lab import rights
from qaiz_lab.providers.jquants import JQuantsProvider


def _cleared(src: dict) -> dict:
    s = copy.deepcopy(src)
    s.update(licenseStatus="cleared", automatedAccess="allowed", reviewer="owner",
             reviewedAt="2026-12-03", evidence=["書面 #1"],
             reviewChecks={key: "test-only evidence" for key in rights.SOURCE_CHECKS})
    return s


def test_shipped_registry_clears_nothing():
    reg = rights.load_registry()
    assert reg["policy"] == "deny-by-default"
    assert not any(rights.allows(s, "collect") for s in reg["sources"])


def test_cleared_without_evidence_is_not_cleared():
    src = rights.find("jquants")
    forged = dict(src, licenseStatus="cleared", automatedAccess="allowed")
    assert not rights.allows(forged)
    assert not rights.allows(dict(forged, reviewer="owner", reviewedAt="2026-12-03", evidence=[]))
    assert rights.allows(_cleared(src))
    assert not rights.allows(_cleared(src), "publish"), "再配布・商用は別に許可が要る"


def test_require_blocks_before_network(monkeypatch):
    called = []
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **k: called.append(a))
    p = JQuantsProvider(refresh_token="dummy-token-for-test")
    with pytest.raises(rights.RightsNotClearedError):
        p._get("/listed/info")
    with pytest.raises(rights.RightsNotClearedError):
        p._ensure_token()
    report = p.probe()
    assert not report.available
    assert all("RightsNotClearedError" in v for v in report.unavailable.values())
    assert called == [], "外へ 1 本も要求を出していない"


def test_unknown_source_is_blocked():
    with pytest.raises(rights.RightsNotClearedError):
        rights.require("does-not-exist")


def test_missing_review_checks_block_collection():
    src = _cleared(rights.find("jquants"))
    for key in rights.SOURCE_CHECKS:
        invalid = copy.deepcopy(src)
        invalid["reviewChecks"][key] = ""
        assert not rights.allows(invalid)
