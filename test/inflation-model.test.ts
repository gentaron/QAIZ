import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { calculateDynamics, demoInflation, readEurostatTsv, summarizeWorld } =
  createRequire(import.meta.url)("../public/inflation-model.mjs");

const month = (n: number) => Math.floor(2020 + n / 12) + "-" + String(n % 12 + 1).padStart(2, "0");
function tsv(length: number, rows: Array<[string, (t: number) => string]>) {
  const periods = Array.from({ length }, (_, n) => n).reverse();
  return [
    ["freq,unit,coicop18,geo\\TIME_PERIOD", ...periods.map(month)].join("\t"),
    ...rows.map(([key, value]) => [key, ...periods.map(value)].join("\t")),
  ].join("\r\n");
}

test("Eurostat HICP TSV keeps I25, isolates regions and parses the actual cell/flag layout", () => {
  const input = tsv(20, [
    ["M,I25,TOTAL,EA20", n => n === 17 ? "112.2 p" : String(100 + n)],
    ["M,I25,CP00,DE", n => String(150 + n)],
    ["M,RCH_A,CP00,EA20", () => "-3"],
    ["M,I25,CP011,EA20", () => ":"],
  ]);
  const data = readEurostatTsv(input);
  assert.deepEqual([...data.keys()], ["EA20", "DE"]);
  const rows = calculateDynamics(data.get("EA20"));
  assert.equal(rows[17].flags, "p");
  assert.equal(rows[11].velocity, null);
  assert.ok(Math.abs(rows[17].annual - 100 * (112.2 / 105 - 1)) < 1e-10);
  assert.equal(rows.at(-1).breadth, null);
  assert.notEqual(calculateDynamics(data.get("DE")).at(-1).annual, rows.at(-1).annual);
});

test("three-point acceleration exactly differentiates a quadratic velocity without future data", () => {
  const values = Array.from({ length: 60 }, (_, t) => String(100 * Math.exp(t ** 3 / 1_000_000)));
  const rows = (length: number) => calculateDynamics(readEurostatTsv(tsv(length, [
    ["M,I25,CP00,EA20", t => values[t]],
  ])).get("EA20"));
  const complete = rows(60), prefix = rows(50);
  assert.deepEqual(complete.slice(0, prefix.length), prefix);
  assert.equal(complete[13].acceleration, null);
  assert.ok(Math.abs(complete[49].acceleration - (6 * 49 - 36) / 10_000) < 1e-10);
  assert.ok(Number.isFinite(complete[49].accelerationZ));
});

test("missing months and flagged breaks are not bridged; breadth requires 11 divisions", () => {
  const rows: Array<[string, (t: number) => string]> = [
    ["M,I25,CP00,EA20", t => t === 21 ? ":" : t === 25 ? "125 b" : String(100 + t)],
  ];
  for (let i = 1; i <= 11; i++) {
    const group = "CP" + String(i).padStart(2, "0");
    rows.push(["M,I25," + group + ",EA20", t =>
      i === 11 && t === 14 ? ":" : String(i <= 7 ? 200 + t : 200 - t)]);
  }
  const report = calculateDynamics(readEurostatTsv(tsv(40, rows)).get("EA20"));
  assert.ok(Math.abs(report[13].breadth - 700 / 11) < 1e-10);
  assert.equal(report[14].breadth, null);
  assert.equal(report[14].divisions, 10);
  for (const i of [21, 22, 23, 25, 29, 37, 38, 39]) assert.equal(report[i].acceleration, null, String(i));
  assert.equal(report[36].annual, null);
  assert.ok(report[38].annual > 0);
});

test("malformed and duplicate imports reject, demo can render every metric", () => {
  const row: [string, (t: number) => string] = ["M,I25,CP00,EA20", t => String(100 + t)];
  assert.throws(() => readEurostatTsv(tsv(15, [row, row])), /重複/);
  assert.throws(() => readEurostatTsv(tsv(15, [[row[0], () => "<script>"]])), /指数値/);
  assert.throws(() => readEurostatTsv(tsv(15, [["M,RCH_A,CP00,EA20", row[1]]])), /I25/);
  const last = calculateDynamics(demoInflation().get("DEMO")).at(-1);
  assert.equal(last.month, "2024-12");
  assert.equal(last.divisions, 13);
  for (const key of ["annual", "velocity", "acceleration", "breadth", "dispersion", "accelerationZ"]) {
    assert.ok(Number.isFinite(last[key]), key);
  }
});

test("global CPI importer uses monthly headline levels and the world calculation is a sample median", () => {
  const { readBisCsv } = createRequire(import.meta.url)("../public/inflation-import.mjs");
  const months = Array.from({ length: 36 }, (_, n) => month(n));
  const input = [
    ["FREQ", "Frequency", "REF_AREA", "Reference area", "UNIT_MEASURE", ...months].join(","),
    ...Array.from({ length: 13 }, (_, region) => [
      "M", "Monthly", "A" + String.fromCharCode(65 + region), '"Region, test"', "628",
      ...months.map((_, n) => String(100 + n * (region + 1))),
    ].join(",")),
    ["M", "Monthly", "ZZ", "Rates", "771", ...months.map(() => "2")].join(","),
  ].join("\n");
  const { data, names } = readBisCsv(input);
  assert.equal(data.size, 13);
  assert.equal(names.get("AA"), "Region, test");
  const rows = [...data.values()].map(series => calculateDynamics(series));
  const summary = summarizeWorld(rows);
  assert.equal(summary.at(-1).annual, rows[6].at(-1).annual);
  assert.equal(summary.at(-1).breadth, 100);
  assert.equal(summary.at(-1).divisions, 13);
  assert.equal(summary.at(-1).accelerationZ, null);
  assert.equal(summarizeWorld(rows.slice(0, 9)).at(-1).annual, null);
});
