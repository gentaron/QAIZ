import edition from "../../configs/market-observations.json" with { type: "json" };
import type { Observation } from "./questions.mjs";

export function marketEdition(now: Date) {
  const today = now.toISOString().slice(0, 10);
  const fresh = now.getTime() >= Date.parse(edition.reviewedAt) && today <= edition.expiresOn;
  // Release dates use publisher-local dates. The oldest civil date still in progress is UTC-12.
  const earliestLocalDay = new Date(now.getTime() - 12 * 3_600_000).toISOString().slice(0, 10);
  const items = fresh ? edition.items.map(({ questionTopic, ...item }) => ({
    ...item,
    state: item.state === "scheduled" && item.date < earliestLocalDay ? "pending-confirmation" : item.state,
  })) : [];
  const context = {
    status: fresh ? "current" : "unavailable",
    reviewed_at: edition.reviewedAt,
    expires_on: edition.expiresOn,
    items,
  };
  const observations: Observation[] = fresh ? edition.items
    .filter((item) => item.state === "reported" && item.questionTopic)
    .map((item) => ({
      id: "obs_" + item.id,
      source_id: item.sourceId,
      source_record_id: item.id,
      domain: "markets",
      kind: "release",
      title: item.title,
      original_url: item.url,
      evidence_status: "reported",
      topics: [item.questionTopic!],
      url_keys: [item.url],
      first_seen_at: edition.reviewedAt,
      event_at: null,
    })) : [];
  const sources = new Map(observations.map((o) => [o.source_id, { upstreamPool: o.source_id }]));
  return { context, observations, sources };
}
