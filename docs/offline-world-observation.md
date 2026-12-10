# Offline world observation expansion

This is a synthetic-only research capability. It is not a live world monitor, investment advice, a data license, or a production scheduler.

## Run
From the QAIZ repository root:
```sh
python lab/qaiz_lab/world_observation.py --seed 7 --points 90 --workers 2 > /tmp/qaiz-synthetic.json
cd lab
python -m pytest -q tests/test_world_observation.py
```
48 artificial region/domain series; 264 within-region paired correlations. Missing observations are not zero; no interpolation, ranking, recommendations or forecasts. Indices have no real-world interpretation. The JSON is local research output, not a public asset. Do not put it in public/ or any API/MCP output.

## Independent information boundary

[Mandatory QAIZ independence policy](qaiz-independent-information-boundary.md). CELINT is never a QAIZ data source. Only execution software and isolated compute capacity may be shared.

## Federation boundaries
- QAIZ owns the schema, deterministic task generation, and result validation.
- celint-runner-lab owns execution admission, leases, fencing, capacity checks, and dispatch journaling. See its lab/agent_contract.py and lab/free_capacity.py. Those are offline research components, not cross-host attestation.
- Existing CircleCI workflows are manual smoke/test only. Use CI for repository validation, not an unrestricted compute service. Do not enable schedules or new paid usage.
- InstaBox is a candidate only; availability, free plan, hard stop and permitted workload must be checked by the operator. No live connector is installed here.
- agent-runner may propose code changes through reviewed PRs, not approve rights, dispatch workloads, or publish results.
- CELINT private inputs must not be transferred to QAIZ or to execution providers. Private access alone does not establish data processing rights.
- Cloudflare public endpoints and rights ledger remain unchanged.

## Offline cross-repository contract
Use the runner's signed v1 admission envelope with namespace qaiz, action synthetic-observation, classification synthetic, an SHA-256 digest of canonical job bytes, short expiry and a bounded timeout. A reviewed issuer must be explicitly scoped on the runner. The QAIZ module world_observation_bridge.py builds signed requests using an operator-supplied in-memory key. The companion runner branch implements admit_qaiz with strict payload validation and existing replay-protected Gate admission. No key, transport, remote execution or runtime identity is provisioned. Provider admission, atomic budget reservations, artifact access, identity, and isolation must be implemented and tested before dispatch. The result verifier recomputes the small deterministic fixture, not a proof of general computation.

Real data requires separately documented acquisition, retention, processing, transfer, redistribution and surface review. No source is cleared by this change. No public routes are added. No changes to deployment, cron, egress, or MCP. No legal assurance is implied.
