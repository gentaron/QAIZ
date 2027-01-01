/** MCP から問いを引く。文と組み合わせ方は画面と同じ (public/question.mjs)。同じ番号なら同じ問いと同じ星になる */
import { QUESTIONS, makeQuestion } from "../../public/question.mjs";
import { ECONOMY_PREFIX, dollars } from "./economy.ts";

const fixed = (v: number, d: number) => v.toFixed(d);
const COUNTRY = new Intl.DisplayNames(["ja"], { type: "region" });
const words = {
  text: (i: number) => QUESTIONS[i], company: (c: { name: string }) => c.name, country: (c: string) => COUNTRY.of(c) ?? c, money: (v: number) => dollars(v),
  pct: (v: number, d = 1) => `${fixed(v, d)}%`, signed: (v: number) => `${v > 0 ? "+" : ""}${fixed(v, 1)}%`, yen: (v: number) => `${fixed(v, 1)}円`,
};

export async function drawQuestions(args: Record<string, unknown>, get: (path: string) => Promise<Response>, random: () => number = Math.random): Promise<string> {
  const count = args.count === undefined ? 1 : Number(args.count), seed = args.seed === undefined ? null : Number(args.seed);
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error("count は 1〜5");
  if (seed !== null && (!Number.isInteger(seed) || seed < 0 || seed > 999_999)) throw new Error("seed は 0〜999999");
  // 取れない部品があっても、数字の要らない問いは作れる
  const part = async (p: string) => { try { const r = await get(ECONOMY_PREFIX + p); return r.ok ? ((await r.json()) as { data: unknown }).data : undefined; } catch { return undefined; } };
  const [companies, world, rates, euro] = await Promise.all(["companies", "world", "us-rates", "euro"].map(part));
  return Array.from({ length: count }, (_, i) => {
    const q = makeQuestion(seed === null ? Math.floor(random() * 1_000_000) : (seed + i) % 1_000_000, { companies, world, rates, euro }, words);
    return [q.text, ...q.facts.map((f: { source: string; text: string; url: string }) => `${f.text} 出典 ${f.source} ${f.url}`), `https://minaeureka.fyi/question#${q.seed}`].join(" | ");
  }).join("\n");
}
