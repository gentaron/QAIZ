/**
 * リスクの計算と、心の点検表 (qaiz_risk)。使う人が頼んだときだけ動く。
 *
 * 計算は、利用者が入れた数字の四則演算と確率だけ。銘柄・方向・時期・適切な割合は言わない。
 * 点検表は自前の文章で、医療の助言ではない。
 */

type Args = Record<string, unknown>;
const NOTE = "入力した数字の計算だけ。売買の推奨でも投資助言でもない";
const fmt = (n: number, d = 2) => n.toLocaleString("en-US", { maximumFractionDigits: d });

function num(a: Args, key: string, min: number, max: number): number {
  const v = Number(a[key]);
  if (a[key] === undefined || a[key] === null || a[key] === "" || !Number.isFinite(v) || v <= min || v > max) throw new Error(`${key} は ${min} より大きく ${max} 以下の数で`);
  return v;
}

/** n 回のうち、負けが k 回以上続く場面が 1 度でもある確率 (各回が独立で、負ける確率が同じと仮定) */
export function streakProbability(n: number, k: number, lose: number): number {
  // state[i] = まだ起きていなくて、いま i 連敗中の確率
  let state = new Array<number>(k).fill(0);
  state[0] = 1;
  let hit = 0;
  for (let t = 0; t < n; t++) {
    const next = new Array<number>(k).fill(0);
    for (let i = 0; i < k; i++) {
      next[0] += state[i] * (1 - lose);
      if (i + 1 === k) hit += state[i] * lose; else next[i + 1] += state[i] * lose;
    }
    state = next;
  }
  return hit;
}

const CHECK: Record<string, string[]> = {
  before: ["始める前の点検", "やめる条件を、数字で 1 行に書いたか", "その損が出ても、生活費と睡眠は変わらないか", "昨日の損を取り返すために始めようとしていないか", "反対の意見を 1 つ、いちばん強い形で言えるか", "明日の朝の自分に理由を説明できるか"],
  loss: ["損をした直後の点検", "まず画面を閉じて、時間を決めて離れる。決めるのは落ち着いてから", "決めたとおりに負けたのか、決まりを破って負けたのか。直すのは後の方だけ", "次の大きさを、いつもより増やそうとしていないか", "起きたことと、自分への評価を分けて書く", "次に触る時刻を先に決める"],
  overload: ["やりすぎの点検", "見る回数を数える。増えていれば、見る時刻を 1 日の中で決める", "理由を言えない操作が続いていないか", "情報を足すほど迷うなら、足すのをやめる", "食事・睡眠・人との約束を削っていないか", "削っているなら、今日は何もしないことを選べるか"],
};

export function risk(a: Args): string {
  switch (a.mode) {
    case "size": {
      const equity = num(a, "equity", 0, 1e15), pct = num(a, "risk_percent", 0, 100), entry = num(a, "entry", 0, 1e12), stop = num(a, "stop", 0, 1e12);
      if (entry === stop) throw new Error("entry と stop が同じ");
      const loss = equity * pct / 100, per = Math.abs(entry - stop), qty = loss / per;
      return `損の上限 ${fmt(loss)} (元手 ${fmt(equity)} の ${fmt(pct)}%) | 1 単位の損 ${fmt(per, 8)} | 上限に届く数量 ${fmt(qty, 6)} 単位 (総額 ${fmt(qty * entry)}・元手の ${fmt(qty * entry / equity, 2)} 倍) | 手数料と、stop で約定しない場合の追加の損は入っていない | ${NOTE}`;
    }
    case "recover": {
      const loss = num(a, "loss_percent", 0, 99.99);
      return `${fmt(loss)}% 減ったら、元に戻すには +${fmt((1 / (1 - loss / 100) - 1) * 100)}% が要る | ${NOTE}`;
    }
    case "streak": {
      const win = num(a, "win_percent", 0, 99.99), n = Math.floor(num(a, "trades", 0, 10_000)), k = Math.floor(num(a, "streak", 0, 100));
      if (n < 1 || k < 1) throw new Error("trades と streak は 1 以上");
      return `勝率 ${fmt(win)}% で ${n} 回: ${k} 連敗以上が 1 度は起きる確率 ${fmt(streakProbability(n, k, 1 - win / 100) * 100, 1)}% | 毎回が独立で勝率が一定という仮定。現実はもっと偏る | ${NOTE}`;
    }
    case "check": {
      const list = CHECK[String(a.topic ?? "before")];
      if (!list) throw new Error("topic は before / loss / overload のどれか");
      return [`${list[0]} (医療の助言ではない)`, ...list.slice(1).map((x, i) => `${i + 1}. ${x}`), "お金や気持ちのことで日常が回らない状態が続くなら、身近な人か、住んでいる地域の相談窓口・専門家へ"].join("\n");
    }
    default: throw new Error("mode は size / recover / streak / check のどれか");
  }
}
