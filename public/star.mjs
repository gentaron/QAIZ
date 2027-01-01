/**
 * 星を 1 つずつ計算で描く。番号 (seed) が同じなら、いつでも同じ星になる。
 * 角の数・とがり方・ねじれ・長短・中の抜き・まわりの光を番号から決める。とっておく星は freshStar が、手元のどの星とも違う形を選ぶ。
 */
export function dice(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const STEPS = 240;
/** 中心からの長さを、角度ごとに並べたもの。2 つの星の間は、この数字を混ぜれば形がつながる */
export function starShape(seed) {
  const r = dice(seed), pick = (...xs) => xs[Math.floor(r() * xs.length)];
  const points = pick(4, 4, 4, 5, 5, 6, 6, 7, 8, 8, 9, 10, 12, 16), inner = points > 9 ? 0.34 + r() * 0.34 : 0.1 + r() * 0.34;
  // とがり: 1 でまっすぐな角、大きいほど細い光になる
  const sharp = 1 + r() * (points > 9 ? 1 : 2.6);
  // ねじりは奇数の角だけ、わずかに。4・6・8・12 本の腕をねじると、避けるべき紋章に似ることがある
  const twist = points % 2 && r() < 0.5 ? (r() - 0.5) * 0.5 : 0;
  const lift = points % 2 === 0 && r() < 0.62 ? 0.3 + r() * 0.5 : 1, tall = points <= 8 && r() < 0.35 ? 0.58 + r() * 0.3 : 1, turn = points === 4 || r() < 0.6 ? 0 : r() * 0.6;
  // 腕の長さを 1 本ずつ変える星。これで見分けのつく形が大きく増える
  const own = dice(seed ^ 0x51ed270b), uneven = own() < 0.72 && points > 4, arms = Array.from({ length: points }, () => (uneven ? 0.42 + own() * 0.58 : 1)); arms[Math.floor(own() * points)] = 1;
  const radius = Array.from({ length: STEPS }, (_, i) => {
    const at = ((i / STEPS) * points) % points, step = Math.round(at) % points, off = Math.abs(at - Math.round(at)) * 2;
    return inner * (lift < 1 ? 0.8 : 1) + ((uneven ? arms[step] : step % 2 ? lift : 1) - inner * (lift < 1 ? 0.8 : 1)) * Math.pow(1 - off, sharp);
  });
  // 中: そのまま / 星の抜き / 丸い穴
  const hole = pick(0, 0, 0, 0.42, 0.55, 0.68), eye = hole ? 0 : pick(0, 0, 0, inner * 0.55);
  const spark = r() < 0.55 ? pick(1, 2, 3, 4) : 0, first = r() * 6.283;
  const dots = Array.from({ length: spark }, (_, i) => ({ a: first + i * 2.39996, d: 0.8 + r() * 0.42, s: 0.05 + r() * 0.1 }));
  return { points, radius, twist, tall, turn, hole, eye, dots };
}
export const between = (a, b, t) => ({
  radius: a.radius.map((v, i) => v + (b.radius[i] - v) * t),
  ...Object.fromEntries(["twist", "tall", "turn", "hole", "eye"].map((k) => [k, a[k] + (b[k] - a[k]) * t])),
  dots: t < 0.5 ? a.dots.map((d) => ({ ...d, s: d.s * (1 - 2 * t) })) : b.dots.map((d) => ({ ...d, s: d.s * (2 * t - 1) })),
});
/** SVG の道筋。100 × 100 の中に収める。fill-rule は evenodd */
export function starPath(shape) {
  const { radius, twist, tall, turn, hole, eye, dots } = shape, n = (v) => (50 + v * 36).toFixed(1);
  const ring = (k) => "M" + radius.map((r, i) => { const a = (i / STEPS) * Math.PI * 2 + turn + twist * r - Math.PI / 2; return n(Math.cos(a) * r * k * tall) + " " + n(Math.sin(a) * r * k); }).join("L") + "Z";
  // まわりの小さな光。へりがくぼんだ菱形
  const dot = ({ a, d, s }) => { const x = Math.cos(a) * d, y = Math.sin(a) * d; return `M${n(x)} ${n(y - s)}Q${n(x)} ${n(y)} ${n(x + s)} ${n(y)}Q${n(x)} ${n(y)} ${n(x)} ${n(y + s)}Q${n(x)} ${n(y)} ${n(x - s)} ${n(y)}Q${n(x)} ${n(y)} ${n(x)} ${n(y - s)}Z`; };
  const round = (k) => `M${n(-k)} 50a${(k * 36).toFixed(1)} ${(k * 36).toFixed(1)} 0 1 0 ${(k * 72).toFixed(1)} 0a${(k * 36).toFixed(1)} ${(k * 36).toFixed(1)} 0 1 0 ${(-k * 72).toFixed(1)} 0Z`;
  return ring(1) + (hole > 0.05 ? ring(hole) : "") + (eye > 0.02 ? round(eye) : "") + dots.filter((d) => d.s > 0.004).map(dot).join("");
}

/** 見た目を 52 個の数字にする。輪郭 (傾きと縦長も込み) と、中の抜き・目・まわりの光 */
export function look(shape) {
  const { radius, tall, turn, hole, eye, dots } = shape, out = new Float64Array(52);
  for (let i = 0; i < STEPS; i++) {
    const a = (i / STEPS) * Math.PI * 2 + turn + shape.twist * radius[i], x = Math.cos(a) * radius[i] * tall, y = Math.sin(a) * radius[i];
    const k = Math.floor(((Math.atan2(y, x) / (Math.PI * 2) + 1) % 1) * 48) % 48; out[k] = Math.max(out[k], Math.hypot(x, y));
  }
  out[48] = hole * 4; out[49] = eye * 8; out[50] = dots.length * 1.2; out[51] = dots.length ? (dots[0].a % 6.283) / 2 : 0;
  return out;
}
/** 2 つの見た目の差。0 で同じ */
export const apart = (a, b) => { let d = 0; for (let i = 0; i < 52; i++) d += Math.abs(a[i] - b[i]); return d; };
/** これだけ離れていれば、並べたときに別の星と分かる */
export const CLEAR = 3.6;
/** 手元の星 (look の並び) のどれとも CLEAR 以上離れた番号を返す。seed から順に試す */
export function freshStar(seed, kept) {
  for (let i = 0; i < 5000; i++) { const n = (seed + Math.imul(i, 0x9e3779b1)) >>> 0, l = look(starShape(n)); if (kept.every((k) => apart(k, l) >= CLEAR)) return n; }
  throw new Error("星の形が足りない");
}
