// Fixed ECB reference series. These are rates against EUR, not tradable quotes.
const currencies = ["USD", "JPY", "GBP", "CHF", "MYR"] as const;
const endpoint = "https://data-api.ecb.europa.eu/service/data/EXR/D.USD+JPY+GBP+CHF+MYR.EUR.SP00.A?format=csvdata&detail=dataonly&lastNObservations=2";
const historyCurrencies = ["JPY", "USD"] as const;
const historyLimit = 66;
const historyEndpoint = "https://data-api.ecb.europa.eu/service/data/EXR/D.JPY+USD.EUR.SP00.A?format=csvdata&detail=dataonly&lastNObservations=" + historyLimit;
const source = {
  name: "European Central Bank (ECB)",
  url: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
};

function csvRow(line: string): string[] {
  if (!/^(?:"(?:[^"]|"")*"|[^,"]*)(?:,(?:"(?:[^"]|"")*"|[^,"]*))*$/.test(line)) {
    throw new Error("Invalid ECB CSV");
  }
  const fields = [];
  const pattern = /(?:^|,)(?:"((?:[^"]|"")*)"|([^,"]*))/g;
  for (const match of line.matchAll(pattern)) {
    fields.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
  }
  return fields;
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function parseSeries(csv: string, retrievedAt: string, allowed: readonly string[], rowLimit: number) {
  const today = retrievedAt.slice(0, 10);
  const [header, ...lines] = csv.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  const fields = csvRow(header);
  if (!["CURRENCY", "CURRENCY_DENOM", "TIME_PERIOD", "OBS_VALUE"].every((name) => fields.includes(name)) ||
      fields.length !== new Set(fields).size || lines.length > rowLimit) {
    throw new Error("Unexpected ECB CSV layout");
  }

  const byCurrency = new Map<string, Map<string, number | null>>();
  for (const line of lines) {
    if (!line) continue;
    const columns = csvRow(line);
    if (columns.length !== fields.length) throw new Error("Incomplete ECB CSV row");
    const row = Object.fromEntries(fields.map((name, i) => [name, columns[i]]));
    const { CURRENCY: code, CURRENCY_DENOM: base, TIME_PERIOD: date, OBS_VALUE: raw } = row;
    if (!allowed.includes(code) || base !== "EUR" ||
        (row.FREQ !== undefined && row.FREQ !== "D") ||
        (row.EXR_TYPE !== undefined && row.EXR_TYPE !== "SP00") ||
        (row.EXR_SUFFIX !== undefined && row.EXR_SUFFIX !== "A")) {
      throw new Error("Unexpected ECB series");
    }
    if (!isDate(date) || date > today) throw new Error("Unexpected ECB observation date");
    const value = raw === "" ? null : Number(raw);
    if (value !== null && (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(value) || value <= 0)) {
      throw new Error("Unexpected ECB rate");
    }
    const series = byCurrency.get(code) ?? new Map<string, number | null>();
    if (series.has(date)) throw new Error("Duplicate ECB observation");
    series.set(date, value);
    byCurrency.set(code, series);
  }
  if (![...byCurrency.values()].some((series) => [...series.values()].some((value) => value !== null))) {
    throw new Error("ECB returned no observations");
  }
  return byCurrency;
}

export function parseEcbReference(csv: string, retrievedAt: string) {
  const byCurrency = parseSeries(csv, retrievedAt, currencies, 20);
  const today = retrievedAt.slice(0, 10);
  return {
    schema: "qaiz.reference-rates/1",
    source,
    base: "EUR",
    retrievedAt,
    rates: currencies.map((currency) => {
      const dates = [...(byCurrency.get(currency) ?? [])]
        .filter((entry): entry is [string, number] => entry[1] !== null)
        .sort(([a], [b]) => b.localeCompare(a));
      const [latest, previous] = dates;
      return {
        currency,
        rate: latest?.[1] ?? null,
        observedOn: latest?.[0] ?? null,
        previousObservedOn: previous?.[0] ?? null,
        changePct: latest && previous ? (latest[1] / previous[1] - 1) * 100 : null,
        stale: latest ? Date.parse(today) - Date.parse(latest[0]) > 5 * 86_400_000 : null,
      };
    }),
  };
}

export function parseEcbHistory(csv: string, retrievedAt: string) {
  const byCurrency = parseSeries(csv, retrievedAt, historyCurrencies, historyLimit * historyCurrencies.length);
  const oldestDay = new Date(Date.parse(retrievedAt.slice(0, 10)) - 89 * 86_400_000).toISOString().slice(0, 10);
  return {
    schema: "qaiz.reference-rates-history/1",
    source,
    base: "EUR",
    retrievedAt,
    series: historyCurrencies.map((currency) => ({
      currency,
      points: [...(byCurrency.get(currency) ?? [])]
        .filter(([date]) => date >= oldestDay)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, value]) => ({ date, value })),
    })),
  };
}

async function readEcbCsv(url: string, maxBytes: number, fetcher: typeof fetch, ms = 8_000) {
  const response = await fetcher(url, {
    headers: { Accept: "text/csv" },
    signal: AbortSignal.timeout(ms),
    redirect: "error",
  });
  if (!response.ok || !response.body || !/^(?:text\/csv|application\/vnd\.sdmx\.data\+csv)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new Error("ECB reference rates unavailable");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let csv = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error("ECB CSV exceeded size limit");
      csv += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  return csv + decoder.decode();
}

export async function fetchEcbReference(fetcher: typeof fetch = fetch, ms?: number) {
  const csv = await readEcbCsv(endpoint, 32_768, fetcher, ms);
  return parseEcbReference(csv, new Date().toISOString());
}

export async function fetchEcbHistory(fetcher: typeof fetch = fetch) {
  const csv = await readEcbCsv(historyEndpoint, 98_304, fetcher);
  return parseEcbHistory(csv, new Date().toISOString());
}

