"""権利台帳の関門 (lab 側)。わざと許諾の無い出所を使って落ちることを確かめる。"""

import copy

import pytest

from qaiz_lab import rights
from qaiz_lab.providers.jquants import JQuantsProvider


def _cleared(src: dict) -> dict:
    s = copy.deepcopy(src)
    s.update(licenseStatus="cleared", automatedAccess="allowed", reviewer="owner",
             reviewedAt="2026-12-03", evidence=["書面 #1"])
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

@pytest.mark.parametrize("reviewed_at", ["2025-02-29", "2026-02-30", "2026-13-01", "0000-01-01", "9999-01-01"])
def test_invalid_review_dates_fail_closed(reviewed_at):
    assert not rights.allows(dict(_cleared(rights.find("jquants")), reviewedAt=reviewed_at))


def test_malformed_review_fields_and_explicit_empty_registry():
    valid = dict(_cleared(rights.find("jquants")), reviewedAt="2024-02-29")
    assert rights.allows(valid)
    for changes in ({"reviewer": 123}, {"evidence": "contract"}, {"evidence": [False]}, {"reviewedAt": 42}):
        assert not rights.allows(dict(valid, **changes))
    assert rights.find("jquants", {}) is None
