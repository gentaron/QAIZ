import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OTHERS, base, script, spoken, translate, wanted, words } from "../scripts/i18n.ts";
import { LANGS, WORLD } from "../scripts/site-shell.ts";
import { QUESTIONS, makeQuestion } from "../public/question.mjs";
import { between, starPath, starShape } from "../public/star.mjs";

const pub = `${import.meta.dirname}/../public/`, read = (f: string) => readFileSync(pub + f, "utf8");
const slots = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();

test("言葉: 10 の言葉すべてで、訳の抜け・差し込みのずれ・日本語の残りが無い", () => {
  assert.equal(OTHERS.length, 10);
  const need = wanted();
  for (const lang of OTHERS) {
    const w = words(lang);
    for (const s of need) { assert.ok(w[s]?.trim(), `${lang}: ${s}`); assert.equal(slots(w[s]), slots(s), `${lang}: ${s}`); assert.doesNotMatch(w[s], /[<>"]/, `${lang}: ${s}`); }
    assert.doesNotMatch(Object.values(w).join(""), /[ぁ-んァ-ヶ]/, lang);
  }
});

test("言葉: 書き出したページが訳と一致し、行き先がその言葉の中に閉じる", () => {
  for (const lang of OTHERS) {
    assert.equal(read(`i18n/${lang}.js`), script(lang), `npm run export:shell (${lang})`);
    for (const f of WORLD) {
      const html = read(`${lang}/${f}`);
      assert.equal(html, translate(f, lang), `npm run export:shell (${lang}/${f})`);
      assert.ok(html.includes(`<html lang="${lang}"`)); assert.equal(html.includes('dir="rtl"'), lang === "ar");
      const body = html.replace(/<details class="langs">[\s\S]*?<\/details>/, "");
      assert.doesNotMatch(body, /[ぁ-んァ-ヶ]/, `${lang}/${f} に日本語が残っている`);
      assert.doesNotMatch(body, /href="\/(question|labs)?"/, `${lang}/${f}`);
    }
    // 日本語の資料が要る部分と、日本語の規約に同意する購入ボタンは置かない
    assert.doesNotMatch(read(`${lang}/pass.html`), /id="pass-buy"/); assert.ok(read(`${lang}/pass.html`).includes('href="/pass#buy"'));
  }
  assert.equal(Object.keys(LANGS).length, 11);
  // わざと訳を欠かすと止まる
  assert.throws(() => translate("question.html", "en", {}), /訳が無い/);
  assert.ok(base("index.html").includes('id="coins"'));
});

const data = {
  companies: [["NVDA", 115e9, 57e9], ["KO", 13e9, 12e9], ["V", null, null]].map(([ticker, revenue, revenueBefore]) => ({ ticker, name: ticker, url: "https://www.sec.gov/x", quarter: { start: "2026-07-01", end: "2026-09-30", revenue, revenueBefore } })),
  world: Object.fromEntries(["US", "JP"].map((c) => [c, { growth: { year: "2025", value: 1.2 }, inflation: { year: "2025", value: 3.2 }, unemployment: { year: "2025", value: 2.5 }, gdp: null }])),
  rates: { on: "2026-12-30", yields: [{ tenor: "10年", value: 5.06 }] }, euro: { rates: { USD: { value: 1.0585, on: "2026-12-31" }, JPY: { value: 172.11, on: "2026-12-31" } } },
};
const plain = { text: (i: number) => QUESTIONS[i], company: (c: any) => c.ticker, country: (c: string) => c, money: (v: number) => `${Math.round(v)}ドル`, pct: (v: number, d = 1) => v.toFixed(d) + "%", signed: (v: number) => (v > 0 ? "+" : "") + v.toFixed(1) + "%", yen: (v: number) => v.toFixed(1) + "円" };

test("問い: 番号が同じなら同じ問い。数字を使う問いには出典が付き、無い数字では作らない", () => {
  const seen = new Set<string>();
  for (let seed = 0; seed < 3000; seed++) {
    const q = makeQuestion(seed, data, plain);
    assert.deepEqual(q, makeQuestion(seed, data, plain));
    assert.doesNotMatch(q.text, /[{}]|undefined|NaN|null|Infinity/, q.text);
    assert.match(q.text, /？$/);
    assert.ok(!/ドル。|%|円。/.test(q.text.replace("その1%を", "")) || q.facts.length > 0, q.text);
    assert.doesNotMatch(q.text, /\bV\b/);
    seen.add(q.text);
  }
  assert.equal(seen.size, 29, "20 の型すべてが、会社・国を入れ替えて出る");
  for (let seed = 0; seed < 300; seed++) { const q = makeQuestion(seed, {}, plain); assert.deepEqual(q.facts, []); assert.doesNotMatch(q.text, /[{}]/); }
});

test("星: 番号ごとに形が違い、枠に収まり、偶数の腕をねじらない", () => {
  const shapes = new Set<string>();
  for (let seed = 0; seed < 800; seed++) {
    const s = starShape(seed), d = starPath(s);
    assert.doesNotMatch(d, /NaN|undefined/); shapes.add(d);
    const tips = s.radius.filter((v: number, i: number) => v > s.radius[(i + 239) % 240] && v >= s.radius[(i + 1) % 240]).length;
    if (tips % 2 === 0) assert.equal(s.twist, 0, `seed ${seed}`);
  }
  assert.equal(shapes.size, 800);
  assert.equal(starPath(between(starShape(1), starShape(2), 1)).slice(0, 200), starPath(starShape(2)).slice(0, 200));
  assert.ok(spoken().length > 50);
});

test("問い: MCP からも同じ番号で同じ問いが出て、部品が閉じていても数字の要らない問いで答える", async () => {
  const { drawQuestions } = await import("../src/fast/question.ts");
  const parts: Record<string, unknown> = { companies: data.companies, world: data.world, "us-rates": data.rates, euro: data.euro };
  const get = async (p: string) => Response.json({ data: parts[p.split("/").at(-1)!] });
  assert.equal(await drawQuestions({ seed: 7 }, get), await drawQuestions({ seed: 7 }, get));
  assert.equal((await drawQuestions({ seed: 7, count: 3 }, get)).split("\n").length, 3);
  assert.match(await drawQuestions({}, async () => new Response("{}", { status: 451 })), /？.*question#\d+$/);
  await assert.rejects(drawQuestions({ count: 9 }, get));
});
