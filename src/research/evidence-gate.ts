/** A zero-network, zero-API-cost guard for new, external market data.
 *
 * This validates research observations BEFORE they may be considered by a
 * historical experiment; it does not ingest them into live scores or pretend
 * that checking timestamps proves data truth.
 */
export interface ExternalObservation {
  id: string;
  sourceUrl: string;
  publishedAt: string;
  availableAt: string;
  fetchedAt: string;
  value: number | null;
  unit: string;
}

export interface EvidenceAudit {
  accepted: ExternalObservation[];
  rejected: Array<{ id: string; reasons: string[] }>;
}

function epoch(input: string): number | null {
  if (typeof input !== "string" || !/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(input)) return null;
  const time = Date.parse(input);
  return Number.isFinite(time) ? time : null;
}

function validPublicSource(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return host.includes(".") && host !== "localhost" &&
      !host.endsWith(".internal") && !host.endsWith(".local") &&
      !/^(?:127|10|0|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\./.test(host) &&
      !/^\[/.test(host);
  } catch {
    return false;
  }
}

export function auditExternalObservations(rows: ExternalObservation[], asOf: string): EvidenceAudit {
  const cutoff = epoch(asOf);
  if (cutoff === null) throw new Error("asOf must be a timezone-aware ISO timestamp");
  const seen = new Set<string>();
  const accepted: ExternalObservation[] = [];
  const rejected: EvidenceAudit["rejected"] = [];
  for (const row of rows) {
    const reasons: string[] = [];
    if (!row || typeof row.id !== "string" || !row.id.trim()) reasons.push("missing observation id");
    else if (seen.has(row.id)) reasons.push("duplicate observation id");
    else seen.add(row.id);
    if (!validPublicSource(row.sourceUrl)) reasons.push("invalid public HTTPS source");
    const pub = epoch(row.publishedAt), available = epoch(row.availableAt), fetched = epoch(row.fetchedAt);
    if (pub === null || available === null || fetched === null) reasons.push("missing timestamp provenance");
    else {
      if (pub > available) reasons.push("available before source publication");
      if (available > fetched) reasons.push("available before actual fetch");
      if (fetched > cutoff) reasons.push("lookahead beyond research cutoff");
    }
    if (row.value !== null && (typeof row.value !== "number" || !Number.isFinite(row.value))) reasons.push("invalid observed value");
    if (typeof row.unit !== "string" || !row.unit.trim()) reasons.push("missing measurement unit");
    if (reasons.length) rejected.push({ id: String(row?.id || ""), reasons });
    else accepted.push(row);
  }
  return { accepted, rejected };
}
