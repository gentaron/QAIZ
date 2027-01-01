/**
 * 問いを作る。
 *
 * 問いのDNA: 本当にあった変な事実 1 つと、そこから取り出した「問いの型」を組にしたもの。型は、別の言葉にも当てられる。
 *   - そのまま読む (事実 → 自分に返ってくる問い)
 *   - 使う人の言葉に当てる (on の {t})
 *   - 2 つをかけ合わせる (2 つの話の裏にある、同じことを問う)
 * どれにも、いちばん強い反論を付ける (gentaron/one-question-research の決まりを受け継ぐ)。
 *
 * 数字の問い (mine): 会社の決算を総当たりして、食い違いを探す。答え・因果・予測は作らない。
 * 文は人が確かめた型だけで、ここでは AI を動かさない。MCP からは、この型を使う人の AI に渡す (src/fast/question.ts)。
 */
import { dice } from "./star.mjs";

const ok = Number.isFinite;
/** 型の仲間。網の線は、同じ型・同じ仲間・親子で結ぶ */
export const TAGS = { missing: "まだ無いもの", rule: "決まりごと", crowd: "みんなの動き", measure: "数え方", view: "見え方" };
/** fact=確かめた事実, src=出どころ, q=問い, on=使う人の言葉に当てる型, noun=題材の短い名前, counter=いちばん強い反論 */
export const GENES = {
  can: { tag: "missing", noun: "缶づめ", fact: "缶づめの特許は1810年。缶切りの特許は、その45年後だった。", src: "P. Durand 1810 / R. Yeates 1855",
    q: "いま、開ける道具が無いまま配られているものは何？", on: "「{t}」の世界で、缶はもうあるのに、缶切りがまだ無いところはどこ？", counter: "はじめの缶は、のみとかなづちで足りていた。道具が無いのは、まだ誰も困っていないからかもしれない。" },
  suitcase: { tag: "missing", noun: "車輪つきのかばん", fact: "人が月を歩いたのは1969年。車輪つきの旅行かばんが広まったのは、そのあとだった。", src: "B. Sadow, US 3,653,474 (1972)",
    q: "全員が重いと思いながら、黙って持ち上げているものは何？", on: "「{t}」で、みんなが黙って我慢していて、車輪をつけるだけで済むところはどこ？", counter: "車輪だけでは足りない。平らな床と遠い搭乗口がそろって、はじめて要るものになった。" },
  box: { tag: "missing", noun: "コンテナ", fact: "荷物を同じ形の箱に入れて運ぶようになると、港で荷を積みおろす仕事は大きく減った。", src: "El-Sahli & Upward 2017",
    q: "大きさをそろえるだけで、要らなくなる仕事はどれ？", on: "「{t}」で、まだ大きさも形もばらばらなものは何？ そろえたら、誰の仕事が消える？", counter: "そろえる話し合いには何年もかかる。先に得をする人がいないと、始まらない。" },
  fine: { tag: "rule", noun: "遅刻の罰金", fact: "保育園が迎えの遅刻に罰金をつけたら、遅れる親が増えた。罰金をやめても、元には戻らなかった。", src: "Gneezy & Rustichini 2000",
    q: "お金を払ったとたん、謝らなくてよくなったことは何？", on: "「{t}」にお金や点数をつけたせいで、消えてしまった気づかいは何？", counter: "罰金が安すぎただけで、もっと高ければ減ったのかもしれない。" },
  kilo: { tag: "rule", noun: "1キロの原器", fact: "1キロの基準だった金属は、100年で写しと約50マイクログラムずれた。決まりの上では、それでもちょうど1キロだった。", src: "BIPM 1889–2019",
    q: "ずれているのに、決まりだから正しいことになっているものは何？", on: "「{t}」でみんなが合わせている基準は、そもそも誰が、何に合わせて決めた？", counter: "基準は正しくなくていい。全員が同じものを使うことに意味がある。" },
  tomato: { tag: "rule", noun: "トマトの裁判", fact: "1893年、アメリカの最高裁はトマトを野菜だと決めた。輸入の税が、野菜にはかかり、果物にはかからなかったから争いになった。", src: "Nix v. Hedden 1893",
    q: "呼び名が変わるだけで、お金が動くものは何？", on: "「{t}」の呼び名をひとつ変えたら、誰がお金を払うことになる？", counter: "名前が先ではない。払わせたい人が先にいて、名前はあとから選ばれる。" },
  ants: { tag: "crowd", noun: "働かないアリ", fact: "全員が一斉に働くアリの巣より、休んでいるアリがいる巣のほうが長く残る。そういう計算がある。", src: "Hasegawa et al. 2016",
    q: "あなたの周りの「何もしていない人」がいなくなったら、何が先に壊れる？", on: "「{t}」から、いちばん無駄に見える部分を消したら、半年後に何が困る？", counter: "休みが役に立つのは、ほかの誰かが疲れるとき。疲れない仕組みなら、ただの余りになる。" },
  jam: { tag: "crowd", noun: "先頭のない渋滞", fact: "輪になった道を22台で走るだけで、渋滞は生まれた。事故も信号も、先頭の犯人もいなかった。", src: "Sugiyama et al. 2008",
    q: "誰も悪くないのに、毎日起きている困りごとは何？", on: "「{t}」の待ち時間で、原因の人がどこにもいないのはどこ？", counter: "車を減らせば消える。犯人はいなくても、原因はある。" },
  road: { tag: "crowd", noun: "増やした道", fact: "道を1本増やすと、全員の到着が遅くなることがある。", src: "Braess 1968",
    q: "便利にしたせいで、みんなが遅くなったものは何？", on: "「{t}」から近道をひとつ消すとしたら、全員が速くなるのはどれ？", counter: "遅くなるのは、全員が自分の都合だけで道を選ぶとき。ゆずり合えるなら起きない。" },
  coast: { tag: "measure", noun: "海岸線", fact: "海岸線は、短いものさしで測るほど長くなる。", src: "Mandelbrot 1967",
    q: "細かく見るほど、増えていくものは何？", on: "「{t}」で、細かく測るほど増えて、終わりが見えなくなるものは何？", counter: "使い道が決まれば、ものさしも決まる。長さが定まらないのは、目的が無いときだけ。" },
  friends: { tag: "measure", noun: "友だちの数", fact: "友だちの友だちは、平均すると自分より友だちが多い。ほとんどの人がそうなる。", src: "Feld 1991",
    q: "自分だけ足りないと感じるとき、足りないのは自分？ それとも、数え方？", on: "「{t}」で、目立つものばかり数えているせいで、間違って見えていることは何？", counter: "数え方のせいだと分かっても、本当に足りない人はいる。" },
  cards: { tag: "measure", noun: "よく切ったトランプ", fact: "よく切ったトランプの並びは、ほぼ間違いなく、人類の歴史で1度も出たことがない。", src: "52! ≈ 8.07 × 10^67",
    q: "世界で初めてのことが毎日起きているのに、なぜ誰も驚かない？", on: "「{t}」で、毎回ちがうのに「いつもと同じ」で片づけているものは何？", counter: "珍しいだけでは価値にならない。意味のある並びだけが、人を驚かせる。" },
  rainbow: { tag: "view", noun: "虹", fact: "虹の場所は、見る人の目の位置で決まる。となりの人が見ているのは、別の雨粒が作った虹。", src: "Descartes 1637",
    q: "同じものを見ていると思い込んで、別のものを見ている相手は誰？", on: "「{t}」という言葉で、自分と相手が別のものを思い浮かべているのはどこ？", counter: "ずれていても話が通じるなら、それは同じものと呼んでいい。" },
  map: { tag: "view", noun: "世界地図", fact: "丸い地球を平らな紙に、形も広さも正しく描く方法は無い。", src: "Gauss 1827",
    q: "何かを正しく見せるために、わざと間違えているのはどこ？", on: "「{t}」を1枚の紙で説明するとき、必ずうそになるのはどこ？", counter: "うその場所を全員が知っているなら、それはうそではなく約束。" },
  pole: { tag: "view", noun: "北極点", fact: "北極点に立つと、どちらを向いても南になる。", src: "90°N",
    q: "着いたとたん、進む向きが1つしか無くなる目標は何？", on: "「{t}」を極めきった人には、次に何が残る？", counter: "向きは1つでも、道は数えきれない。" },
  speaker: { tag: "view", noun: "最後の話し手", fact: "アラスカのエヤク語を母語にする最後の1人が、2008年に亡くなった。", src: "Marie Smith Jones 1918–2008",
    q: "話す相手がいなくなった言葉は、まだ言葉？", on: "「{t}」について、自分がいなくなったら誰も知らなくなることは何？", counter: "録音と辞書が残れば、あとから学んだ人がまた話し始める。" },
};
export const GENE_IDS = Object.keys(GENES);
/** 2 つの話をかけ合わせた子どもの問い */
export const PAIR = { q: "「{a}」と「{b}」。この2つの裏で、同じことが起きているとしたら、それは何？", counter: "似て見えるだけで、つながりは無いのかもしれない。" };
/** 会社の数字から見つけた食い違い */
export const MINED = {
  shrink: { q: "{c}の売上は1年で{grow}、利益は{pgrow}。減った分のお金は、消えた？ それとも、誰かの売上になった？", counter: "株の値動きや税金の計算で減っただけなら、誰の手にも渡っていない。" },
  size: { q: "{d}は{c}の{r}倍売って、残った利益は{c}より少ない。それでも{d}が商売をくら替えしないのは、なぜ？", counter: "くら替えできないだけかもしれない。売り場も人も、いまの商売のために作ってある。" },
  thin: { q: "100ドル売って残るのは、{c}が{mc}ドル、{d}が{md}ドル。お客にとってありがたいのは、どっち？", counter: "残ったお金は、次の商品の元手にもなる。薄いほどお客のため、とは限らない。" },
  leap: { q: "{c}の利益は1年で{times}倍。売上は{grow}。比べる年を1つずらしても、まだすごい？", counter: "前の年に一度きりの費用があったとしても、いま稼いでいることは変わらない。" },
  pace: { q: "{c}の3か月の売上は、1年前より{add}多い。増えた分だけで、{d}の売上の{r}倍。そのお金は、1年前は何に使われていた？", counter: "新しく借りたお金や刷られたお金なら、もとの使い道は無い。" },
};
/** 訳の要る文ぜんぶ (scripts/i18n.ts が抜けを調べる) */
export const TEXTS = [PAIR.q, PAIR.counter, ...Object.values(TAGS), ...Object.values(GENES).flatMap((x) => [x.noun, x.fact, x.q, x.on, x.counter]), ...Object.values(MINED).flatMap((x) => [x.q, x.counter])];

const days = (p) => Math.round((Date.parse(p.end) - Date.parse(p.start)) / 86_400_000) + 1;
const pct = (now, before) => (now / before - 1) * 100;

/**
 * いまの数字を総当たりして、食い違いを探す。強いものから順に返す。
 * 比べるのは、期間の長さがそろった 3 か月決算どうしだけ。赤字や欠けた値は使わない。
 * @returns {{ looked: number, found: { kind: string, score: number, a?: any, b?: any, n: Record<string, number> }[] }}
 */
export function mine(data) {
  const firms = (data.companies ?? []).filter((c) => { const p = c.quarter; return p && ok(p.revenue) && ok(p.revenueBefore) && p.revenueBefore > 0 && Math.abs(days(p) - 91) <= 9; });
  const gains = (c) => ok(c.quarter.income) && c.quarter.income > 0;
  const found = []; let looked = 0;
  const add = (kind, score, at, n) => found.push({ kind, score, ...at, n });
  for (const c of firms) {
    const p = c.quarter; looked += 2;
    if (!gains(c) || !ok(p.incomeBefore) || p.incomeBefore <= 0) continue;
    const g = pct(p.revenue, p.revenueBefore), i = pct(p.income, p.incomeBefore);
    if (g >= 3 && i <= -2) add("shrink", g - i, { a: c }, { g, i });
    if (g >= 3 && i >= 40 && i >= g * 2.5) add("leap", i / 4, { a: c }, { g, times: p.income / p.incomeBefore });
  }
  for (const a of firms) for (const b of firms) {
    if (a === b) continue; looked += 3;
    const p = a.quarter, q = b.quarter, more = p.revenue - p.revenueBefore;
    if (more > q.revenue) add("pace", 20 * Math.min(3, more / q.revenue), { a, b }, { more, r: more / q.revenue });
    if (!gains(a) || !gains(b)) continue;
    const r = q.revenue / p.revenue, ma = p.income / p.revenue * 100, mb = q.income / q.revenue * 100;
    if (r >= 1.8 && p.income > q.income) add("size", 12 * r, { a, b }, { r });
    if (ma >= 25 && mb <= 6 && q.revenue >= 50e9) add("thin", ma - mb, { a, b }, { ma, mb });
  }
  return { looked, found: found.sort((x, y) => y.score - x.score || (x.kind + x.a.ticker + (x.b?.ticker ?? "") < y.kind + y.a.ticker + (y.b?.ticker ?? "") ? -1 : 1)) };
}
const fill = (text, put) => text.replace(/\{(\w+)\}/g, (_, k) => put[k]);
/** 型をひとつ選んでから、その型の強いほう 4 件の中から選ぶ。件数の多い型ばかりにならないようにする */
function pick(found, any) { const kind = any([...new Set(found.map((x) => x.kind))].sort()); return any(found.filter((x) => x.kind === kind).slice(0, 4)); }

/**
 * 会社の数字から問いを 1 つ。見つからなければ null。同じ番号と同じ数字なら同じ問い。
 * words は言語ごとの部品: { text(文), company(c), money(usd), signed(v), num(v, 桁) }
 */
export function numberQuestion(seed, data, words) {
  const r = dice(seed), any = (xs) => xs[Math.floor(r() * xs.length)], { found, looked } = mine(data);
  if (!found.length) return null;
  const { kind, a, b, n } = pick(found, any), T = MINED[kind], put = { c: words.company(a) };
  if (b) put.d = words.company(b);
  if (ok(n.g)) put.grow = words.signed(n.g); if (ok(n.i)) put.pgrow = words.signed(n.i);
  if (ok(n.times)) put.times = words.num(n.times, 1); if (ok(n.more)) put.add = words.money(n.more); if (ok(n.r)) put.r = words.num(n.r, 1);
  if (ok(n.ma)) put.mc = words.num(n.ma, 0); if (ok(n.mb)) put.md = words.num(n.mb, 0);
  return { kind, looked, text: fill(words.text(T.q), put), counter: words.text(T.counter), facts: [a, b].filter(Boolean).map((c) => ({ source: "SEC EDGAR", text: `${words.company(c)} ${c.quarter.start} – ${c.quarter.end}`, url: c.url })) };
}

/** 使う人の言葉。1 行・40 字までにし、型の差し込みを壊す文字を除く */
export const cleanTheme = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f{}<>「」]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
/**
 * 型から問いを組む。genes は 1 つか 2 つ。
 * 1 つ: 事実と問い (theme があれば、その言葉に当てる) / 2 つ: 両方の事実を並べ、裏で起きている同じことを問う
 */
export function express(genes, theme, text) {
  const [a, b] = genes.map((g) => GENES[g]), t = cleanTheme(theme);
  const ask = b ? text(PAIR.q).replace("{a}", () => text(a.noun)).replace("{b}", () => text(b.noun)) : t ? text(a.on).replace("{t}", () => t) : text(a.q);
  return { genes, theme: b ? "" : t, fact: text(a.fact) + (b ? "\n" + text(b.fact) : ""), src: a.src + (b ? " / " + b.src : ""), text: ask, counter: text(b ? PAIR.counter : a.counter) };
}
/** とっておいた 2 つの問いのつながり。強い順に: 親子 3、同じ型 2、同じ言葉 2、型の仲間 1。無ければ 0 */
export function kinship(x, y) {
  const same = x.genes.filter((g) => y.genes.includes(g));
  if (same.length && x.genes.length !== y.genes.length) return { weight: 3, why: "parent", gene: same[0] };
  if (same.length) return { weight: 2, why: "gene", gene: same[0] };
  if (x.theme && x.theme === y.theme) return { weight: 2, why: "theme" };
  const tag = GENES[x.genes.at(-1)].tag;
  return tag === GENES[y.genes.at(-1)].tag ? { weight: 1, why: "tag", tag } : { weight: 0, why: "" };
}
