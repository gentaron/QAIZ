# World fluctuations — observation only

2026-12-01: five public, keyless endpoints returned JSON via independent web retrieval. Fixtures in test/fixtures/physical reproduce the observed response; Treasury fixture retains the data row only. NOAA legacy solar-wind 7-day endpoints returned 404; use current summary format. Wikimedia and mempool remain candidates, not connected.

- NESO: actual estimated carbon intensity (not forecast), 9 generation shares. Attribution: NESO Carbon Intensity API, https://carbonintensity.org.uk/, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/. Generation mix is a separate provider interval, not aligned by assumption.
- NOAA SWPC: proton speed, Bt, signed Bz GSM. Provisional operational data.
- U.S. Treasury Fiscal Data: Debt to the Penny, three balances in USD. Record date has day resolution only; midnight represents the date, not publication time.

All five share the existing physical cron by adding a fifth rotation group (nominal 15h cadence, previously 12h). No new schedules, API keys, dependencies or paid service. Five external requests per group, no retries. Source failure is isolated and recorded; stale responses are rejected. Source timestamps and receipt timestamps are separate; duplicate observations retain first receipt. /api/physical/fluctuations exposes up to 64 distinct recent samples per source and the latest source health. This bounded journal is not a permanent archive; the existing physical series export retains up to 430 daily points.

15 daily series are projected into the existing physical board and export, first sample per source UTC date only, no intraday replacement; signed Bz is raw only. A sample is NOT a daily mean, and the observation schedule introduces time-of-day sampling bias. No assumed causality, market exposures, predictions, composite scores or modifications to R003. Missing values remain null. A zero is an actual zero. Historical baselines are unavailable until independently validated.

Verification required before production: npm run typecheck, npm test, lab tests, Worker execution and subrequest measurement. Source JSON retrieval via web is not a Cloudflare production probe. No deployment or merge in this PR.
