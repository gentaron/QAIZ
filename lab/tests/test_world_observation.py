"""Tests for the offline synthetic research boundary."""
import json
import pytest
from qaiz_lab import world_observation as w


def test_manifest():
    jobs=w.manifest()
    assert len(jobs)==48
    assert len({w.digest(j) for j in jobs})==48


@pytest.mark.parametrize("field,value",[
    ("classification","real"),("version","unknown"),("points",367),
    ("points",True),("seed",-1),("region","US"),("domain","stock-picks"),
])
def test_denied(field,value):
    job=w.task("economy","A")
    job[field]=value
    with pytest.raises(ValueError):
        w.execute(job)


def test_extra_field():
    with pytest.raises(ValueError):
        w.execute(dict(w.task("economy","A"),url="https://example.org"))


def test_missing_is_not_zero():
    s=w.describe([None,2,None,4])
    assert s["mean"]==3 and s["missing"]==2
    assert s["adjacent_change_mean"] is None
    assert w.describe([None])["mean"] is None


def test_correlation():
    assert w.correlation([1,None,3,4],[2,5,6,8])=={"pairs":3,"pearson":1.0}
    assert w.correlation([1,1,1],[2,3,4])["pearson"] is None
    with pytest.raises(ValueError):
        w.correlation([1],[1,2])


def test_reproducibility_and_tamper():
    job=w.task("science","B")
    result=w.execute(job)
    assert w.verify(job,json.loads(w.canonical(result)))
    result["summary"]["mean"]=999
    assert not w.verify(job,result)


def test_parallel_parity():
    a=w.study(7,12,1)
    b=w.study(7,12,2)
    assert a==b
    assert len(a["relationships"])==264
    assert a["publication_allowed"] is False


@pytest.mark.parametrize("workers",[0,5,True])
def test_worker_budget(workers):
    with pytest.raises(ValueError):
        w.study(workers=workers)
