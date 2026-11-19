# QAIZ and UNDERCURRENT: integration boundary (2026-11-19)

## Shipped in this change

- `src/datasources/social.ts` performs cross-feed post deduplication after preserving per-feed raw status. `rawPostCount` and `duplicatePostCount` make removals inspectable. This does not validate whether the remaining posts are truthful or organic.
- `src/datasources/rss.ts` normalizes article URLs and full headlines and sorts known publication timestamps. Different articles with identical first 80 characters are no longer automatically discarded.
- `GET /api/physical/export?after=<series-id>&limit=5` reads only the existing physical observation journal, caps requests at 10 series, and returns `firstValue` / `firstSeenAt` and revisions separately. It reports missing series explicitly, never as an observed zero.
- Existing `GET /api/feed` stays `gentaron.feed/1`. No new market predictions, factor weights, or risk scores have been introduced.

## External source: UNDERCURRENT

Repo: https://github.com/gentaron/seo

Read-only candidate events: `GET /api/intelligence` (`gentaron.world-events/1`).
Optional server-side join: `GET /api/unified` (`gentaron.observation/1`). The UNDERCURRENT production Netlify site is `seoaiweb`; the QAIZ Worker production URL has **not yet been verified**, and must not be invented.

A source mention is not verification. UNDERCURRENT `impact` measures editorial priority, not price movements, confidence, probability, or impact magnitude. Matching `GTA`, `GTA6` and ticker `TTWO` is a hypothesis requiring an entity map and review, not string equality.

QAIZ's `src/feed.ts` explicitly prevents reverse injection into market factors because historical `available_at` for third-party content is often unknown. Keep that boundary intact until every event input has recorded collection time, first-seen history, source reliability and point-in-time join tests.

## Production prerequisites

- `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are needed for the existing Deploy to Cloudflare Workers workflow. Missing credentials cause deploy to skip; green test checks alone do **not** prove that live QAIZ was updated.
- The Worker base URL must be verified from a successful deploy output or a trusted operator-controlled URL before configuring `QAIZ_PUBLIC_URL` in Netlify.
- Independently confirm the live `/api/feed`, `/api/physical/export`, `/api/quality`, and `/api/health` endpoints. Do not infer live deployment from GitHub commit status.
- Keep public feed read-only and do not publish personal account positions or API secrets.

## Remaining system-wide work

This is not a claim that all prior audit risks are fixed. Cross-source publisher identity, spam campaign detection outside GitHub, entity disambiguation, reconciled market/real-world time windows, evidence-level dashboards, event archival, source-independent fact checks, long-horizon backtests, and causal identification remain open engineering/research tasks. Preserve their unverified status.
