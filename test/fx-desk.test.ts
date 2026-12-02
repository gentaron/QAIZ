import { test } from "node:test";
import assert from "node:assert/strict";
import { captureFX, fxDesk, parseFXQuery } from "../src/fx/desk.ts";
import { CODES, DAY, dateKey } from "../src/fx/model.ts";
import { AnalyticsStore, kvPutIfAbsent } from "../src/storage.ts";
import type { Env } from "../src/types.ts";

const queryUrl = (params: string) => new URL("https://qaiz.test/api/fx?" + params);

test("FX query validates the currencies, cutoff, and historical date", () => {
  const now = Date.parse("2026-07-30T13:12:00Z");
  assert.equal(parseFXQuery(queryUrl("base=myr&quote=sgd&date=2026-07-30"), now).cutoff, now);
  assert.equal(parseFXQuery(queryUrl("date=2026-07-29"), now).cutoff, Date.parse("2026-07-29T23:59:59.999Z"));
  for (const invalid of [
    "base=USD&quote=USD", "base=toString", "quote=BTC", "date=2026-02-30",
    "date=2020-01-01", "date=2026-07-31", "horizon=2",
  ]) assert.throws(() => parseFXQuery(queryUrl(invalid), now), RangeError);
});

function fakeEnv() {
  const records = new Map<string, unknown>();
  const storage = {
    get(key: string | string[]) {
      return Promise.resolve(typeof key === "string" ? records.get(key)
        : new Map(key.filter(name => records.has(name)).map(name => [name, records.get(name)])));
    },
    put(key: string | Record<string, unknown>, value: unknown) {
      if (typeof key === "string") records.set(key, value);
      else for (const [name, item] of Object.entries(key)) records.set(name, item);
      return Promise.resolve();
    },
  };
  const store = new AnalyticsStore({ storage });
  const env = {
    STORE: {
      idFromName() { return "test"; },
      get() { return { fetch: (uri: string, init: RequestInit) => store.fetch(new Request(uri, init)) }; },
    },
  } as unknown as Env;
  return { env, records };
}

test("capture persists price history and observed news, then reads it without upstream requests", async (t) => {
  const { env, records } = fakeEnv();
  const now = Date.now();
  const today = dateKey(now);
  const yesterday = dateKey(now - DAY);
  const rates = Object.fromEntries(Array.from({ length: 520 }, (_, i) => [
    dateKey(now - (519 - i) * DAY),
    Object.fromEntries(CODES.filter(code => code !== "EUR").map((code, j) => [code, 1 + j + i / 2000])),
  ]));
  const sourceDate = new Date(now - DAY).toUTCString();
  const stub = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "api.frankfurter.dev") {
      assert.equal(url.searchParams.get("base"), "EUR");
      assert.ok(url.searchParams.get("symbols")!.includes("SGD"));
      return Response.json({ base: "EUR", rates });
    }
    if (url.hostname === "www.federalreserve.gov") {
      return new Response('<rss><channel><item><title>Fed monetary policy decision</title>' +
        '<link>https://www.federalreserve.gov/policy</link><pubDate>' + sourceDate +
        '</pubDate></item></channel></rss>', { headers: { "Content-Type": "text/xml" } });
    }
    return new Response("service unavailable", { status: 503 });
  });
  await captureFX(env, now);
  const requests = stub.mock.callCount();
  const query = parseFXQuery(queryUrl("base=USD&quote=MYR"), Date.now());
  const board = await fxDesk(env, query, Date.now());
  assert.equal(board.asOf, today);
  assert.equal(board.coverage.upstream, "ok");
  assert.equal(board.coverage.factors.filter(s => s.observations !== 0).length, 0);
  assert.ok(board.history.length > 250);
  assert.equal(board.ranking.length, 19);
  assert.equal(board.news.inputs?.world, "unavailable");
  assert.equal(board.news.inputs?.officialOk, 1);
  assert.equal(board.news.base[0].title, "Fed monetary policy decision");
  assert.equal(board.news.base[0].publishedAt.slice(0, 10), yesterday);
  assert.ok(board.news.base[0].observedAt > board.news.base[0].publishedAt);
  const past = parseFXQuery(queryUrl("date=" + yesterday), Date.now());
  const archived = await fxDesk(env, past, Date.now());
  assert.equal(archived.asOf, yesterday);
  assert.equal(archived.news.base.length, 0, "previous-day query cannot see a later collection");
  assert.equal(stub.mock.callCount(), requests, "public reads must not fetch from upstream");
  assert.ok(records.size > 10);
  await captureFX(env, now);
  assert.equal(stub.mock.callCount(), requests, "replaying that cron slot does not refetch");
});

test("write-once observations preserve the original payload", async () => {
  const { env, records } = fakeEnv();
  assert.equal(await kvPutIfAbsent(env, "snapshot", { n: 1 }), true);
  assert.equal(await kvPutIfAbsent(env, "snapshot", { n: 2 }), false);
  assert.deepEqual(records.get("snapshot"), { n: 1 });
});
