// 赤い建築。HRCL が建物として立ち、読み進めるとカメラが星空 へ上がり、最後に夜明けの建物へ降りてくる。
// WebGL2 だけで描く (外部ライブラリなし)。見えていないとき・動きを減らす設定のときは描き続けない
(() => {
  const canvas = document.getElementById("cloud"), hero = document.getElementById("hero");
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) return;
  const still = matchMedia("(prefers-reduced-motion:reduce)").matches;

  const VS = `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec3 at; layout(location=1) in vec3 size; layout(location=2) in vec4 kind;
uniform mat4 view, sunView;
out vec3 pos; out vec4 lit; out vec3 local; flat out vec4 k; flat out vec3 dim; flat out int side;
const vec2 Q[6] = vec2[6](vec2(0,0), vec2(1,0), vec2(1,1), vec2(0,0), vec2(1,1), vec2(0,1));
void main(){
  int face = gl_VertexID / 6, a = face / 2; vec2 q = Q[gl_VertexID % 6]; vec3 p;
  p[a] = float(face % 2); p[(a + 1) % 3] = q.x; p[(a + 2) % 3] = q.y;
  local = p; k = kind; dim = size; side = face;
  pos = at + p * size; pos.x += kind.x * (1. - p.y);
  lit = sunView * vec4(pos, 1); gl_Position = view * vec4(pos, 1);
}`;
  const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DShadow;
in vec3 pos; in vec4 lit; in vec3 local; flat in vec4 k; flat in vec3 dim; flat in int side;
uniform vec3 eye, sun; uniform float power, t, veil, stars, fly; uniform vec2 res; uniform sampler2DShadow shadow;
out vec4 color;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
// 星。角の数・とがり方・長短・中の抜きを 1 つずつ変える (public/star.mjs と同じ考え方)
vec3 star(vec2 px, float cell, float seed){
  vec2 g = px / cell, i = floor(g); float h = hash(i + seed); if (h > .30) return vec3(0);
  float a = hash(i + seed + 11.3), b = hash(i + seed + 5.9);
  vec2 q = fract(g) - .5 - (vec2(hash(i + seed + 3.1), hash(i + seed + 7.7)) - .5) * .4;
  float blink = .5 + .5 * sin(t * (.5 + h * 5.) + h * 90.), size = (.13 + h * .7) * (.76 + .24 * blink);
  float n = a < .34 ? 4. : a < .48 ? 5. : a < .66 ? 6. : a < .84 ? 8. : 12.;
  float at = atan(q.x, q.y) / 6.28318 * n, k = floor(at + .5), off = abs(at - k) * 2.;
  float tip = mod(n, 2.) < .5 && mod(abs(k), 2.) > .5 ? .42 + b * .58 : 1., in_ = n > 9. ? .42 : .12 + b * .16;
  float edge = size * (in_ + (tip - in_) * pow(1. - off, n > 9. ? 1.1 : 1.5 + b * 1.6)), d = length(q), soft = 1.3 / cell;
  float full = 1. - smoothstep(edge - soft, edge + soft * .2, d);
  if (cell > 60.) { if (b > .72) full *= smoothstep(size * .13, size * .13 + soft, d); else if (b < .3) full *= smoothstep(edge * .5 - soft, edge * .5, d); }
  return mix(vec3(1., .93, .84), mix(vec3(1., .36, .40), vec3(1., .74, .42), step(.6, b)), step(.20, h)) * full * (.35 + .65 * blink);
}
vec3 sky(vec2 s){ return mix(vec3(.040, .005, .014), vec3(.26, .018, .036), smoothstep(1.1, .0, distance(s, vec2(.5 + sun.x * .55, .72)))); }
void main(){
  vec2 s = gl_FragCoord.xy / res;
  vec3 n = normalize(cross(dFdx(pos), dFdy(pos))), v = normalize(eye - pos); if (dot(n, v) < 0.) n = -n;
  float d = dot(n, sun), sh = 0.;
  vec3 c = lit.xyz * .5 + .5; c.z -= .0009 + .0025 * (1. - max(d, 0.));
  float turn = hash(gl_FragCoord.xy) * 6.283; mat2 rot = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  for (int i = 0; i < 10; i++) { float r = sqrt((float(i) + .5) / 10.), w = float(i) * 2.39996; sh += texture(shadow, vec3(c.xy + rot * vec2(cos(w), sin(w)) * r * .0021, c.z)); }
  sh = sh * .1 * smoothstep(0., .12, d);
  bool word = k.y > .5;
  // 塗り壁のわずかなむら
  vec2 wall = abs(n.y) > .5 ? pos.xz : abs(n.x) > .5 ? pos.zy : pos.xy;
  float grain = .93 + .07 * noise(wall * 9.) + .06 * (noise(wall * vec2(.7, 2.3)) - .5);
  vec3 base = (word ? vec3(1., .95, .87) : mix(vec3(.40, .020, .036), vec3(.60, .040, .056), k.z)) * grain;
  vec3 shade = word ? vec3(.36, .060, .088) : vec3(.070, .007, .017);
  float up = n.y * .5 + .5, foot = smoothstep(0., 3.2, pos.y + 9.);
  vec3 col = base * (word ? vec3(1.42, 1.30, 1.17) : vec3(1.34, 1.05, .96)) * pow(max(d, 0.), .8) * sh * power;
  col += shade * (.45 + .55 * up) * (word ? mix(.55, 1., local.y) : 1.) * mix(.35, 1., power);
  // 足もとと入り隅の暗がり
  if (side != 3) col *= word ? mix(.72, 1., smoothstep(-.2, 2.2, pos.y)) : mix(.70, 1., smoothstep(0., .7, local.y * dim.y));
  // 奥に灯る開口部
  if (k.w > 0. && side == 5) {
    vec2 q = local.xy; float in_ = step(.24, q.x) * step(q.x, .76) * step(.18, q.y) * step(q.y, .74);
    vec3 room = mix(vec3(.10, .004, .010), vec3(1.0, .13, .09), smoothstep(.9, .1, distance(q, vec2(.62, .24))));
    room *= step(.05, abs(q.x - .5) * dim.x) * (.75 + .25 * sin(t * .35 + k.w * 40.));
    col = mix(col, room * 1.15, in_);
  }
  float far = smoothstep(6., 46., -pos.z);
  col = mix(col, sky(s) * 1.1, far * .92);
  col = col / (1. + col * .22);
  color = vec4(pow(col, vec3(.88)) * veil + (hash(gl_FragCoord.xy + fract(t)) - .5) * .012, 1);
}`;
  const SKY = `#version 300 es
void main(){ gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2. - 1., .99999, 1); }`;
  const SKYF = FS.slice(0, FS.indexOf("void main")).replace("in vec3 pos; in vec4 lit; in vec3 local; flat in vec4 k; flat in vec3 dim; flat in int side;", "") + `
void main(){ vec2 s = gl_FragCoord.xy / res; float haze = noise(s * vec2(2.2, 5.) + vec2(t * .015, 0.)) * .6 + noise(s * vec2(5., 11.) - t * .01) * .4;
  float u = res.y / 900.; vec2 px = gl_FragCoord.xy / u;
  vec3 dots = star(px + vec2(0., t * 1.2 - fly * 190.), 74., 1.) + star(px + vec2(0., t * 2.6 - fly * 420.), 150., 21.) + star(px - vec2(0., fly * 70.), 38., 47.) * .55;
  color = vec4(pow(sky(s) * (.72 + .5 * haze) * mix(.4, 1., power), vec3(.88)) * mix(veil, 1., stars * .5) + dots * stars + (hash(gl_FragCoord.xy + fract(t)) - .5) * .014, 1); }`;
  const program = (vs, fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
    const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const { name } = gl.getActiveUniform(p, i); u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  };
  const main = program(VS, FS), back = program(SKY, SKYF), cast = program(VS, "#version 300 es\nvoid main(){}");
  if (!main || !back || !cast) return;

  const N = 2048, depth = gl.createTexture(), target = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, depth);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, N, N);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR);
  for (const f of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, f, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.enable(gl.DEPTH_TEST); gl.enable(gl.POLYGON_OFFSET_FILL);

  /* ---------- 建物 ---------- */
  const WIDE = 20.1;
  function city(high) {
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const out = [], box = (x, y, z, w, h, d, o = {}) => out.push(x, y, z, w, h, d, o.lean ?? 0, o.word ? 1 : 0, o.tone ?? rnd(), o.lamp ?? 0);
    // 文字: 太い柱と梁だけで組む
    const s = 1.3, w = 4.35, h = high, D = 2.3, m = h * 0.46, L = (x, y, ww, hh, o = {}) => box(x, y, -D / 2, ww, hh, D, { ...o, word: true });
    const at = [0, 1, 2, 3].map((i) => -WIDE / 2 + i * (w + 0.9));
    L(at[0], 0, s, h); L(at[0] + w - s, 0, s, h); L(at[0] + s, m, w - 2 * s, s);
    L(at[1], 0, s, h); L(at[1] + s, h - s, w - s, s); L(at[1] + s, m - s * 0.35, w - s, s); L(at[1] + w - s, m + s * 0.65, s, h - m - s * 1.65);
    L(at[1] + w - s * 2.05, 0, s * 1.05, m - s * 0.35, { lean: s });
    L(at[2], 0, s, h); L(at[2] + s, h - s, w - s, s); L(at[2] + s, 0, w - s, s);
    L(at[3], 0, s, h); L(at[3] + s, 0, w - s, s);
    // 台座と、手前へ下りていく段
    box(-60, -1.2, -9, 120, 1.2, 12.2, { tone: 0.5 });
    for (let i = 0; i < 9; i++) for (let x = -44 + rnd() * 5; x < 44;) {
      const ww = 4 + rnd() * 8, top = -1.2 - i * 1.25 - rnd() * 1.1;
      box(x, top - 16, 3.2 + i * 2.7, ww, 16, 2.7 + rnd() * 1.8); x += ww;
    }
    // 両脇と奥の積み重なった部屋。文字の真後ろは低く、右奥へ高くなる
    for (let r = 0; r < 6; r++) for (let x = -46 + rnd() * 4; x < 46;) {
      const ww = 4.5 + rnd() * 5, z = -8 - r * 6.5 - rnd() * 2, near = Math.max(0, 1 - Math.abs(x + ww / 2) / 17);
      let y = -1.2; const peak = (high * 0.34 + r * high * 0.17) * (1 - near * 0.45) + Math.max(0, x) * 0.34 + rnd() * 3.5;
      while (y < peak) {
        const hh = 2.4 + rnd() * 2.8, dx = (rnd() - 0.5) * 2.2, dz = rnd() * 2.4;
        box(x + dx, y, z + dz, ww, hh, 5.5, { lamp: rnd() < 0.2 ? rnd() + 0.01 : 0 }); y += hh;
      }
      x += ww * (0.86 + rnd() * 0.3);
    }
    return new Float32Array(out);
  }
  let count = 0;
  const vao = gl.createVertexArray(), buffer = gl.createBuffer(), none = gl.createVertexArray();
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  [[0, 3, 0], [1, 3, 12], [2, 4, 24]].forEach(([i, n, o]) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, o); gl.vertexAttribDivisor(i, 1); });

  /* ---------- 視点と陽 ---------- */
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /** eye から to を見る行列。proj は [横, 縦, 奥行の係数, 奥行の定数, 縦のずらし, 遠近の有無] */
  function look(eye, to, [A, B, C, D, S, persp]) {
    const z = unit(eye.map((v, i) => v - to[i])), x = unit(cross([0, 1, 0], z)), y = cross(z, x), T = [x, y, z].map((a) => -dot(a, eye));
    const col = (X, Y, Z, W) => [A * X, B * Y - (persp ? S * Z : 0), C * Z + D * W, persp ? -Z : W];
    return [...col(x[0], y[0], z[0], 0), ...col(x[1], y[1], z[1], 0), ...col(x[2], y[2], z[2], 0), ...col(T[0], T[1], T[2], 1)];
  }
  let W = 0, H = 0, lens = null, t = 0, last = 0, seen = true, running = false, power = 1, pull = 0, goal = 0, held = 0, at = 0, near = 0, seenAt = 0;
  // 夜が明ける演出は、その回に初めて開いたときだけ
  try { if (!still && !sessionStorage.getItem("hrcl-seen")) { power = 0; sessionStorage.setItem("hrcl-seen", "1"); } } catch { /* 覚えられない環境では演出なし */ }

  function resize() {
    W = hero.clientWidth; H = hero.clientHeight;
    const d = Math.min(devicePixelRatio || 1, W < 700 ? 1.6 : 1.4), a = W / H, tower = a < 0.9;
    canvas.width = Math.round(W * d); canvas.height = Math.round(H * d);
    const f = 1 / Math.tan((tower ? 34 : 30) * Math.PI / 360), high = tower ? 11.5 : 8.6;
    const share = tower ? 0.87 : Math.min(0.6, 1.25 / a);
    lens = { f, a, high, r: WIDE * f / (2 * a * share), shift: tower ? 0.04 : 0.1 };
    const data = city(high); count = data.length / 10;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  }
  function draw() {
    const { f, a, r, high, shift } = lens, dawn = 1 - Math.pow(1 - power, 3);
    const ease = (from, to, v) => { const x = Math.min(1, Math.max(0, (v - from) / (to - from))); return x * x * (3 - 2 * x); };
    const way = Math.max(0, scrollY) / Math.max(1, document.documentElement.scrollHeight - innerHeight), screens = scrollY / H;
    at += (way - at) * (still ? 1 : 0.09); seenAt += (screens - seenAt) * (still ? 1 : 0.12); near = ease(0, 1.4, seenAt);
    const home = ease(0.9, 0.995, at), rise = ease(0.3, 1.25, seenAt) * (1 - home), night = rise;
    const turn = Math.sin(t * 0.075 - 0.9) * 0.92 * (1 - held) + goal * held + (near * 1.1 + at * 0.9) * (1 - home) - home * 0.25;
    pull += (turn - pull) * 0.06; const az = still || t < 0.1 ? (pull = -0.72) : pull;
    const el = 0.2 + dawn * 0.36 + Math.cos(t * 0.11) * 0.06, sun = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
    const yaw = 0.2 + Math.sin(t * 0.06) * 0.1 + (at * 0.55 - near * 0.5) * (1 - home) - home * 0.35, up = 0.17 + near * 0.1 - rise * 0.2, mid = [0, high * (0.5 - home * 0.75) + rise * r * 0.62, 0];
    const far = r * (1 - near * 0.3 * (1 - home) + rise * 0.3), eye = [Math.sin(yaw) * Math.cos(up) * far, Math.sin(up) * far + high * 0.5, Math.cos(yaw) * Math.cos(up) * far];
    const n = 4, q = 400, view = look(eye, mid, [f / a, f, (q + n) / (n - q), 2 * q * n / (n - q), shift, true]);
    const R = 34, c = [0, 0, 1], sunView = look(sun.map((v, i) => v * 80 + c[i]), c, [1 / R, 1 / R, -2 / 160, -1, 0, false]);

    gl.bindVertexArray(vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.viewport(0, 0, N, N); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.polygonOffset(1.5, 3); gl.useProgram(cast.p); gl.uniformMatrix4fv(cast.u.view, false, sunView);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, count);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); gl.polygonOffset(0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const { p, u } of [main, back]) {
      gl.useProgram(p);
      gl.uniform3fv(u.sun ?? null, sun); gl.uniform1f(u.power ?? null, dawn * (1 - night * 0.82)); gl.uniform1f(u.veil ?? null, 1 - near * 0.5 * (1 - home * 0.9)); gl.uniform1f(u.stars ?? null, dawn * (0.42 + night * 0.4)); gl.uniform1f(u.fly ?? null, seenAt); gl.uniform1f(u.t ?? null, t); gl.uniform2f(u.res ?? null, canvas.width, canvas.height);
      if (p === main.p) {
        gl.uniformMatrix4fv(u.view, false, view); gl.uniformMatrix4fv(u.sunView, false, sunView); gl.uniform3fv(u.eye, eye); gl.uniform1i(u.shadow, 0);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, count);
      } else { gl.bindVertexArray(none); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    }
  }
  let touch = false, was = 0;
  function frame(now) {
    if (!seen || document.hidden) { running = false; return; }
    // 読んでいる間 (スクロールが止まっているとき) は、こま数を落として電池を使わない
    if (near > 0.5 && Math.abs(scrollY - was) < 1 && now - last < 48) { requestAnimationFrame(frame); return; }
    was = scrollY;
    const dt = Math.min((now - last) / 1000 || 0, 0.05); last = now;
    t += dt; power = Math.min(1, power + dt / 2.6); held += ((touch ? 1 : 0) - held) * Math.min(1, dt * 2.2);
    draw(); requestAnimationFrame(frame);
  }
  const start = () => { if (still) draw(); else if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); } };
  const aim = (e) => { touch = true; goal = (e.clientX / W * 2 - 1) * 1.15; };
  addEventListener("pointermove", aim, { passive: true });
  for (const n of ["pointerup", "pointercancel", "blur"]) addEventListener(n, () => { touch = false; });
  if (still) addEventListener("scroll", draw, { passive: true });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) start(); }).observe(hero);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) start(); });
  addEventListener("resize", () => { if (hero.clientWidth !== W) { resize(); if (still || !running) draw(); } });
  canvas.addEventListener("webglcontextlost", () => { canvas.hidden = true; });
  resize(); draw(); start();
})();
