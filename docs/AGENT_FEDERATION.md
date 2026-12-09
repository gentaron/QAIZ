# QAIZ agent federation boundary — phase 1
Proposal and defense-in-depth patch. QAIZ public service and MCP stay independent of private CELINT; do not introduce public trust in private agents, forwarding of private data, or a public write route. The existing rights registry, publication gates, and 451 outcomes remain authoritative. The MCP dispatcher rechecks actual read paths before calling the downstream route; the route independently checks rights. No deployment or paid resources are included.

| Plane | Requirement |
|---|---|
| Intelligence | Deterministic analysis first; optional model evaluation, evidence, missingness and explicit uncertainty. No automatic trading. |
| Identity | Public read clients are not privileged workloads. For private jobs use short-lived attested workload credentials via SPIFFE/SPIRE or supported provider identity. |
| Authorization | Default deny for privileged operations and source rights; maintain independent public and private policy. |
| Sandbox | No arbitrary code execution in public MCP. Separate any future untrusted code executor with no secrets and bounded network/resources. |
| Runtime | Keep Worker/Durable Object architecture and cost constraints; isolate jobs, bound retries, idempotency and backpressure. |
| Connection | Approved HTTPS destinations only, no implicit transitive trust, distinct credentials. |
| Communication | Versioned typed MCP contracts; A2A only for explicit tasks, authenticated sender, replay/expiry limits. |
| Memory | Partition private agent state from public observations; provenance and rights, retention/deletion. |
| Governance | Audit changes, retain rights gates, human review of writes, stop switches, fail closed, independent public deployment tests. |

Acceptance before rollout: full unit/type tests, real 451/no-data checks across HTTP and MCP (including direct API and fetch aliases), public/private negative tests, secret rotation, no privileged call from public endpoints, no cache leaks, old deployment aliases, tested rollback. No daemon, new scheduler or paid service provisioned. No change to public URLs, existing ingestion frequency or data licensing. The CELINT private mirror must be evaluated separately; this PR does not deploy it.
