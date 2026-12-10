# QAIZ independent information boundary

QAIZ is an independent information and research system. Shared compute infrastructure is not a shared information system.

## Mandatory boundary
- QAIZ owns its sources, source approvals, ingestion, datasets, models, analysis, validation and publication decisions independently.
- Never import CELINT observations, summaries, scores, news, private datasets, embeddings, memory, retrieval results, model context or derived results into QAIZ, directly or indirectly. Do not use CELINT as a QAIZ data source or fallback.
- Shared runner software and CPU capacity may be reused only for isolated QAIZ tasks. No shared data lake, retrieval index, result cache, credentials, logs containing payloads, or artifact namespace.
- A QAIZ result must be bound to its own task and returned only to QAIZ. Reject foreign, ambiguous, mixed or unbound results. CELINT must not read QAIZ task contents merely because it owns runner infrastructure.
- Independent scoped credentials, storage and execution isolation are required before real workloads or remote execution. Deny if isolation or rights are unknown. No automatic cross-project fallback.
- The existing independent public observation sources of QAIZ are not expanded by this policy; no existing public permissions are changed. Any source must undergo QAIZ's own rights review.
- The current PR only generates synthetic jobs locally and validates deterministic results. The companion runner adapter is offline admission only. It does not implement production tenant isolation, remote dispatch, or real data processing.
- CircleCI is restricted to legitimate CI validation; InstaBox remains an unverified candidate. No provider is activated by this policy.

This design does not guarantee legal compliance. No source approval, network permission, or publication gate is changed.
