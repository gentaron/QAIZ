/**
 * 問いを作る。発表元のいまの数字と、数字の要らない問いを、番号 (seed) で組み合わせる。
 * 答え・因果・予測は作らない。数字は文の中で事実として示すだけにして、出典を添える。
 */
import { dice } from "./star.mjs";

/** c/d=会社, k/l=国, {rev}{day}{grow}=会社の数字, {infl}{jobless}{econ}=国の数字, {ten}=米 10 年金利, {yen}=1 ドルの円 */
export const QUESTIONS = [
  "{c}は3か月で{rev}を売り上げた。もし明日なくなったら、最初に困るのは誰だろう？",
  "{c}は1日におよそ{day}を売っている。その1%を好きに使えるなら、自分の町の何を変える？",
  "{c}の売上は1年で{grow}。みんなは、必要だから買っている？ 欲しいから買っている？",
  "{c}と{d}が、2社でひとつの店を出す。何の店になる？",
  "{c}がやっていなくて、自分なら明日できることは何だろう？",
  "{k}の物価は1年で{infl}変わった。自分の1週間で、いちばん値段が変わったものは何？",
  "{k}では、働きたい人の{jobless}が仕事を探している。仕事がなくなっても、続けたいことは何？",
  "{k}の経済は1年で{econ}動いた。お金が増えなくても「よくなった」と言えるのは、どんなとき？",
  "{k}ではよく売れて、{l}ではまったく売れないものは何だろう？",
  "10年お金を貸すと、いまは年{ten}つく。10年後の自分に貸すなら、何を貸す？",
  "1ドルは{yen}。値札がぜんぶ消えた世界では、何で払う？",
  "AIが答えをぜんぶ知っているとしたら、何を聞く？",
  "誰にも頼まれていないのに、ずっと続けていることは何？ それに払う人は、どこにいる？",
  "いちばん無駄だと思う出費をひとつ。やめたら、何がいっしょに消える？",
  "値段を10倍にしても、同じ人が買いに来るものは何だろう？",
  "100年続く店をつくるなら、毎年なにを捨てる？",
  "子どものころ夢中だった遊びを、仕事にするとしたら、誰が最初の客になる？",
  "いま当たり前すぎて、誰も疑っていないことは何だろう？",
  "役に立たないのに、捨てられないものは何？ それが役に立つ日は、どんな日？",
  "明日から説明書が禁止になったら、どの商品が生き残る？",
];
const ok = Number.isFinite;

/**
 * 番号から問いを 1 つ。data は { companies, world, rates, euro } (どれも無くてよい)。
 * words は言語ごとの部品: { text(i), company(c), country(code), money(usd), pct(v), signed(v), yen(v) }
 * @returns {{ seed: number, text: string, facts: { source: string, text: string, url: string }[] }}
 */
export function makeQuestion(seed, data, words) {
  const r = dice(seed), any = (xs) => xs[Math.floor(r() * xs.length)];
  const firms = (data.companies ?? []).map((c) => ({ c, p: c.quarter })).filter((x) => x.p && ok(x.p.revenue) && ok(x.p.revenueBefore) && x.p.revenueBefore > 0);
  const lands = Object.entries(data.world ?? {}).filter(([, v]) => v.inflation && v.unemployment && v.growth);
  const ten = data.rates?.yields.find((y) => y.tenor === "10年")?.value, usd = data.euro?.rates.USD, jpy = data.euro?.rates.JPY, yen = usd && jpy && usd.on === jpy.on ? jpy.value / usd.value : null;
  const can = QUESTIONS.map((q, i) => ({ q, i })).filter(({ q }) => (!/\{[cd]\}/.test(q) || firms.length > 1) && (!/\{[kl]\}/.test(q) || lands.length > 1) && (!q.includes("{ten}") || ok(ten)) && (!q.includes("{yen}") || ok(yen)));
  const { q, i } = any(can), put = {}, facts = [];
  if (q.includes("{c}")) {
    const a = any(firms), b = any(firms.filter((x) => x !== a)), days = Math.round((Date.parse(a.p.end) - Date.parse(a.p.start)) / 86_400_000) + 1;
    Object.assign(put, { c: words.company(a.c), d: words.company(b.c), rev: words.money(a.p.revenue), day: words.money(a.p.revenue / days), grow: words.signed((a.p.revenue / a.p.revenueBefore - 1) * 100) });
    if (/\{(rev|day|grow)\}/.test(q)) facts.push({ source: "SEC EDGAR", text: `${put.c} ${a.p.start} – ${a.p.end}`, url: a.c.url });
  }
  if (q.includes("{k}")) {
    const a = any(lands), b = any(lands.filter((x) => x !== a)), of = /\{infl\}/.test(q) ? a[1].inflation : /\{jobless\}/.test(q) ? a[1].unemployment : a[1].growth;
    Object.assign(put, { k: words.country(a[0]), l: words.country(b[0]), infl: words.signed(a[1].inflation.value), jobless: words.pct(a[1].unemployment.value), econ: words.signed(a[1].growth.value) });
    if (/\{(infl|jobless|econ)\}/.test(q)) facts.push({ source: "World Bank WDI (CC BY 4.0)", text: `${put.k} ${of.year}`, url: `https://data.worldbank.org/country/${a[0].toLowerCase()}` });
  }
  if (q.includes("{ten}")) { put.ten = words.pct(ten, 2); facts.push({ source: "FRB H.15", text: data.rates.on, url: "https://www.federalreserve.gov/releases/h15/" }); }
  if (q.includes("{yen}")) { put.yen = words.yen(yen); facts.push({ source: "ECB statistics", text: jpy.on, url: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html" }); }
  return { seed, text: words.text(i).replace(/\{(\w+)\}/g, (_, k) => put[k]), facts };
}
