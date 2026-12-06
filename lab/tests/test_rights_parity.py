import json
from pathlib import Path

import pytest

from qaiz_lab import rights

VECTORS = json.loads((Path(__file__).resolve().parents[2] / "configs" / "rights_test_vectors.json").read_text())


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_shared_rights_vectors(case):
    src = dict(rights.load_registry()["sources"][0], **VECTORS["base"])
    src.update(case["patch"])
    for use in rights.USES:
        assert rights.allows(src, use) is case["allowed"]


def test_invalid_registry():
    reg = rights.load_registry()
    src = reg["sources"][0]
    cleared = dict(src, **VECTORS["base"])
    cleared["expiresAt"] = None
    for bad in ({}, dict(reg, policy="allow"), dict(reg, sources=[src, src]),
                dict(reg, sources=[dict(src, hosts=["https://example.org"])]),
                dict(reg, sources=[dict(src, extra=True)]), dict(reg, sources=[cleared])):
        with pytest.raises(ValueError):
            rights.validate_registry(bad)
