# Rights boundary release audit (2026-12-06)

Status: BLOCKED. No rights clearance or public release is authorized by this change.

## Release acceptance
- Cloudflare Workers Builds: confirm production branch is the repository default branch; use a non-production preview command or disable PR deployments. Do not weaken productionBranchCheck. Record the actual failure log and deployed SHA.
- New CI must pass, including rights vectors in both languages, local SAST, Python warning review, and existing Worker/lab tests.
- Verify deployment SHA and all third-party surfaces return 451/no-store; MCP list and denied call must match the maintenance contract.
- Check Cloudflare cron invocation logs and outbound request metrics: no unauthorized network requests, storage reads or AI calls. Do not trigger a live collection to test the block.
- Inventory all Worker versions, preview URLs, workers.dev and custom routes, aliases, old asset bundles, CDN/cache rules, Durable Object storage, backups, MCP consumers and downstream repositories. Restrict historical access and purge exposed caches only after owner authorization; preserve evidence. Record routes, version IDs, timestamps and test outcomes. A successful current endpoint check does not prove old versions safe.

## Source permissions
No contractual evidence has been verified. The canonical registry remains blocked/unverified. For each of its 24 source IDs, record provider and actual legal entity, contract/terms revision, exact endpoints, scope of automated collection, derivative processing, storage, commercial use, redistribution, MCP, attribution, jurisdictions, expiry, revocation and next review date. Do not infer rights from public availability or a free tier. Obtain owner and counsel approval before a clearance change. Expiry and review dates are exclusive UTC cutoffs; a non-null revocation blocks immediately. Missing deadlines in persisted cleared entries invalidate the registry.

## Independent review
An independent reviewer must inspect the exact commit and evidence, reproduce CI, inspect deployment configuration and independently test the boundary. Author self-review does not qualify. Record reviewer identity, commit SHA, findings, resolution, residual risk and decision. No legal certification is asserted.
