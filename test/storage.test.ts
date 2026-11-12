import test from "node:test";
import assert from "node:assert/strict";
import {
  AnalyticsStore,
  PART_CHARS,
  kvGet,
  kvGetLarge,
  kvPut,
  kvPutLarge,
  loadRecordsWithSource,
  saveRecords,
} from "../src/storage.ts";
import type { Env, InstrumentRecord } from "../src/types.ts";

/**
 * Durable Object のストレージを Map で置き換えた偽物。
 * 実物と同じく 1 回の put/delete に渡せるキーは 128 個まで、1 値は 128 KiB まで
 * という制約を **強制する** — 制約を守っていないコードはここで落ちる。
 */
class FakeStorage {
  data = new Map<string, unknown>();
  writes = 0;
  private check(v: unknown) {
    const size = JSON.stringify(v ?? null).length * 2; // 最悪の 2 バイト/文字で見積もる
    if (size > 128 * 1024) throw new Error(`value too large: ${size}`);
  }
  async get(k: string | string[]): Promise<unknown> {
    if (Array.isArray(k)) {
      if (k.length > 128) throw new Error("too many keys");
      const m = new Map<string, unknown>();
      for (const key of k) if (this.data.has(key)) m.set(key, this.data.get(key));
      return m;
    }
    return this.data.get(k);
  }
  async put(k: string | Record<string, unknown>, v?: unknown): Promise<void> {
    if (typeof k === "string") {
      this.check(v);
      this.data.set(k, v);
      this.writes++;
      return;
    }
    const entries = Object.entries(k);
    if (entries.length > 128) throw new Error("too many keys");
    for (const [key, val] of entries) {
      this.check(val);
      this.data.set(key, val);
      this.writes++;
    }
  }
  async delete(k: string | string[]): Promise<boolean | number> {
    if (Array.isArray(k)) {
      if (k.length > 128) throw new Error("too many keys");
      let n = 0;
      for (const key of k) if (this.data.delete(key)) n++;
      return n;
    }
    return this.data.delete(k);
  }
  async list(opts: { prefix?: string }): Promise<Map<string, unknown>> {
    const m = new Map<string, unknown>();
    for (const [k, v] of [...this.data.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!opts.prefix || k.startsWith(opts.prefix)) m.set(k, v);
    }
    return m;
  }
}

function fakeEnv(): { env: Env; storage: FakeStorage } {
  const storage = new FakeStorage();
  const store = new AnalyticsStore({ storage });
  const stub = { fetch: (url: string, init?: RequestInit) => store.fetch(new Request(url, init)) };
  const env = {
    STORE: { idFromName: () => "id", get: () => stub },
  } as unknown as Env;
  return { env, storage };
}

/** 日本語を含む、分割が必要な大きさの値 */
function bigValue(n: number) {
  return Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`SYM${i}`, { nameJa: "日本語の銘柄名".repeat(5), x: i, xs: [i, i * 2, i * 3] }])
  );
}

test("分割保存: 128 KiB を超える値を往復できる (日本語を含む)", async () => {
  const { env, storage } = fakeEnv();
  const v = bigValue(3000);
  const parts = await kvPutLarge(env, "big", v);
  assert.ok(parts > 3, `分割されていない: ${parts}`);
  assert.deepEqual(await kvGetLarge(env, "big"), v);
  for (const [k, val] of storage.data) {
    if (k.startsWith("big#")) assert.ok((val as string).length <= PART_CHARS);
  }
});

test("分割保存: 値が縮んだら余った片を消す", async () => {
  const { env, storage } = fakeEnv();
  await kvPutLarge(env, "big", bigValue(3000));
  const before = [...storage.data.keys()].filter((k) => k.startsWith("big#")).length;
  await kvPutLarge(env, "big", bigValue(10));
  const after = [...storage.data.keys()].filter((k) => k.startsWith("big#")).length;
  assert.ok(before > 1);
  assert.equal(after, 1);
  assert.deepEqual(await kvGetLarge(env, "big"), bigValue(10));
});

test("分割保存: 片が欠けていたら壊れた値ではなく null を返す", async () => {
  const { env, storage } = fakeEnv();
  await kvPutLarge(env, "big", bigValue(3000));
  storage.data.delete("big#1");
  assert.equal(await kvGetLarge(env, "big"), null);
});

test("分割保存: 旧形式 (ヘッダでない素の値) はそのまま読める", async () => {
  const { env } = fakeEnv();
  await kvPut(env, "meta:v1", { generatedAt: "2026-01-01", sectors: [] });
  assert.deepEqual(await kvGetLarge(env, "meta:v1"), { generatedAt: "2026-01-01", sectors: [] });
});

test("レコード: 束ねて保存すると書き込み行数が銘柄数よりずっと少ない", async () => {
  const { env, storage } = fakeEnv();
  const records = Object.fromEntries(
    Array.from({ length: 850 }, (_, i) => [`S${i}`, { instrument: { symbol: `S${i}` }, pad: "x".repeat(4000) }])
  ) as unknown as Record<string, InstrumentRecord>;
  storage.writes = 0;
  await saveRecords(env, records);
  assert.ok(storage.writes < 850 / 3, `書き込み ${storage.writes} 行`);
  const { records: back, legacy } = await loadRecordsWithSource(env);
  assert.equal(legacy, false);
  assert.equal(Object.keys(back).length, 850);
});

test("レコード: 旧形式 rec:<symbol> から読み、保存時に旧キーを掃除する", async () => {
  const { env, storage } = fakeEnv();
  await kvPut(env, "rec:AAPL", { instrument: { symbol: "AAPL" } });
  await kvPut(env, "rec:MSFT", { instrument: { symbol: "MSFT" } });
  const first = await loadRecordsWithSource(env);
  assert.equal(first.legacy, true);
  assert.deepEqual(Object.keys(first.records).sort(), ["AAPL", "MSFT"]);

  await saveRecords(env, first.records, { dropLegacy: true });
  assert.equal([...storage.data.keys()].filter((k) => k.startsWith("rec:")).length, 0);
  const second = await loadRecordsWithSource(env);
  assert.equal(second.legacy, false);
  assert.deepEqual(Object.keys(second.records).sort(), ["AAPL", "MSFT"]);
  assert.equal(await kvGet(env, "rec:AAPL"), null);
});
