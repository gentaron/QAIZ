import hashlib
import hmac
import pytest

from qaiz_lab.world_observation import task, canonical
from qaiz_lab.world_observation_bridge import build_request


def test_envelope():
    key=b"x"*32
    job=task("economy","A")
    e,s,p=build_request(job,key,"qaiz-local",100)
    assert e["namespace"]=="qaiz" and e["action"]=="synthetic-observation"
    assert e["input_digest"]==hashlib.sha256(p).hexdigest()
    assert p==canonical(job)
    assert s==hmac.new(key,canonical(e),hashlib.sha256).hexdigest()
    assert e["expires"]==160


@pytest.mark.parametrize("kwargs",[{"ttl":301},{"max_seconds":181},{"ttl":True}])
def test_budget(kwargs):
    with pytest.raises(ValueError):
        build_request(task("economy","A"),b"x"*32,"qaiz-local",100,**kwargs)
