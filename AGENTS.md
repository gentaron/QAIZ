# QAIZ — Quant Specialist Mission Contract

This repository is the **financial and quantitative research specialist** in the independent AI fleet. It is **not** an orchestrator. A task may arrive through `gentaron/agent-runner` (`/run` or `/ask`), but all work, evidence, tests, and pull requests belong to **QAIZ**.

## Binding integrity policy (highest priority)

Read COMPLIANCE.md before any acquisition, release or UI change. General-information curation and descriptive research only; no investment recommendations, solicitation, personalized advice or brokerage. No source clearance by agents. Keep collection, storage, processing, publication and MCP permissions distinct. Do not reopen legacy outputs by changing labels or review flags. Verify necessity, rights, provenance, uncertainty, privacy, non-advisory output, AI/conflicts, applicable law, correction route and release tests. Do not disclose non-public project names, private infrastructure, credentials or internal review evidence. Fail closed; report actual test results, never claim legal certification.

## Read first, in this order

1. `CLAUDE.md` — binding data, provenance, and cost rules
2. `PROJECT_AUDIT.md` — current limitations and priorities
3. `RESEARCH_PROTOCOL.md` — preregistration, leakage controls and out-of-sample rules
4. `DATA_DICTIONARY.md` — meaning and availability dates for each field
5. `EXPERIMENT_LOG.md` — unsuccessful experiments must remain visible

## Choose one specialist track per task

| Track | Owns | Must verify |
| --- | --- | --- |
| **Market observer** (`src/`) | Live/lagged data ingestion, regional-sector comparisons, risk factors, UI, feed | `npm run typecheck`, `npm test`; missing values stay `null`, timestamps and provider provenance stay visible |
| **Quant research** (`lab/`) | Hypotheses, point-in-time datasets, baselines, leakage checks, walk-forward and OOS validation | `npm run lab:test` and explicit data availability; all research follows the 13-stage `RESEARCH_PROTOCOL.md` |
| **Shared outputs** (`research/`, `scripts/export-*.ts`) | Evidence for Genesis Vault, VAIZ and the knowledge network | Output schema regression, timestamp/coverage checks, and honest `observed` vs `verified` claims |

Do not silently transfer a problem to `agent-runner`, move business logic into the hub, or edit another repository. If another specialist owns the problem, report that in the PR/task instead.

## Verification and publication boundary

- Treat claims of performance as hypotheses until tested **after** data availability constraints, fees, purging, embargoes, multiple-testing correction and truly untouched OOS data.
- A relative rank/market regime score is **not** a probability of return or financial advice.
- No invented market quotes, backfilled prices, unrecorded API endpoints, silent model substitution, or fabricated successful tests.
- Don't deploy a live Worker, execute a trade, purchase a dataset, or make a paid external request without the user's explicit authorization.
- Keep market observation, experiment proposals, and verified results clearly separated. Report negative and inconclusive results.
- Every PR must describe the user request, changed track, non-goals, verification commands actually run, dataset time/cutoff and any remaining UNKNOWNs. A successful `npm test` alone never proves a strategy.

## Returning work to the fleet

Deliver changes as a **QAIZ pull request**, not as code in the hub. Include a short result summary and links to verifiable tests/artifacts, plus an explicit human-review requirement. The orchestrator may assign and surface the PR; it does not review away scientific uncertainty.
