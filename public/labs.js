// 赤い粒の雲。触れると散って、元の形に戻る。見えていないとき・動きを減らす設定のときは描かない
(() => {
  const canvas = document.getElementById("cloud"), hero = document.getElementById("hero"), g = canvas.getContext("2d");
  const still = matchMedia("(prefers-reduced-motion:reduce)").matches;
  let W = 0, H = 0, dots = [], mx = -999, my = -999, t = 0, seen = true, running = false;

  function build() {
    const d = Math.min(devicePixelRatio || 1, 2);
    W = hero.clientWidth; H = hero.clientHeight;
    canvas.width = W * d; canvas.height = H * d; g.setTransform(d, 0, 0, d, 0, 0);
    const c = Object.assign(document.createElement("canvas"), { width: W, height: H }).getContext("2d", { willReadFrequently: true });
    const font = (n) => `900 ${n}px Archivo, "Arial Black", sans-serif`;
    let size = Math.min(W * 0.4, H * 0.42);
    c.font = font(size);
    size *= Math.min(1, Math.min(W * 0.9, 980) / c.measureText("HRCL").width);
    c.font = font(size); c.textAlign = "center"; c.textBaseline = "middle";
    c.fillText("HRCL", W / 2, H * 0.36);
    const px = c.getImageData(0, 0, W, H).data, gap = W < 700 ? 3 : 5;
    dots = [];
    for (let y = 0; y < H; y += gap) for (let x = 0; x < W; x += gap) if (px[(y * W + x) * 4 + 3] > 128) {
      // 最初から形の位置に置く。飛んできて組み上がる演出は、ページを開くたびのちらつきになる
      dots.push({ hx: x, hy: y, x, y, vx: 0, vy: 0, p: Math.random() * 6.28, c: Math.random() < 0.12 ? "#ffd7dd" : "#ff1f3d", s: gap * 0.66 });
    }
  }
  function draw() {
    g.clearRect(0, 0, W, H);
    for (const q of dots) {
      if (!still) {
        const tx = q.hx + Math.sin(t + q.p) * 1.3, ty = q.hy + Math.cos(t * 0.8 + q.p) * 1.3;
        const dx = q.x - mx, dy = q.y - my, r = dx * dx + dy * dy;
        if (r < 12000) { const f = (12000 - r) / 12000 * 2.4 / (Math.sqrt(r) + 1); q.vx += dx * f; q.vy += dy * f; }
        q.vx = (q.vx + (tx - q.x) * 0.022) * 0.86; q.vy = (q.vy + (ty - q.y) * 0.022) * 0.86;
        q.x += q.vx; q.y += q.vy;
      }
      g.fillStyle = q.c; g.fillRect(q.x, q.y, q.s, q.s);
    }
  }
  function frame() {
    if (!seen || document.hidden) { running = false; return; }
    t += 0.016; draw(); requestAnimationFrame(frame);
  }
  const start = () => { if (still) draw(); else if (!running) { running = true; requestAnimationFrame(frame); } };

  const at = (e) => { const r = canvas.getBoundingClientRect(); mx = e.clientX - r.left; my = e.clientY - r.top; };
  hero.addEventListener("pointermove", at); hero.addEventListener("pointerdown", at);
  for (const n of ["pointerleave", "pointerup", "pointercancel"]) hero.addEventListener(n, () => { mx = my = -999; });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) start(); }).observe(hero);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) start(); });
  addEventListener("resize", () => { if (hero.clientWidth !== W) { build(); start(); } });
  build(); start();
  document.fonts?.load("900 100px Archivo").then(() => { build(); start(); }).catch(() => {});
})();
