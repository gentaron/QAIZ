import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CODES, DAY, attribution, dateKey, fixingTime, newsReaction, pairRate, pairStats, parseFixes, strength,
} from "../src/fx/model.ts";
import type { Fix, Macro } from "../src/fx/model.ts";

test("ECB-based cross rates use the selected quote units and reject future or malformed observations", () => {
  // Frankfurter v1 response observed for EUR/USD/JPY/MYR/SGD, 1–3 June 2026.
  const fixes = parseFixes({
    amount: 1, base: "EUR", start_date: "2026-06-01", end_date: "2026-06-03",
    rates: {
      "2026-06-01": { JPY: 185.74, MYR: 4.6176, SGD: 1.4881, USD: 1.1646 },
      "2026-06-02": { JPY: 186.09, MYR: 4.6188, SGD: 1.4892, USD: 1.1649 },
      "2026-06-03": { JPY: 185.66, MYR: 4.6392, SGD: 1.489, USD: 1.1614 },
      "2026-06-99": { USD: 1.1, SGD: 1.3 },
    },
  }, "2026-06-01", "2026-06-02");
  assert.equal(fixes.length, 2);
  assert.equal(pairRate(fixes[0], "USD", "MYR"), 4.6176 / 1.1646);
  assert.equal(pairRate(fixes[0], "MYR", "USD"), 1.1646 / 4.6176);
  assert.equal(pairRate(fixes[0], "EUR", "JPY"), 185.74);
  assert.equal(pairRate(fixes[0], "EUR", "GBP"), null);
  assert.deepEqual(parseFixes({ base: "USD", rates: {} }, "2026-06-01", "2026-06-02"), []);
});

test("a missing basket constituent leaves the relevant strength blank and does not change the weights", () => {
  const rates = Object.fromEntries(CODES.map(code => [code, 1]));
  const fixes: Fix[] = [{ date: "2026-04-01", rates }, { date: "2026-04-02", rates: { ...rates, MYR: 0.9, SGD: 1.1 } }];
  const ranks = strength(fixes);
  const myr = ranks.find(row => row.code === "MYR")!.legs[0];
  const sgd = ranks.find(row => row.code === "SGD")!.legs[0];
  assert.ok(myr.returnPct! > 0);
  assert.ok(sgd.returnPct! < 0);
  assert.equal(myr.up, myr.peers);
  assert.equal(sgd.up, 0);
  fixes[1].rates = { ...fixes[1].rates, SGD: undefined };
  assert.equal(strength(fixes).find(row => row.code === "MYR")!.legs[0].returnPct, null);
  assert.equal(pairStats(fixes, "USD", "SGD").moves[0].returnPct, null);
});

function generatedSeries() {
  const fixes: Fix[] = [];
  const rates: Macro = [new Map(), new Map(), new Map()];
  const start = Date.UTC(2025, 0, 1);
  let previousYield = 4, vix = 22, oil = 80, price = 4.8;
  let driver = 0;
  for (let i = 0; i < 200; i++) {
    const date = dateKey(start + i * DAY);
    const yieldDelta = Math.sin(i * 0.28) * 0.03;
    const logVix = Math.sin(i * 0.39) * 0.015;
    const logOil = Math.cos(i * 0.13) * 0.009;
    previousYield += yieldDelta;
    vix *= Math.exp(logVix);
    oil *= Math.exp(logOil);
    rates[0].set(date, previousYield);
    rates[1].set(date, vix);
    rates[2].set(date, oil);
    price *= Math.exp(driver);
    fixes.push({ date, rates: { EUR: 1, USD: 1.2, MYR: price } });
    driver = yieldDelta * 0.04 + logVix * 0.05 + logOil * 0.03;
  }
  return { fixes, rates };
}

test("attribution leaves the test dates out of training and reconciles contributions to actual return", () => {
  const { fixes, rates } = generatedSeries();
  // A missing factor on one session drops that session and its neighbour.
  rates[0].delete(fixes.at(-5)!.date);
  const model = attribution(fixes, "USD", "MYR", rates, 20);
  assert.equal(model.status, "estimated");
  if (model.status !== "estimated") return;
  assert.equal(model.covered, 18);
  assert.ok(model.trainingEnd! < model.holdoutStart);
  assert.ok(model.holdoutEnd! < model.windowStart);
  assert.ok(model.driverTo! < model.windowEnd!);
  const total = model.terms.reduce((sum, x) => sum + x.effect, model.drift + model.residual + model.uncovered);
  assert.ok(Math.abs(total - model.observed) < 1e-10);
  assert.ok(model.oosR2VsZero! > 0.8);
});

test("a factor published in the selected session has no effect until a later FX session", () => {
  const { fixes, rates } = generatedSeries();
  const first = attribution(fixes, "USD", "MYR", rates, 5);
  rates[0].set(fixes.at(-1)!.date, 1000);
  assert.deepEqual(attribution(fixes, "USD", "MYR", rates, 5), first);
  for (const fix of fixes.slice(-12)) rates[0].delete(fix.date);
  assert.equal(attribution(fixes, "USD", "MYR", rates, 5).status, "insufficient");
});

test("news reaction crosses the ECB fixing in the correct European timezone without inventing future closes", () => {
  assert.equal(new Date(fixingTime("2026-06-02")).toISOString(), "2026-06-02T12:10:00.000Z");
  assert.equal(new Date(fixingTime("2026-12-02")).toISOString(), "2026-12-02T13:10:00.000Z");
  const fixes: Fix[] = [
    { date: "2026-06-01", rates: { EUR: 1, USD: 1, MYR: 4.4 } },
    { date: "2026-06-02", rates: { EUR: 1, USD: 1, MYR: 4.5 } },
  ];
  const before = newsReaction(fixes, Date.parse("2026-06-02T12:00:00Z"), "USD", "MYR");
  assert.equal(before?.from, "2026-06-01");
  assert.equal(before?.to, "2026-06-02");
  assert.ok(before!.returnPct > 0);
  assert.equal(newsReaction(fixes, Date.parse("2026-06-02T12:30:00Z"), "USD", "MYR"), null);
});

test("the main dashboard and World Field link to the independent FX screen", () => {
  for (const source of ["index.html", "worldfield.html"]) {
    const page = readFileSync(`${import.meta.dirname}/../legacy/public/${source}`, "utf8");
    assert.match(page, /href="\/fx\.html">FX分析/);
  }
  const fx = readFileSync(`${import.meta.dirname}/../legacy/public/fx.html`, "utf8");
  const fxStyle = readFileSync(`${import.meta.dirname}/../legacy/public/qaiz-shell.css`, "utf8");
  assert.match(fx, /<title>QAIZ FX<\/title>/);
  assert.match(fxStyle, /font-family:"Orbitron"/);
  assert.match(fx, /href="\/fonts\/orbitron-latin\.woff2"/);
  assert.match(fx, /id="fx-date"/);
  assert.match(fx, /src="\/fx\.js"/);
});
