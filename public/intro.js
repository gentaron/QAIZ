/*
 * アイコンが動く幕開き。スマホのホーム画面から開いたときに OS が出す止まったアイコンを、同じ場所・同じ絵で引き継いで動かす。
 * 左上の HRCL を押したときも出す。1 回 1.5 秒ほどで、触れば飛ばせる。動きを減らす設定では出さない。
 * 描く前に幕を下ろすため、<head> で先に読む (defer にしない)。
 */
(() => {
  "use strict";
  const KEY = "hrcl-intro", root = document.documentElement;
  const get = () => { try { return sessionStorage.getItem(KEY); } catch { return "seen"; } };
  const set = (v) => { try { sessionStorage.setItem(KEY, v); } catch { /* 残せない端末では、ただ出さない */ } };
  /** [左, 右, 屋根の上, 影の始まり]。public/hrcl-mark-512.png と同じ寸法 */
  const BUILDINGS = [[0, 150, 450, 115], [150, 295, 390, 260], [295, 415, 330, 380], [415, 512, 270, 477]];
  const LETTERS = [
    "M33.75 61.75L33.75 70.75L46.75 75.25L46.75 228L33.75 232.25L33.75 241.5L83.5 241.5L83.5 232.25L71.75 229L70.5 228L70.5 157L71.25 156.25L111.5 156.25L112.5 157.5L112.5 227.25L111 229L101.5 231.25L99.25 232.5L99.25 241.25L149.25 241.5L149.25 232.25L137.5 229L136 227.25L136.25 75.25L149.25 70.75L149.25 61.75L99.25 62L99.5 71L111 74.25L112.5 75.75L112.5 140.5L111.75 141.75L70.5 141.25L70.5 75.25L83.5 70.75L83.5 62Z",
    "M155.25 61.5L155 71L166.75 74.25L168 75.5L168 227.5L167.25 228.75L155.75 232.5L155.75 241.25L204.75 241.25L204.75 232.5L191.75 228L191.75 166L204 165.5L205 166.5L232.75 241.25L265.25 241.75L265.75 232.5L256 229L254.5 227.75L227.75 163L228.75 161L236 155.25L240.5 149L243.75 142L246.75 130.25L248 118.25L247.5 100L245.5 89.75L241.25 79.5L237.75 74.5L230.25 68L223.75 64.75L214.75 62.25L207.25 61.5ZM192.5 76L204.5 76L213.25 78L219 82.75L221.25 86.75L223 92.5L224.5 105.25L224.5 120L222 136.75L220.25 141.25L217.5 145.25L213.5 148.5L208.25 150.5L191.75 150.5L191.75 76.75Z",
    "M322.75 60L310.75 62.25L301.5 66.75L293.25 73.75L285.25 85L278.5 101.5L275 116.5L272.5 140.25L272.25 161L274 182.25L277.25 198.25L283 214.25L288.75 224.25L297.5 234.25L306.75 240.5L317.5 244L330.25 244.75L338 243.75L349.5 240.75L357.25 237.75L364.5 233.5L365 188.5L358.25 188.5L356 217.25L353.25 221L346.5 226.75L337.75 230.5L327 231L318.75 228L312 222L305.75 211.5L302.75 203.25L298.5 181L297.25 161.75L297.25 144.75L298 129.5L300 112.75L304 96.75L307 89.75L310.5 84.25L318.5 77L324.75 74.5L330.5 73.75L337.5 74.5L343.25 76.5L349 80.25L354.5 85.75L356.75 111.25L357.25 112L363 112L363 69.25L355.25 65.5L345 62.25L333.25 60.25Z",
    "M380.25 61.5L380 71L391.75 74.25L393 75.5L393 227.5L392.25 228.75L379.75 232.5L379.75 241.25L471.25 241.5L474.25 189.25L473.75 187.5L468.25 187.5L467.5 188.25L461 225L454.75 226.75L441.5 227.75L417.5 227.75L416.5 226.5L416.5 75.5L417.75 74.25L432.25 71L432.25 61.75Z",
  ];
  const svg = (tag, attrs, ...kids) => { const n = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) n.setAttribute(k, attrs[k]); n.append(...kids); return n; };
  const box = (x, y, w, h, fill, more) => svg("rect", { x, y, width: w, height: h, fill, ...more });

  function play() {
    if (matchMedia("(prefers-reduced-motion:reduce)").matches || !root.animate) return;
    const lights = [];
    const buildings = BUILDINGS.map(([a, b, top, side]) => {
      const windows = [];
      for (let y = top + 42; y < 500; y += 34) for (let x = a + 22; x + 14 < side - 8; x += 30) windows.push(box(x, y, 14, 16, "#ffc35c", { opacity: 0 }));
      lights.push(windows);
      return svg("g", {}, box(a, top, b - a, 420, "#1e0307"), box(side, top, b - side, 420, "#780e14"), box(a, top, b - a, 23, "#d62a30"), ...windows);
    });
    const letters = LETTERS.map((d) => svg("path", { d, fill: "#f8efdc", "fill-rule": "evenodd", class: "intro-letter" }));
    const icon = svg("svg", { viewBox: "0 0 512 512", class: "intro-icon" },
      svg("defs", {}, svg("linearGradient", { id: "intro-sky", x1: 0, y1: 0, x2: 0, y2: 1 }, svg("stop", { offset: 0, "stop-color": "#951117" }), svg("stop", { offset: 1, "stop-color": "#2c0408" })), svg("clipPath", { id: "intro-edge" }, box(0, 0, 512, 512, "#000", { rx: 112 }))),
      svg("g", { "clip-path": "url(#intro-edge)" }, box(0, 0, 512, 512, "url(#intro-sky)"), ...letters, ...buildings));
    const curtain = document.createElement("div"); curtain.className = "intro"; curtain.setAttribute("aria-hidden", "true");
    const strips = BUILDINGS.map(() => document.createElement("i")); curtain.append(...strips, icon); root.append(curtain);

    const moves = [], run = (n, frames, opts) => { const m = n.animate(frames, { fill: "both", ...opts }); m.pause(); moves.push(m); };
    const soft = "cubic-bezier(.3,.1,.3,1)";
    buildings.forEach((n, i) => {
      // 一度沈んでから跳ね上がり、落ち着く。左から順に
      run(n, [{ transform: "translateY(0)", easing: soft }, { transform: `translateY(${56 + i * 20}px)`, offset: 0.3, easing: "cubic-bezier(.2,.9,.3,1)" }, { transform: "translateY(-34px)", offset: 0.68, easing: soft }, { transform: "translateY(0)" }], { delay: 110 + i * 75, duration: 560 });
      run(letters[i], [{ transform: "translateY(0) rotate(0)", easing: soft }, { transform: "translateY(10px) rotate(0)", offset: 0.25, easing: "cubic-bezier(.2,.9,.3,1)" }, { transform: `translateY(-46px) rotate(${i % 2 ? 9 : -9}deg)`, offset: 0.6, easing: "cubic-bezier(.5,0,.8,.5)" }, { transform: "translateY(0) rotate(0)" }], { delay: 210 + i * 75, duration: 520 });
      lights[i].forEach((w, k) => run(w, [{ opacity: 0 }, { opacity: 1 }], { delay: 420 + i * 75 + ((k * 7) % 5) * 45, duration: 90 }));
      run(strips[i], [{ transform: "translateY(0)" }, { transform: "translateY(-101%)" }], { delay: 1120 + i * 65, duration: 480, easing: "cubic-bezier(.7,0,.2,1)" });
    });
    run(icon, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(.94)", opacity: 1, offset: 0.35 }, { transform: "scale(1.5)", opacity: 0 }], { delay: 1020, duration: 340, easing: "cubic-bezier(.5,0,.7,.4)" });

    let over = false;
    const end = () => { if (over) return; over = true; for (const m of moves) m.cancel(); curtain.remove(); };
    Promise.all(moves.map((m) => m.finished)).then(end, end);
    curtain.addEventListener("pointerdown", end); setTimeout(end, 3500);
    // ページの準備と重なるとカクつく。止まった絵のまま待ち、準備が済んだら動かす。待つのは 0.7 秒まで
    let going = false;
    const go = () => { if (going || over) return; going = true; requestAnimationFrame(() => requestAnimationFrame(() => { if (!over) for (const m of moves) m.play(); })); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go, { once: true }); else go();
    setTimeout(go, 700);
  }

  const start = () => {
    const was = get(), app = matchMedia("(display-mode:standalone)").matches || navigator.standalone === true;
    if (was === "play" || (app && !was)) play();
    set("seen");
  };
  // 先読みされたページは、本当に開かれてから
  if (document.prerendering) document.addEventListener("prerenderingchange", start, { once: true }); else start();
  addEventListener("click", (e) => { if (e.target.closest?.(".hq-mark") && !e.ctrlKey && !e.metaKey && !e.shiftKey) set("play"); });
})();
