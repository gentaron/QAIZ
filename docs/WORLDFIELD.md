# World Field / research v1

Physics-inspired classical statistical research. No claim of actual quantum-gravity,
mind reading, causal identification, or market outperformance. No orders, no change to
existing outlook/forecasts. The existing read-only federation remains unchanged.

## Observation
- GET /api/worldfield: bounded snapshot, five independently interpreted features;
  missing or stale observations remain null. The news/trend extraction is NOT
  representative of global sentiment; it is a biased public attention sample.
- GET /api/worldfield/history?end=2026-11-24&days=30: UTC archive, bounded to 30
  calendar days per page. previousEnd for older pages, missingDates explicitly shown.
- /worldfield.html: reader UI linked from unified observation.
- Daily scheduled capture 00:35 UTC; no fabricated backfill. Retry outside 30 minutes
  is rejected. One intended writer per day; storage read/put is not strict CAS.
- Current metrics are descriptive; market snapshot timestamps are not individual
  trading timestamps. Asynchronous prices, weekends, and overlapping coverage matter.
- Fisher–Rao distance applies only to the two market proportions separately.
  This is information geometry, not amplitude geometry. Do not interpret scores
  or features as probability of an individual's state.

## Research
Save successive history pages as JSON files. Run:
```sh
node scripts/worldfield-evaluate.ts page1.json page2.json page3.json page4.json
```
Next-calendar-day target: global 200DMA breadth strictly increases. Missing days,
future/stale source clocks and non-updated source snapshots are excluded. No target
imputation. Daily market snapshots may reuse old individual closes; this target
is observational, not a trade return.
Fixed L2 logistic regression, expanding window, labels resolved strictly before
test time, at least 60 training rows with at least 10 of each outcome, 30 OOS
predictions for candidate status. Compare smoothed prevalence, market-only and
full features with pairwise and cubic interaction terms; missingness masks are
separate. Brier, log loss and five-bin calibration diagnostics. This is an
initial hypothesis test, not evidence of profitability. Even if both losses
improve, production remains disabled pending independent time period, source
outage / calendar sensitivity, uncertainty intervals, and transaction cost testing
for any eventual return target.

Next stages: archive event-level aggregate time series for marked Hawkes models;
dynamic state-space filtering with identifiability tests; coarse-graining by
region with non-overlapping populations; point-in-time asset returns and
pre-registered ablations. These are not implemented by v1. Positive geometry
and celestial holography motivate constrained inference, not a proven financial
duality. No individual profiles or inferred private traits are collected.
