export const OBSERVATION_FEED = "https://seoaiweb.netlify.app/api/observations";
const PRODUCER = "urn:gentaron:workload:a:seo";
const CONSUMER = "urn:gentaron:workload:a:qaiz";
const CATEGORIES = ["economy", "technology", "science", "trade", "energy"] as const;
type Category = typeof CATEGORIES[number];
type State = "scheduled" | "published";

type Observation = {
  id: string;
  category: Category;
  state: State | "pending-confirmation";
  title: string;
  summary: string;
  nextCheck: string;
  eventEndOn: string | null;
  publishedOn: string | null;
  publisher: string;
  url: string;
};

function date(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error("invalid date");
  }
  return value;
}

function text(value: unknown, limit: number): string {
  if (typeof value !== "string" || value.length > limit || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("invalid text");
  }
  return value;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid object");
  return value as Record<string, unknown>;
}

function observation(value: unknown, today: string): Observation {
  const row = object(value);
  const id = text(row.id, 64);
  const category = CATEGORIES.find((entry) => entry === row.category);
  if (!/^[a-z0-9][a-z0-9-]+$/.test(id) || !category ||
      (row.state !== "published" && row.state !== "scheduled")) throw new Error("invalid observation");
  const url = new URL(text(row.url, 350));
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error("invalid source URL");
  const end = row.state === "scheduled" ? date(row.eventEndOn) : null;
  const publishedOn = row.publishedOn == null ? null : date(row.publishedOn);
  if (publishedOn && publishedOn > today) throw new Error("future publication date");
  return {
    id, category,
    state: end && end < today ? "pending-confirmation" : row.state,
    title: text(row.title, 130),
    summary: text(row.summary, 360),
    nextCheck: text(row.nextCheck, 360),
    eventEndOn: end,
    publishedOn,
    publisher: text(row.publisher, 80),
    url: url.href,
  };
}

export function parseObservationFeed(raw: unknown, now = new Date()) {
  const body = object(raw);
  if (body.schema !== "research.observations/1" || body.federation !== "A" ||
      body.producer !== PRODUCER || body.kind !== "public-editorial" ||
      !Array.isArray(body.items) || body.items.length > 12) throw new Error("invalid observation feed");
  const today = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
  const reviewedOn = date(body.reviewedOn);
  const expiresOn = date(body.expiresOn);
  if (reviewedOn > today || expiresOn < reviewedOn || Date.parse(expiresOn) - Date.parse(reviewedOn) > 21 * 86_400_000) {
    throw new Error("invalid review period");
  }
  const rows = body.items.map((entry) => observation(entry, today));
  if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("duplicate observation IDs");

  const fresh = today <= expiresOn;
  return {
    schema: "qaiz.observations/1",
    status: fresh ? "ok" : "stale",
    kind: "public-editorial",
    federation: "A",
    producer: PRODUCER,
    consumer: CONSUMER,
    reviewedOn, expiresOn,
    receivedAt: now.toISOString(),
    items: fresh ? rows : [],
  };
}

export async function fetchObservationFeed(fetcher: typeof fetch = fetch) {
  const res = await fetcher(OBSERVATION_FEED, {
    method: "GET", headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(4000), redirect: "manual",
  });
  if (!res.ok || !res.body || !/^application\/json(?:;|$)/i.test(res.headers.get("content-type") ?? "")) {
    await res.body?.cancel();
    throw new Error("observation feed unavailable");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let size = 0;
  let payload = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32_768) throw new Error("observation feed too large");
      payload += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  return parseObservationFeed(JSON.parse(payload + decoder.decode()) as unknown);
}
