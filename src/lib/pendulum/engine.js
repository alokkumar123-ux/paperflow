import * as THREE from "three";

/*
 * PENDULUM — the swinging hero.
 *
 * A glossy 3D tile with your logo hangs on a cord below a big headline and swings like a pendulum.
 * The cord is a wiper: on one side of it the question shows ("Need a gift?"), on the other the answer
 * ("We got you."). The question changes only while it's fully hidden behind the cord, so every change
 * you see is the cord crossing the words. Grab the tile and throw it; it swings from there and settles
 * back into its rhythm.
 *
 *   const hero = createPendulum(element, { questions, answer, colors, ... });
 *   hero.update({ answer: "Sorted." });   // change anything, live
 *   hero.destroy();
 *
 * The element holds the markup (see index.html or src/components/PendulumHero.tsx); this file only
 * moves it. The headline font is the element's CSS variable --pd-font.
 */

export const DEFAULTS = {
  questions: [{ text: "Need a hand?", link: "" }], // each question can link somewhere while it's showing
  answer: "We got you.",
  answerLink: "#",          // where the headline goes while the answer is showing
  colors: { bg: "#ff6a2b", ink: "#3a1306", paper: "#fff8f1", tile: "#2a0c03", bg2: "#241008" },
  wipe: false,              // the cord also flips the background to colors.bg2
  speed: 1,                 // 0.5 slow … 1.8 quick
  tileScale: 1,             // 0.7 … 1.5
  letters: "",              // up to three letters on the tile when there's no logo
  logo: "",                 // a picture for the tile: a square PNG/SVG with a see-through background
  uppercase: true,
};

const norm = (qs) => (qs || []).map((q) => (typeof q === "string" ? { text: q, link: "" } : { text: q.text || "", link: q.link || "" })).filter((q) => q.text.trim());

export function createPendulum(el, options = {}) {
  let cfg = { ...DEFAULTS, ...options, colors: { ...DEFAULTS.colors, ...(options.colors || {}) } };
  const $ = (s) => el.querySelector(s);
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const lineQ = $(".pd-q"), lineA = $(".pd-a"), qText = $("[data-q]"), aText = $("[data-a]"), sr = $("[data-sr]");
  const svg = $(".pd-cord"), cord = svg.querySelector("line"), knotDot = svg.querySelector("circle");
  const shadow = $(".pd-shadow"), wipe = $(".pd-wipe"), grab = $(".pd-grab"), hit = $(".pd-hit"), canvas = $("canvas.pd-gl");
  let questions = [];

  /* ---------- three.js: the tile ---------- */
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); }
  catch { el.classList.add("pd-still"); return { update() {}, destroy() {} }; } // no WebGL: the words still read
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(0, 1, 0, -1, -2000, 2000); // CSS pixels: the tile meets the 2D cord exactly

  // a small studio for the reflections: soft boxes, and a bounce in the page's colour
  const env = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ side: THREE.BackSide }));
  env.add(room);
  const box = (w, h, p, k) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffffff).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(...p); m.lookAt(0, 0, 0); env.add(m); return m; };
  box(30, 10, [-10, 22, 16], 5); box(6, 30, [24, 0, 10], 2.2);
  const bounce = box(40, 14, [0, -20, 10], 1.1);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null;
  scene.add(new THREE.DirectionalLight(0xffffff, 1.2).translateX(-1).translateY(2).translateZ(3));

  const shape = new THREE.Shape(), h = 0.5, r = 0.24;
  shape.moveTo(-h + r, -h); shape.lineTo(h - r, -h); shape.quadraticCurveTo(h, -h, h, -h + r); shape.lineTo(h, h - r); shape.quadraticCurveTo(h, h, h - r, h);
  shape.lineTo(-h + r, h); shape.quadraticCurveTo(-h, h, -h, h - r); shape.lineTo(-h, -h + r); shape.quadraticCurveTo(-h, -h, -h + r, -h);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.07, bevelSegments: 8, curveSegments: 24 });
  geo.translate(0, 0, -0.08);
  const body = new THREE.MeshPhysicalMaterial({ roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.3 });
  const fc = document.createElement("canvas"); fc.width = fc.height = 512;
  const faceTex = new THREE.CanvasTexture(fc); faceTex.colorSpace = THREE.SRGBColorSpace; faceTex.anisotropy = 8;
  const faceMat = new THREE.MeshPhysicalMaterial({ map: faceTex, transparent: true, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1, emissive: 0xffffff, emissiveMap: faceTex, emissiveIntensity: 0.25 });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.86), faceMat); face.position.z = 0.155;
  const loopMat = new THREE.MeshPhysicalMaterial({ roughness: 0.3, metalness: 0.6 });
  const loop = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.022, 12, 32), loopMat); loop.position.set(0, 0.6, 0);
  const tile = new THREE.Group(); tile.add(new THREE.Mesh(geo, body), face, loop); scene.add(tile);
  const loopTop = new THREE.Vector3(0, 0.67, 0); // the top of the loop, in the tile's own units: the cord is tied here

  const shade = (hex, k) => { const c = new THREE.Color(hex); c.offsetHSL(0, 0, k); return `#${c.getHexString()}`; };
  const lum = (hex) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };

  let logoImg = null, logoSrc = "";
  const font = () => getComputedStyle(el).getPropertyValue("--pd-font").trim() || "sans-serif";
  function drawFace() {
    const x = fc.getContext("2d"), { bg, paper } = cfg.colors, letters = (cfg.letters || "").trim().slice(0, 3);
    x.clearRect(0, 0, 512, 512);
    if (logoImg) { // your logo, fitted inside the face
      const k = Math.min(360 / logoImg.width, 360 / logoImg.height);
      x.drawImage(logoImg, 256 - (logoImg.width * k) / 2, 256 - (logoImg.height * k) / 2, logoImg.width * k, logoImg.height * k);
    } else if (letters) { // letters, in the headline font
      x.fillStyle = bg; x.textAlign = "center"; x.textBaseline = "middle";
      x.font = `900 ${letters.length > 2 ? 170 : letters.length > 1 ? 220 : 290}px ${font()}`; x.fillText(letters, 256, 270);
    } else { // a simple default mark: an orbit and a dot, in the page's colours
      x.strokeStyle = bg; x.lineWidth = 34; x.lineCap = "round";
      x.save(); x.translate(256, 256); x.rotate(-0.5); x.beginPath(); x.ellipse(0, 0, 150, 78, 0, 0.35, Math.PI * 2 - 0.35); x.stroke(); x.restore();
      x.fillStyle = paper; x.beginPath(); x.arc(256, 256, 54, 0, Math.PI * 2); x.fill();
      x.fillStyle = bg; x.beginPath(); x.arc(370, 168, 26, 0, Math.PI * 2); x.fill();
    }
    faceTex.needsUpdate = true;
  }
  function loadLogo() {
    if (cfg.logo === logoSrc) return; logoSrc = cfg.logo;
    if (!cfg.logo) { logoImg = null; drawFace(); return; }
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => { if (logoSrc === cfg.logo) { logoImg = im; drawFace(); } };
    im.onerror = () => { logoImg = null; drawFace(); };
    im.src = cfg.logo;
  }

  /* ---------- the settings, onto the page ---------- */
  let q = 0;
  function apply() {
    const { bg, bg2, ink, paper, tile: tileCol } = cfg.colors, s = el.style;
    s.setProperty("--pd-bg", bg); s.setProperty("--pd-bg2", bg2); s.setProperty("--pd-ink", ink); s.setProperty("--pd-paper", paper); s.setProperty("--pd-tile", tileCol);
    s.setProperty("--pd-cord", shade(tileCol, -0.2));
    // with the colour wipe, the question sits on the second colour, in whichever text colour reads best there
    s.setProperty("--pd-qink", Math.abs(lum(paper) - lum(bg2)) > Math.abs(lum(bg) - lum(bg2)) ? paper : bg);
    el.classList.toggle("pd-wipe-on", !!cfg.wipe);
    el.classList.toggle("pd-upper", cfg.uppercase !== false);
    questions = norm(cfg.questions); if (!questions.length) questions = [{ text: "Need a hand?", link: "" }];
    q %= questions.length;
    qText.textContent = questions[q].text; aText.textContent = cfg.answer;
    if (sr) sr.textContent = `PaperFlow. ${cfg.answer}`;
    body.color.set(tileCol); loopMat.color.set(shade(tileCol, -0.2));
    room.material.color.set(bg).multiplyScalar(0.35); bounce.material.color.set(bg).multiplyScalar(1.1);
    const next = pmrem.fromScene(env, 0.03); scene.environment = next.texture; envRT?.dispose(); envRT = next;
    drawFace(); loadLogo(); widest = null;
  }

  /* ---------- layout: the tile hangs below the words; only the cord crosses them ---------- */
  let W = 1, H = 1, phone = false, pivot = { x: 0, y: 0 }, L = 0, amp = 0, tileSize = 80, widest = null, shrink = 1;
  const ink = (n) => { const rg = document.createRange(); rg.selectNodeContents(n); return rg.getBoundingClientRect(); };
  // the tile follows the hero's height too, so a short hero still has room for the words
  const tileSizeFor = () => Math.min(phone ? Math.min(W * 0.18, 76) : Math.min(Math.max(W * 0.075, 84), 136), H * 0.15) * cfg.tileScale;
  const pivotY = () => -H * (phone ? 2 : 1.1); // high above: the cord stays nearly upright
  function measureAll() {
    // the swing is sized for the widest of every question and the answer, so each new question goes in fully hidden
    const hr = el.getBoundingClientRect(), keep = qText.textContent; let l = 1e9, rr = -1e9, t = 1e9, b = -1e9;
    const take = (x) => { l = Math.min(l, x.left - hr.left); rr = Math.max(rr, x.right - hr.left); t = Math.min(t, x.top - hr.top); b = Math.max(b, x.bottom - hr.top); };
    for (const x of questions) { qText.textContent = x.text; take(ink(qText)); }
    qText.textContent = keep; take(ink(aText));
    widest = { l, r: rr, t, b };
  }
  function textBox() {
    if (widest) return widest;
    // if the widest line can't be cleared without the tile leaving the hero, make the words a little smaller
    shrink = 1; el.style.setProperty("--pd-shrink", 1);
    for (let i = 0; i < 6; i++) {
      measureAll();
      const ts = tileSizeFor(), py = pivotY(), Lt = widest.b + ts * 1.05 - py;
      const need = Math.atan((Math.max(W / 2 - widest.l, widest.r - W / 2) + (phone ? 12 : 26)) / (widest.t - py));
      const can = Math.asin(Math.min(0.98, (W / 2 - ts * (phone ? 0.5 : 0.75)) / Lt));
      // and the tile must hang clear of what's at the bottom (the .pd-foot)
      const foot = $(".pd-foot"), floor = foot ? foot.getBoundingClientRect().top - el.getBoundingClientRect().top - 10 : H - 10;
      const low = widest.b + ts * 1.75;
      if (need <= can && low <= floor) break;
      const kw = need > can ? Math.tan(can) / Math.tan(need) : 1;
      const kh = low > floor ? Math.max(0.5, (floor - ts * 1.75 - widest.t) / Math.max(1, widest.b - widest.t)) : 1;
      shrink = Math.max(0.5, shrink * Math.max(0.6, Math.min(kw, kh)) * 0.99); el.style.setProperty("--pd-shrink", shrink);
      if (shrink <= 0.5) { measureAll(); break; } // never smaller than half size
    }
    return widest;
  }
  function layout() {
    W = el.clientWidth; H = el.clientHeight; phone = W < 700; widest = null;
    renderer.setSize(W, H, false);
    camera.left = 0; camera.right = W; camera.top = 0; camera.bottom = -H; camera.updateProjectionMatrix();
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    fit(true);
  }
  function fit(snap) {
    tileSize = tileSizeFor();
    const tb = textBox(); pivot = { x: W / 2, y: pivotY() };
    const Lt = tb.b + tileSize * 1.05 - pivot.y;                       // the tile's centre, just below the words
    let a = Math.atan((Math.max(W / 2 - tb.l, tb.r - W / 2) + (phone ? 12 : 26)) / (tb.t - pivot.y)); // the cord clears the words
    a = Math.min(a, Math.asin(Math.min(0.98, (W / 2 - tileSize * (phone ? 0.5 : 0.75)) / Lt)));     // and the tile stays on screen
    // ease toward new values, so a longer question widens the swing smoothly
    L = snap || !L ? Lt : L + (Lt - L) * 0.15; amp = snap || !amp ? a : amp + (a - amp) * 0.15;
  }
  const ro = new ResizeObserver(() => layout()); ro.observe(el);
  const refit = () => { widest = null; drawFace(); };
  document.fonts?.addEventListener?.("loadingdone", refit);

  /* ---------- the swing: a steady rhythm plus whatever you throw at it ---------- */
  let phase = 0, kick = 0, kickV = 0, theta = 0, omega = 0, lastSide = 1, dragging = null, hist = [];
  function step(dt) {
    phase += (Math.PI * 2 * dt) / (3.4 / cfg.speed);
    const steady = REDUCED ? amp : amp * Math.sin(phase);
    if (dragging) { kick = dragging.theta - steady; kickV = 0; }
    else { kickV += (-kick * 7 - kickV * 1.1) * dt; kick += kickV * dt; } // a soft spring: a throw swings for a while
    const prev = theta; theta = Math.max(-1.2, Math.min(1.2, steady + kick)); omega = (theta - prev) / Math.max(1e-4, dt);
  }
  // the cord as a wiper: clip to one side of its line
  function half(dx, dy, keepRight) {
    const pts = [[0, 0], [W, 0], [W, H], [0, H]], out = [], px = pivot.x, py = pivot.y;
    const side = (x, y) => (dx * (y - py) - dy * (x - px)) * (keepRight ? -1 : 1);
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4], sa = side(...a), sb = side(...b);
      if (sa >= 0) out.push(a);
      if ((sa >= 0) !== (sb >= 0)) { const t = sa / (sa - sb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    return out.length ? `polygon(${out.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(",")})` : "polygon(0 0,0 0,0 0)";
  }

  /* ---------- grab and throw (only the tile itself takes the pointer, so the page still scrolls) ---------- */
  const local = (e) => { const b = el.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const down = (e) => { dragging = { theta }; hist = []; grab.setPointerCapture(e.pointerId); };
  const move = (e) => {
    if (!dragging) return; const p = local(e); dragging.theta = Math.atan2(p.x - pivot.x, p.y - pivot.y);
    hist.push({ t: performance.now(), a: dragging.theta }); if (hist.length > 6) hist.shift();
  };
  const release = () => {
    if (!dragging) return;
    const v = hist.length > 1 ? (hist[hist.length - 1].a - hist[0].a) / Math.max(0.016, (hist[hist.length - 1].t - hist[0].t) / 1000) : 0;
    dragging = null; kickV = Math.max(-6, Math.min(6, v));
  };
  grab.addEventListener("pointerdown", down); grab.addEventListener("pointermove", move);
  grab.addEventListener("pointerup", release); grab.addEventListener("pointercancel", release);

  // the headline links to the question on show, or to answerLink while the answer is up
  let lastHref = "";
  const setLink = (showingQ) => {
    const href = (showingQ && questions[q].link) || cfg.answerLink || "#";
    if (href !== lastHref) { hit.setAttribute("href", href); lastHref = href; }
    hit.setAttribute("aria-label", showingQ ? questions[q].text : cfg.answer);
  };

  /* ---------- frame: only while the hero is on screen ---------- */
  let visible = true, raf = 0, last = performance.now(), alive = true;
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !raf && alive) { last = performance.now(); raf = requestAnimationFrame(frame); } });
  io.observe(el);
  function frame(now) {
    raf = 0; if (!visible || !alive) return;
    const dt = Math.min(0.033, (now - last) / 1000); last = now;
    fit(false); step(dt);
    const tx = pivot.x + Math.sin(theta) * L, ty = pivot.y + Math.cos(theta) * L;
    // the tile first: it hangs from its loop, turning a little round the cord as it swings
    tile.position.set(tx, -ty, 0); tile.scale.setScalar(tileSize);
    tile.rotation.set(0.1 + omega * 0.03, -theta * 0.45 + omega * 0.08, theta); tile.updateMatrixWorld();
    // then the cord, tied to where the loop really is on screen
    const k = loopTop.clone().applyMatrix4(tile.matrixWorld), kx = k.x, ky = -k.y;
    cord.setAttribute("x1", pivot.x); cord.setAttribute("y1", pivot.y); cord.setAttribute("x2", kx); cord.setAttribute("y2", ky);
    knotDot.setAttribute("cx", kx); knotDot.setAttribute("cy", ky);
    // the wipe follows the cord exactly: on one side the question, on the other the answer
    const len = Math.hypot(kx - pivot.x, ky - pivot.y) || 1, dx = (kx - pivot.x) / len, dy = (ky - pivot.y) / len;
    const qClip = half(dx, dy, true);
    lineQ.style.clipPath = qClip; lineA.style.clipPath = half(dx, dy, false);
    wipe.style.clipPath = cfg.wipe ? qClip : "";
    // the question is fully hidden when the tile turns back at the far right: the next one goes in then
    const side = Math.sign(omega);
    if (side < 0 && lastSide > 0 && theta > amp * 0.55 && !dragging && questions.length > 1) { q = (q + 1) % questions.length; qText.textContent = questions[q].text; }
    if (side) lastSide = side;
    setLink(theta < 0); // the question is right of the cord, so it shows while the cord is on the left
    shadow.style.width = shadow.style.height = `${tileSize * 1.1}px`;
    shadow.style.transform = `translate(${tx - tileSize * 0.27}px, ${ty - tileSize * 0.13}px) rotate(${theta}rad)`;
    grab.style.width = grab.style.height = `${tileSize * 1.3}px`;
    grab.style.transform = `translate(${tx - tileSize * 0.65}px, ${ty - tileSize * 0.65}px)`;
    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }

  apply(); layout(); el.classList.add("pd-on");
  document.fonts?.ready.then(() => { if (alive) { refit(); layout(); } });
  raf = requestAnimationFrame(frame);

  return {
    /** change any option live, e.g. update({ colors: { bg: "#111" }, questions: ["Need a gift?"] }) */
    update(next = {}) {
      const restart = next.questions !== undefined;
      cfg = { ...cfg, ...next, colors: { ...cfg.colors, ...(next.colors || {}) } };
      if (restart) q = 0;
      apply(); layout();
    },
    destroy() {
      alive = false; el.classList.remove("pd-on", "pd-still"); lineQ.style.clipPath = ""; lineA.style.clipPath = ""; hit.setAttribute("href", cfg.answerLink || "#"); hit.setAttribute("aria-label", "Open your shop"); cancelAnimationFrame(raf); io.disconnect(); ro.disconnect();
      document.fonts?.removeEventListener?.("loadingdone", refit);
      grab.removeEventListener("pointerdown", down); grab.removeEventListener("pointermove", move);
      grab.removeEventListener("pointerup", release); grab.removeEventListener("pointercancel", release);
      scene.traverse((object) => { if (object.isMesh) { object.geometry.dispose(); object.material.dispose(); } });
      env.traverse((object) => { if (object.isMesh) { object.geometry.dispose(); object.material.dispose(); } });
      faceTex.dispose();
      envRT?.dispose(); pmrem.dispose(); renderer.dispose();
    },
  };
}
