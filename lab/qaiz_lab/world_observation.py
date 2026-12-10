"""Offline synthetic observation laboratory. No network, real data, or publication."""
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import argparse
import json
import math
import random
import statistics

DOMAINS = (
    "economy", "markets", "trade", "energy", "technology", "space",
    "environment", "population", "housing", "infrastructure", "science", "logistics",
)
REGIONS = ("A", "B", "C", "D")
VERSION = "qaiz.synthetic.observation.v1"
MAX_POINTS = 366
MAX_WORKERS = 4


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def digest(value):
    return sha256(canonical(value)).hexdigest()


def integer(value, lo, hi):
    if type(value) is not int or not lo <= value <= hi:
        raise ValueError("integer outside bounds")
    return value


def task(domain, region, seed=1, points=90):
    if domain not in DOMAINS or region not in REGIONS:
        raise ValueError("unknown synthetic dimension")
    return {"version": VERSION, "classification": "synthetic", "domain": domain,
            "region": region, "seed": integer(seed, 0, 2**32-1),
            "points": integer(points, 12, MAX_POINTS)}


def validate(job):
    if type(job) is not dict or set(job) != {"version", "classification", "domain", "region", "seed", "points"}:
        raise ValueError("unexpected job fields")
    if job != task(job["domain"], job["region"], job["seed"], job["points"]):
        raise ValueError("unsupported version or classification")
    return job


def series(job):
    validate(job)
    rng = random.Random(int(digest(job), 16))
    # Artificial dimensionless indices; no country, currency, security or provider data.
    return [None if rng.randrange(17) == 0 else rng.randrange(70, 131)
            for _ in range(job["points"])]


def describe(values):
    valid = [v for v in values if v is not None]
    n = len(valid)
    med = statistics.median(valid) if n else None
    mad = statistics.median(abs(v-med) for v in valid) if n else None
    flags = [i for i, v in enumerate(values)
             if v is not None and mad not in (None, 0) and abs(v-med)/mad > 4]
    changes = [b-a for a,b in zip(values, values[1:]) if a is not None and b is not None]
    return {"count": n, "missing": len(values)-n,
            "coverage": round(n/len(values), 6) if values else None,
            "mean": round(statistics.mean(valid), 6) if n else None,
            "median": med, "minimum": min(valid) if n else None,
            "maximum": max(valid) if n else None,
            "stdev": round(statistics.stdev(valid), 6) if n>1 else None,
            "mad": mad, "anomaly_indices": flags,
            "adjacent_change_mean": round(statistics.mean(changes), 6) if changes else None}


def correlation(a, b):
    if len(a) != len(b):
        raise ValueError("unaligned series")
    pairs = [(x,y) for x,y in zip(a,b) if x is not None and y is not None]
    if len(pairs) < 3:
        return {"pairs":len(pairs), "pearson":None}
    x,y = zip(*pairs)
    value = statistics.correlation(x,y) if len(set(x))>1 and len(set(y))>1 else None
    return {"pairs":len(pairs), "pearson":round(value,6) if value is not None else None}


def execute(job):
    validate(job)
    values = series(job)
    return {"version":VERSION, "classification":"synthetic", "job_digest":digest(job),
            "domain":job["domain"], "region":job["region"], "summary":describe(values),
            "series_digest":digest(values)}


def verify(job, result):
    # Exact deterministic recomputation; no authorization or attestation claim.
    try:
        return canonical(execute(job)) == canonical(result)
    except (ValueError, TypeError, OverflowError):
        return False


def manifest(seed=1, points=90):
    return [task(d,r,seed,points) for d in DOMAINS for r in REGIONS]


def study(seed=1, points=90, workers=1):
    jobs = manifest(seed,points)
    workers = integer(workers,1,MAX_WORKERS)
    if workers == 1:
        outputs = list(map(execute,jobs))
    else:
        with ProcessPoolExecutor(max_workers=workers) as pool:
            outputs = list(pool.map(execute,jobs))
    if not all(verify(j,r) for j,r in zip(jobs,outputs,strict=True)):
        raise RuntimeError("result verification failed")
    # Correlations only within the same synthetic region and time index.
    relationships = []
    for r in REGIONS:
        vectors = {d:series(task(d,r,seed,points)) for d in DOMAINS}
        for i,d in enumerate(DOMAINS):
            for e in DOMAINS[i+1:]:
                relationships.append({"region":r,"left":d,"right":e,
                                      **correlation(vectors[d],vectors[e])})
    return {"version":VERSION,"classification":"synthetic","publication_allowed":False,
            "manifest_digest":digest(jobs),"results":outputs,"relationships":relationships}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed",type=int,default=1)
    parser.add_argument("--points",type=int,default=90)
    parser.add_argument("--workers",type=int,default=1)
    args = parser.parse_args()
    print(canonical(study(args.seed,args.points,args.workers)).decode())


if __name__ == "__main__":
    main()
