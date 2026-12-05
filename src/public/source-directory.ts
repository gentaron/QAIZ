import catalog from "../../configs/public-sources.json" with { type: "json" };

const mode = "primary-links";
const index = Object.entries(catalog.categories).map(([id, label]) => ({
  id, label, count: catalog.sources.filter((entry) => entry.category === id).length,
}));
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

function boundedInteger(params: URLSearchParams, name: string, fallback: number, lower: number, upper: number) {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,3}$/.test(raw) || Number(raw) < lower || Number(raw) > upper) {
    throw new RangeError(`${name} must be between ${lower} and ${upper}`);
  }
  return Number(raw);
}

export function publicSources(params: URLSearchParams) {
  const category = params.get("category") ?? "";
  if (category && !index.some((entry) => entry.id === category)) {
    throw new RangeError("Unknown category; omit category to list valid IDs");
  }
  const raw = params.get("q") ?? "";
  if (raw.length > 80) throw new RangeError("q must be at most 80 characters");
  const terms = normalize(raw).trim().split(/\s+/).filter(Boolean);
  const limit = boundedInteger(params, "limit", 6, 1, 12);
  const offset = boundedInteger(params, "offset", 0, 0, 120);
  const matches = catalog.sources.filter((entry) => {
    if (category && entry.category !== category) return false;
    const search = normalize([entry.publisher, entry.region, entry.coverage, entry.id, entry.category].join(" "));
    return terms.every((term) => search.includes(term));
  });
  return {
    schema: "research.public-sources/1",
    mode,
    reviewedOn: catalog.reviewedOn,
    total: matches.length,
    offset,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
    categories: index,
    items: matches.slice(offset, offset + limit),
  };
}

export function publicSourceById(id: string) {
  return catalog.sources.find((entry) => entry.id === id);
}
