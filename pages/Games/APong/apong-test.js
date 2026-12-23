// Deterministic test harness for pages/Games/APong/game.js.
// Stubs just enough DOM to load the real file, then drives its real logic
// (mode registry, scheme-driven input, ball loop) through the window.__apong
// dev hook. Proves the paddle count is dynamic: the 3-paddle and 4-paddle
// modes are registered and played by this harness only — the page still
// ships exactly-two-slot modes (the frontend's assumption, task 66). The
// task-83 suite drives the 3/4-pad fields (triangle/square) for wall shapes,
// slanted-wall reflection, oriented paddle hits and N-wall scoring.
// Run: node apong-test.js
"use strict";
const fs = require("fs");
const path = require("path");

// ---- minimal DOM stubs the game touches ----
const ctxCalls = { fillRect: [] };
const ctxStub = new Proxy(
  {},
  {
    get: (t, p) => {
      if (p === "fillRect") return (x, y, w, h) => { ctxCalls.fillRect.push([x, y, w, h]); };
      return t[p] || function () {};
    },
  }
);

function makeEl() {
  return {
    style: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    listeners: {},
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    focus() {},
    blur() {},
    textContent: "",
    innerHTML: "",
    value: "",
    disabled: false,
    selected: false,
    appendChild() {},
    replaceWith() {}
  };
}
const els = {};
function elById(id) { if (!els[id]) els[id] = makeEl(); return els[id]; }

const canvas = elById("game");
canvas.width = 800;
canvas.height = 800; // task 96: the canvas is a square
canvas.getBoundingClientRect = () => ({ top: 0, left: 0, width: 800, height: 800 });
canvas.getContext = () => ctxStub;

const keydownHandlers = [];
const keyupHandlers = [];
const document = {
  getElementById: elById,
  createElement: () => makeEl(),
  querySelector: () => null,
  body: { appendChild() {} },
  documentElement: { style: { setProperty() {} } }
};
let rafCb = null; // captured by the game's requestAnimationFrame; frameStep drives it
const window = {
  addEventListener(t, f) {
    if (t === "keydown") keydownHandlers.push(f);
    else if (t === "keyup") keyupHandlers.push(f);
    else if (t === "visibilitychange") visChange.push(f);
    else if (t === "pagehide") pageHide.push(f);
    else if (t === "beforeunload") unload.push(f);
  },
  requestAnimationFrame: (cb) => { rafCb = cb; return 1; }
};
const visChange = [], pageHide = [], unload = [];
document.hidden = false; // the game reads document.hidden on visibilitychange
// localStorage stub (task 98 save tests): a plain in-memory store.
const localStorage = {
  _m: new Map(),
  getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
  setItem(k, v) { this._m.set(k, String(v)); },
  removeItem(k) { this._m.delete(k); },
  clear() { this._m.clear(); }
};
let virtualNow = 0;
const performance = { now: () => virtualNow };
// ---- load the real game file ----
const gameDir = __dirname;
const src = fs.readFileSync(path.join(gameDir, "game.js"), "utf8");
const fn = new Function("window", "document", "performance", "localStorage", "requestAnimationFrame",
  src + "\n;return window.__apong;");
const api = fn(window, document, performance, localStorage, window.requestAnimationFrame);
if (!api) { console.log("FAIL: dev hook missing"); process.exit(1); }

// ---- drive the real rAF loop (deterministic 1-frame steps) ----
function frameStep() {
  virtualNow += 1000 / 60; // exactly dt = 1 frame unit
  const cb = rafCb;
  rafCb = null;
  cb(virtualNow);
}
function pump(frames) {
  for (let i = 0; i < frames; i++) frameStep();
}

// drive the real keydown/keyup handlers (as the browser would)
function keydown(key, code) {
  const ev = { key: key, code: code || key, preventDefault() {} };
  keydownHandlers.forEach((f) => f(ev));
}
function keyup(key, code) {
  const ev = { key: key, code: code || key, preventDefault() {} };
  keyupHandlers.forEach((f) => f(ev));
}

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name); }
}
const st = () => api.state;
const sl = () => api.slots();
const isCpu = (p) => p.kind === "cpu";
const isHuman = (p) => p.kind === "human";
const cpuCount = () => sl().filter(isCpu).length;
const humanCount = () => sl().filter(isHuman).length;
const label = (id) => String(document.getElementById(id).textContent); // String(): the browser coerces textContent
// Paddle position is now the along-wall scalar `off` (its center on the wall
// line). For the vertical left/right walls used by the 2-paddle tests this is
// just the paddle's vertical center, so setY(p, center) sets p.off directly.
const setY = (p, c) => { p.off = c; };
// The game's geometry constants (mirrored from game.js — the harness places
// the ball itself, so it needs them too).
const BALL_R = 8, PADDLE_H = 90;
// Deterministic ball placement just inside a wall's face: the center sits
// BALL_R + eps from the wall line so the next frame's paddleCollision or
// stationaryBounce sees it as "reached the face" (both trigger at d = -BALL_R).
const placeBallOnWall = (w, off, eps) => {
  const e = (eps === undefined) ? 0.5 : eps;
  const t = (w.len * off - (BALL_R + e)) / w.len; // along-wall fraction
  const x = w.ax + (w.bx - w.ax) * t - w.nx * (BALL_R + e);
  const y = w.ay + (w.by - w.ay) * t - w.ny * (BALL_R + e);
  api.ball.x = x;
  api.ball.y = y;
};
// The exact reflection a generic wall bounce must produce: v - 2(v.n)n.
const reflected = (vx, vy, w) => {
  const vn = vx * w.nx + vy * w.ny;
  return { x: vx - 2 * vn * w.nx, y: vy - 2 * vn * w.ny };
};
// The paddle's along-wall center (for hit tests); equals off on rectangle walls.
const pOff = (p) => (p.ref) ? ((p.cx - p.ref.ax) * p.ref.dx + (p.cy - p.ref.ay) * p.ref.dy) : p.off;

console.log("== APong deterministic tests (real game.js) ==");

// --- 1: default mode builds the expected two-slot shape ---
check("default mode is 'Easy' (medium)", sl().length === 2);
check("left slot is human, right slot is CPU (Easy)", sl()[0].kind === "human" && sl()[1].kind === "cpu");
check("CPU preset is 'medium' (the Easy brain)", sl()[1].preset === "medium");
check("mouse belongs to the human slot (Easy)", !sl()[1].schemes.some((s) => s.mouse) && sl()[0].schemes.some((s) => s.mouse));
check("scoreboard labels You / CPU", label("score-label-0") === "You" && label("score-label-1") === "CPU");

// --- 2: switching modes keeps 2 slots, swaps schemes/brain ---
api.setMode("expert");
check("Hard: CPU preset 'expert'", sl()[1].preset === "expert");
api.setMode("hard");
check("Medium: CPU preset 'hard'", sl()[1].preset === "hard");
api.setMode("human");
check("VS: two humans, no CPU", humanCount() === 2 && cpuCount() === 0);
check("VS: left keeps mouse, right is arrows", sl()[0].schemes.some((s) => s.mouse) && !sl()[1].schemes.some((s) => s.mouse));
check("VS: serve speed 6.5", api.ball.baseSpeed === 6.5);
check("VS: scoreboard labels Player 1 / Player 2", label("score-label-0") === "Player 1" && label("score-label-1") === "Player 2");
api.setMode("medium");
check("back to Easy: CPU preset 'medium', serve speed 5.5", sl()[1].preset === "medium" && api.ball.baseSpeed === 5.5);

// --- 3: control schemes route keys to the right paddle (VS) ---
api.setMode("human");
api.start();
setY(sl()[0], 145);
setY(sl()[1], 345);
// Arrow keys drive the right paddle in VS (arrows scheme on slot 1)
keydown("ArrowUp", "ArrowUp");
pump(10);
const rightY = sl()[1].off;
const leftY = sl()[0].off;
check("VS: ArrowUp moves the right paddle up", rightY < 345 && leftY === 145);
keyup("ArrowUp", "ArrowUp");
// W drives the left paddle (wasd scheme on slot 0)
keydown("w", "KeyW");
pump(10);
check("VS: W moves the left paddle up", sl()[0].off < 145 && sl()[1].off === rightY);
keyup("w", "KeyW");
// Numpad8 drives the right paddle via the arrows scheme (matched on e.code)
keydown("8", "Numpad8");
pump(10);
check("VS: Numpad8 moves the right paddle up (via e.code)", sl()[1].off < rightY);
keyup("8", "Numpad8");

// --- 4: same keys in a CPU mode drive only the human paddle ---
api.setMode("medium");
api.start();
setY(sl()[0], 145);
setY(sl()[1], 295);
const cpuY0 = sl()[1].off;
keydown("ArrowUp", "ArrowUp"); // in Easy, arrows belong to the LEFT (human) paddle
pump(10);
check("Easy: ArrowUp drives the human (left) paddle", sl()[0].off < 145);
keyup("ArrowUp", "ArrowUp");
check("Easy: ArrowUp did not move the CPU paddle", sl()[1].off === cpuY0);

// --- 5: CPU idle behavior — Easy stays put while the ball moves away ---
{
  api.setMode("medium");
  api.start();
  pump(60); // serve countdown (55) + a few frames in play
  st().mode = "playing";
  api.ball.x = 400; api.ball.y = 250; api.ball.vx = -1; api.ball.vy = 0; // moving away from wall 1
  sl()[1].reactTimer = 0;
  const y1 = sl()[1].off;
  pump(5);
  check("Easy CPU stays put while the ball moves away", sl()[1].off === y1);
}

// --- 6: a miss costs the ESCAPED wall a life (task 103); it does not end the
// match while that wall still has lives ---
{
  api.setMode("medium");
  api.start();
  pump(60);
  st().lives = [7, 7];
  st().mode = "playing";
  api.ball.x = 780; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0;
  pump(5);
  check("ball past right edge -> wall 1 (the missed wall) loses a life", st().lives[1] === 6 && st().lives[0] === 7);
  st().mode = "playing";
  api.ball.x = 15; api.ball.y = 250; api.ball.vx = -10; api.ball.vy = 0;
  pump(5);
  check("ball past left edge -> wall 0 loses a life (the other side keeps its lives)", st().lives[0] === 6 && st().lives[1] === 6);
  check("the match continues while lives remain", st().mode === "serve");
  check("lives render on the scoreboard", label("score-0") === "6" && label("score-1") === "6");
}

// --- 7: game over when the last opponent wall's lives hit 0 ---
{
  api.setMode("medium");
  api.start();
  st().lives = [7, 1]; // the CPU is one life from falling
  st().mode = "playing";
  api.ball.x = 780; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0; // wall 1 escapes -> 0 lives
  pump(5);
  check("the CPU wall's last life is gone -> game over", st().mode === "game_over");
  check("the human wall (the only live wall left) wins", st().winnerWall === 0);
  check("win title 'YOU WIN!'", label("overlay-title") === "YOU WIN!");
  api.start();
  st().lives = [1, 7];
  st().mode = "playing";
  api.ball.x = 15; api.ball.y = 250; api.ball.vx = -10; api.ball.vy = 0; // wall 0 escapes -> 0 lives
  pump(5);
  check("the human wall's last life is gone -> game over", st().mode === "game_over");
  check("win title 'CPU WINS'", label("overlay-title") === "CPU WINS");
}

// --- 8: DYNAMIC count — a 3-paddle mode (a human plus two CPUs on the right wall) ---
{
  api.registerMode("3p", { label: "3P", slots: [
    { schemes: ["wasd"], wall: 0 },
    { schemes: ["easy"], wall: 1 },
    { schemes: ["hard"], wall: 1 },
  ]});
  api.setMode("3p");
  check("3-paddle mode: three slots", sl().length === 3);
  check("3-paddle: one human + two CPUs", humanCount() === 1 && cpuCount() === 2);
  check("3-paddle: both CPUs are on wall 1, human on wall 0", sl().every((p) => (p.wall === 1 ? isCpu(p) : isHuman(p))));
  check("3-paddle: both CPUs share the right wall", sl()[1].wall === 1 && sl()[2].wall === 1);
  // A human hit arms EVERY CPU paddle (both get a reaction delay + aim error).
  st().mode = "playing";
  api.ball.x = 300; api.ball.y = 200; api.ball.vx = -8; api.ball.vy = 0; api.ball.spin = 0;
  setY(sl()[0], 50); // human right in front of the ball (off = ballY − wall top = 200 − 150)
  pump(34); // the ball (8 px/frame from x=300) crosses the human paddle -> hit
  check("3-paddle: human hit sent the ball right", api.ball.vx > 0);
  check("3-paddle: both CPUs have a reaction delay now", sl()[1].reactTimer > 0 && sl()[2].reactTimer > 0);
  // The ball escapes past the right edge: the shared wall (wall 1) gets it.
  st().lives = [7, 7];
  st().mode = "playing";
  setY(sl()[1], 45); setY(sl()[2], 45); // deterministic: CPUs parked away from the ball
  api.ball.x = 790; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0;
  pump(3);
  check("3-paddle: a miss costs the ESCAPED wall (wall 1) a life", st().lives[1] === 6 && st().lives[0] === 7);
  check("3-paddle: paddles still drawn each frame", ctxCalls.fillRect.length > 0);
}

// --- 9: DYNAMIC count — a 4-paddle mode (two paddles per wall) ---
{
  api.registerMode("4p", { label: "4P", slots: [
    { schemes: ["wasd"], wall: 0 },
    { schemes: ["easy"], wall: 0 },
    { schemes: ["hard"], wall: 1 },
    { schemes: ["arrows"], wall: 1 },
  ]});
  api.setMode("4p");
  check("4-paddle mode: four slots", sl().length === 4);
  check("4-paddle: two paddles per wall", sl().filter((p) => p.wall === 0).length === 2 && sl().filter((p) => p.wall === 1).length === 2);
  check("4-paddle: wall 0 mixes a human + a CPU", sl().filter((p) => p.wall === 0).some(isHuman) && sl().filter((p) => p.wall === 0).some(isCpu));
  check("4-paddle: wall-0 CPU is preset 'medium' (easy)", sl()[1].kind === "cpu" && sl()[1].preset === "medium");
  // Keyboard routing across four paddles: W (wasd, slot 0) vs ArrowUp (arrows, slot 3)
  api.start();
  setY(sl()[0], 145);
  setY(sl()[3], 345);
  keydown("w", "KeyW");
  keydown("ArrowUp", "ArrowUp");
  pump(10);
  check("4-paddle: W moved slot 0 up", sl()[0].off < 145);
  check("4-paddle: ArrowUp moved slot 3 up", sl()[3].off < 345);
  keyup("w", "KeyW");
  keyup("ArrowUp", "ArrowUp");
  // A hit by the wall-1 human (arrows paddle) arms the wall-0 CPU.
  st().mode = "playing";
  setY(sl()[2], 45); // park the wall-1 CPU so only the human paddle can be hit
  api.ball.x = 770; api.ball.y = 300; api.ball.vx = 8; api.ball.vy = 0;
  setY(sl()[3], 150); // wall-1 human in front of the ball (off = 300 − 150)
  pump(1);
  check("4-paddle: wall-1 human hit armed the wall-0 CPU (reactTimer set)", sl()[1].reactTimer > 0);
}

// --- 10: WALL REGISTRY — walls are a dynamic, attachable boundary ---
{
  // Reset to a clean 2-slot mode (human on the left wall, CPU on the right
  // wall). The field is the default rectangle: four walls.
  api.setMode("medium");
  const ws = () => api.walls();
  check("field is a rectangle: four walls", ws().length === 4);
  check("wall 0 = left, wall 1 = right, wall 2 = top, wall 3 = bottom",
    ws().map((w) => w.edge).join(",") === "left,right,top,bottom");
  check("left wall has the human paddle attached (active)", ws()[0].paddles.length === 1 && isHuman(ws()[0].paddles[0]));
  check("right wall has the CPU paddle attached (active)", ws()[1].paddles.length === 1 && isCpu(ws()[1].paddles[0]));
  check("top and bottom walls have nothing attached (stationary)", ws()[2].paddles.length === 0 && ws()[3].paddles.length === 0);

  // Stationary walls: top/bottom have no paddle attached, so the ball bounces
  // off their full face (the normal top/bottom bounce, now via the registry).
  st().lives = [7, 7];
  st().mode = "playing";
  api.ball.x = 400; api.ball.y = 160; api.ball.vx = 0; api.ball.vy = -10; api.ball.spin = 0; // just inside the top wall (y=150)
  pump(1);
  check("stationary top wall: ball bouncing up bounces off (vy reversed)", api.ball.vy > 0 && st().mode === "playing");
  api.ball.y = 640; api.ball.vy = 10; // just inside the bottom wall (y=650)
  pump(1);
  check("stationary bottom wall: ball bouncing down bounces off (vy reversed)", api.ball.vy < 0 && st().mode === "playing");

  // The wall count is dynamic — redefine the field (two walls) and re-attach.
  api.setWalls([{ wall: 0, edge: "left" }, { wall: 1, edge: "right" }]);
  check("setWalls: two walls remain (the field shape changed)", ws().length === 2);
  check("setWalls: the paddles re-attach to the matching walls", ws()[0].paddles.length === 1 && ws()[1].paddles.length === 1);

  // ... and back to a full rectangle so the later suites start from the
  // default field (setWalls does not restore the rectangle on its own).
  api.setMode("medium");
  check("setMode rebuilds the rectangle after setWalls", ws().length === 4 && ws().map((w) => w.edge).join(",") === "left,right,top,bottom");

  // Detach a player/cpu from wall 1: a mode with both paddles on wall 0
  // leaves wall 1 with nothing attached -> it is stationary; the ball bounces
  // off the wall's full face instead of passing to score.
  api.registerMode("onewall", { label: "1W", slots: [
    { schemes: ["wasd"], wall: 0 },
    { schemes: ["easy"], wall: 0 },
  ]});
  api.setMode("onewall");
  check("both paddles attach to wall 0; wall 1 has nothing attached", ws()[0].paddles.length === 2 && ws()[1].paddles.length === 0);
  st().mode = "playing";
  st().lives = [7, 7];
  api.ball.x = 770; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0; api.ball.spin = 0;
  pump(3);
  check("unattached right wall: ball bounces off (no life lost, still playing)", st().lives[1] === 7 && st().mode === "playing");
  check("unattached right wall: ball now moving left (reflected)", api.ball.vx < 0);
}

// --- 11: task 83 — the new wall geometry, physics: the 3/4-pad fields ---
// The suite's rectangle tests only ever touch left/right; these exercise the
// triangle and square: per-mode wall shapes, slanted-wall reflection,
// oriented (non-axis-aligned) paddle hits, and N-wall scoring.
{
  // near(a, b) — exact (1e-6) for shape assertions; near(a, b, tol) —
  // a tolerance for the physics (a frame of motion adds rounding).
  const near = (a, b, tol) => Math.abs(a - b) < (tol === undefined ? 1e-6 : tol);

  // -- Per-mode wall-shape assertions: the three shipped field shapes differ --
  api.setMode("medium"); // rectangle (the 2-pad default)
  check("shape: rectangle — 4 walls, left/right vertical + top/bottom horizontal",
    api.walls().length === 4 &&
    near(api.walls()[0].len, 500) && near(api.walls()[1].len, 500) &&
    near(Math.abs(api.walls()[0].dx), 0) && near(Math.abs(api.walls()[2].dy), 0));

  api.setMode("tri3"); // triangle (3-pad)
  let tw = api.walls();
  const TBASE = (800 / 2 - 18) * Math.sqrt(3); // = TRI_SIDE (task 96: the triangle is sized to the width)
  check("shape: triangle — 3 walls (wall 0 = base, 1 & 2 = slants)", tw.length === 3 && tw[0].wall === 0 && tw[1].wall === 1 && tw[2].wall === 2);
  check("shape: triangle — all three sides equal (side = TRI_SIDE), base vertical, slants 60° (dy component ±0.5)",
    near(tw[0].len, TBASE) && near(tw[1].len, TBASE) && near(tw[2].len, TBASE) &&
    near(Math.abs(tw[0].dy), 1) && near(Math.abs(tw[1].dy), 0.5) && near(Math.abs(tw[2].dy), 0.5));
  check("shape: triangle — the base normal points LEFT (out of the field, away from the interior)",
    near(tw[0].nx, -1) && near(tw[0].ny, 0));
  check("shape: triangle — slant normals point OUT at ±60° (the two slanted directions of a 3-pad field)",
    near(tw[1].nx, 0.5) && near(tw[1].ny, -Math.sqrt(3) / 2) && near(tw[2].nx, 0.5) && near(tw[2].ny, Math.sqrt(3) / 2));

  // -- Slanted-wall reflection: the generic bounce v' = v - 2(v.n)n on a slant.
  // tri3's slant walls each carry a paddle, so a full-face bounce needs a wall
  // with nothing attached: register a 2-paddle triangle mode whose paddles sit
  // on the base (wall 0) and the lower slant (wall 2) — the upper slant
  // (wall 1) is then stationary and reflects off its full face. The triangle's
  // interior sits below the upper slant (base at x≈300, apex at x≈651).
  api.registerMode("slantbounce", { label: "SL", field: "triangle", slots: [
    { schemes: ["wasd"], wall: 0 },
    { schemes: ["easy"], wall: 2 },
  ]});
  api.setMode("slantbounce");
  tw = api.walls();
  check("slantbounce: upper slant is stationary (no paddle); base + lower slant have one each",
    tw[1].paddles.length === 0 && tw[0].paddles.length === 1 && tw[2].paddles.length === 1);
  st().lives = [7, 7, 7];
  st().mode = "playing";
  // Ball well inside the triangle, aimed up toward the upper slant. It reaches
  // the slant's full face mid-pump and must bounce — not exit.
  api.ball.x = 440; api.ball.y = 260; api.ball.vx = 0; api.ball.vy = -6; api.ball.spin = 0;
  pump(10); // the ball reaches the slant face mid-pump (the base/lower paddles are far away)
  const wantUp = reflected(0, -6, tw[1]);
  check("slanted wall: a ball aimed at the upper slant reflects (stays in play, no life lost)", st().mode === "playing" && st().lives[1] === 7);
  check("slanted wall: reflection matches v - 2(v.n)n (upper slant)", near(api.ball.vx, wantUp.x, 0.01) && near(api.ball.vy, wantUp.y, 0.01));
  check("slanted wall: reflected ball moves away from the slant (v.n < 0)", (api.ball.vx * tw[1].nx + api.ball.vy * tw[1].ny) < 0);
  // Now the LOWER slant is the stationary wall: a second registered mode with
  // the upper slant carrying the paddle instead. The interior sits above the
  // lower slant, so the ball is aimed down (+y) and must reflect off its face.
  api.registerMode("slantbounce2", { label: "SL2", field: "triangle", slots: [
    { schemes: ["wasd"], wall: 0 },
    { schemes: ["easy"], wall: 1 },
  ]});
  api.setMode("slantbounce2");
  tw = api.walls();
  st().mode = "playing";
  api.ball.x = 440; api.ball.y = 560; api.ball.vx = 0; api.ball.vy = 6; api.ball.spin = 0;
  pump(10); // the ball reaches the lower slant face mid-pump
  const wantLo = reflected(0, 6, tw[2]);
  check("slanted wall (lower slant): reflection matches v - 2(v.n)n", near(api.ball.vx, wantLo.x, 0.01) && near(api.ball.vy, wantLo.y, 0.01));

  // -- Oriented paddle hit on a slant: the return is the wall's INWARD normal
  // (a slanted direction — NOT a horizontal axis). Back to the full tri3 field,
  // park the upper-slant paddle at the slant's middle and aim the ball from
  // 30px inside the field straight down the slant's outward normal — it hits
  // the paddle's center (s ≈ 0, no deflection) and returns along the inward normal.
  api.setMode("tri3");
  tw = api.walls();
  const slantMid = [(tw[1].ax + tw[1].bx) / 2, (tw[1].ay + tw[1].by) / 2];
  setY(sl()[1], tw[1].len / 2);
  api.ball.x = slantMid[0] - tw[1].nx * 30; // 30px inside the field, on the outward normal
  api.ball.y = slantMid[1] - tw[1].ny * 30;
  api.ball.vx = tw[1].nx * 6; api.ball.vy = tw[1].ny * 6; api.ball.spin = 0; // toward the slant
  pump(6); // closes the 30px gap and meets the paddle's center
  check("oriented hit: the slant paddle hit the ball and sent it back into the triangle",
    st().mode === "playing" && (api.ball.vx * tw[1].nx + api.ball.vy * tw[1].ny) < 0);
  check("oriented hit: the return runs along the slant's inward normal (slanted, not axis-aligned)",
    near(api.ball.vx / Math.hypot(api.ball.vx, api.ball.vy), -tw[1].nx, 0.01) &&
    near(api.ball.vy / Math.hypot(api.ball.vx, api.ball.vy), -tw[1].ny, 0.01));

  // -- N-wall scoring (triangle): a miss through the upper slant scores the
  // base (wall 0) — in an equilateral triangle every pair of normals has the
  // same dot (−0.5), so oppositeWall's most-anti-parallel rule resolves the
  // tie to the first wall in the registry (wall 0). Park the upper-slant
  // paddle near the apex (far from the slant's middle) and send the ball past
  // it, through the slant's middle, so it escapes and scores the opposite wall.
  tw = api.walls();
  setY(sl()[1], tw[1].len - 5);
  st().lives = [7, 7, 7];
  st().mode = "playing";
  api.ball.x = slantMid[0] - tw[1].nx * 10; // 10px inside the triangle
  api.ball.y = slantMid[1] - tw[1].ny * 10;
  api.ball.vx = tw[1].nx * 6; api.ball.vy = tw[1].ny * 6; api.ball.spin = 0; // toward the slant
  pump(8); // crosses the slant (the parked paddle is near the apex, far away) and escapes
  check("N-wall miss (triangle): the ball's escape costs the ESCAPED wall (the upper slant, wall 1) a life",
    st().lives[1] === 6 && st().lives[0] === 7 && st().lives[2] === 7);

  // -- The square: same generic physics on 4 walls, N-wall scoring --
  api.setMode("sq4");
  let qw = api.walls();
  check("shape: square — 4 walls, all sides = 764 (a true square that fills the 800×800 canvas)", qw.length === 4 && qw.every((w) => near(w.len, 764)));
  check("shape: square — normals point out (left -x, top -y, right +x, bottom +y)",
    near(qw[0].nx, -1) && near(qw[1].ny, -1) && near(qw[2].nx, 1) && near(qw[3].ny, 1));
  // A miss through the top wall (wall 1) scores the bottom (wall 3): the exact
  // anti-parallel pair. Park the top paddle at its a-end (top-LEFT corner, off
  // 5) and send the ball through the top wall's RIGHT side (x=600, clear of
  // the paddle's span) so it escapes rather than being saved.
  setY(sl()[1], 5);
  st().lives = new Array(4).fill(7); // resize to the 4-wall field
  st().mode = "playing";
  api.ball.x = 600; api.ball.y = 18 + 10; // 10px inside the top wall, at x=600 (right of the paddle)
  api.ball.vx = 0; api.ball.vy = -6; api.ball.spin = 0;
  pump(6); // crosses the top wall and escapes
  check("N-wall miss (square): the ball's escape costs the top wall (wall 1) a life",
    st().lives[1] === 6 && st().lives[0] === 7 && st().lives[2] === 7 && st().lives[3] === 7);
  // A hit by the right-wall paddle (wall 2): park it at the wall's middle and
  // send the ball into it — the return is along the wall's inward normal
  // (leftward, -x), a horizontal return, but via the generic oriented path.
  // (The top-escape point above left the game in the serve countdown; the ball
  // only moves while playing.)
  qw = api.walls();
  setY(sl()[2], qw[2].len / 2);
  st().mode = "playing";
  const rightMid = [(qw[2].ax + qw[2].bx) / 2, (qw[2].ay + qw[2].by) / 2];
  api.ball.x = rightMid[0] - qw[2].nx * 10; // 10px INSIDE the square, on the right wall
  api.ball.y = rightMid[1];
  api.ball.vx = 6; api.ball.vy = 0; api.ball.spin = 0; // toward the right wall
  pump(6); // closes the 10px gap and meets the paddle's center
  check("oriented hit (square): the right-wall paddle hit sent the ball left, along the wall's inward normal",
    st().mode === "playing" && api.ball.vx < 0 && near(api.ball.vy, 0));

  // -- Back to the rectangle: the classic physics is unchanged --
  api.setMode("medium");
  check("back to the rectangle: 4 walls, classic left/right/top/bottom", api.walls().length === 4 && api.walls().map((w) => w.edge).join(",") === "left,right,top,bottom");
}

// --- 12: dropping back to a smaller mode rebuilds cleanly, no residue ---
{
  api.setMode("medium");
  check("back to 2 slots after a 4-slot mode (surplus dropped)", sl().length === 2);
  check("left slot wall 0, right slot wall 1 (wall re-mapped)", sl()[0].wall === 0 && sl()[1].wall === 1);
  check("right slot is the CPU again", sl()[1].kind === "cpu" && sl()[1].wall === 1);
  api.reset();
  check("reset: ready screen with paddles centered", st().mode === "ready" && sl().every((p) => p.off === p.ref.len / 2));
}

// --- 13: task 82 — paddle-count selector logic + dynamic scoreboard ---
{
  // The 3/4-paddle CPU modes are generated for every difficulty (task 52 rule:
  // VS = all paddles human, otherwise 1 human + the rest CPU).
  const gen = ["cpu-3", "cpu-4"].every((p) => ["medium", "hard", "expert"].every((d) => !!api.modes[p + "-" + d]));
  check("all six generated cpu-<n>-<difficulty> modes registered", gen);
  // Their labels are "<base shape> · <difficulty>" (the game-over overlay uses
  // them) — a regression check: the label once read from the base KEY string
  // ("tri3"), not the base MODE, so it rendered "undefined · Easy".
  check("generated cpu modes carry a real label (base shape + difficulty, no 'undefined')",
    ["cpu-3", "cpu-4"].every((p) => ["medium", "hard", "expert"].every((d) => {
      const l = (api.modes[p + "-" + d].label || "").split("\u00b7");
      return l.length === 2 && l[0].trim() === (p === "cpu-3" ? "3-pad" : "4-pad") && l[1].trim() !== "undefined" && !l[1].includes("undefined");
    })));

  // The selector logic (Mode × Paddles -> mode key), exactly as the page's
  // <select> handlers use it: 2 paddles -> the classic keys, VS -> the all-
  // human tri3v/sq4v, difficulty modes -> the generated cpu-N-<difficulty>.
  check("computeModeKey: 2 paddles keeps the mode key", api.computeModeKey("medium", 2) === "medium" && api.computeModeKey("human", 2) === "human");
  check("computeModeKey: VS -> all-human keys", api.computeModeKey("human", 3) === "tri3v" && api.computeModeKey("human", 4) === "sq4v");
  check("computeModeKey: difficulty -> generated cpu mode (a real key)", ["medium", "hard", "expert"].every((d) => !!api.modes[api.computeModeKey(d, 3)]) && ["medium", "hard", "expert"].every((d) => !!api.modes[api.computeModeKey(d, 4)]));

  // 2-paddle: two scoreboard blocks (the side walls; top/bottom stationary).
  api.setMode("medium");
  check("2-pad: two scoreboard blocks (You / CPU)", label("score-label-0") === "You" && label("score-label-1") === "CPU" && sl().length === 2);

  // 3-paddle CPU (triangle): human on wall 0 + a CPU on each slant.
  api.setMode("cpu-3-medium");
  check("3-pad: triangle field, three walls", api.walls().length === 3);
  // Task 91: all three sides equal (a true equilateral triangle).
  check("3-pad: equilateral — all three sides equal", (() => { const l = api.walls().map((w) => Math.hypot(w.bx - w.ax, w.by - w.ay)); return Math.max(...l) - Math.min(...l) < 0.01; })());
  // Task 92: the field is centered on the ball's spawn point (400, 400), so the
  // walls go around the center evenly — the triangle's centroid is the spawn.
  check("3-pad: centroid is the ball's spawn point (400, 400)", (() => { const ws = api.walls(); const cx = ws.reduce((s, w) => s + (w.ax + w.bx) / 2, 0) / ws.length; const cy = ws.reduce((s, w) => s + (w.ay + w.by) / 2, 0) / ws.length; return Math.abs(cx - 400) < 0.01 && Math.abs(cy - 400) < 0.01; })());
  check("3-pad: one human + two CPUs", humanCount() === 1 && cpuCount() === 2);
  check("3-pad: scoreboard three blocks (You / CPU / CPU 2)", label("score-label-0") === "You" && label("score-label-1") === "CPU" && label("score-label-2") === "CPU 2");

  // 4-paddle CPU (square): human on wall 0 + a CPU on each of the other walls.
  api.setMode("cpu-4-expert");
  check("4-pad: square field, four walls", api.walls().length === 4);
  // Task 91: all four sides equal and the diagonals equal — a true square,
  // not just an equal-sided rhombus.
  check("4-pad: square — all four sides equal", (() => { const l = api.walls().map((w) => Math.hypot(w.bx - w.ax, w.by - w.ay)); return Math.max(...l) - Math.min(...l) < 0.01; })());
  // Task 92: the square is centered on the ball's spawn point (400, 400).
  check("4-pad: centroid is the ball's spawn point (400, 400)", (() => { const ws = api.walls(); const cx = ws.reduce((s, w) => s + (w.ax + w.bx) / 2, 0) / ws.length; const cy = ws.reduce((s, w) => s + (w.ay + w.by) / 2, 0) / ws.length; return Math.abs(cx - 400) < 0.01 && Math.abs(cy - 400) < 0.01; })());
  check("4-pad: square — diagonals equal (right angles)", (() => { const ws = api.walls(); const mid = (w) => [(w.ax + w.bx) / 2, (w.ay + w.by) / 2]; const m0 = mid(ws[0]), m2 = mid(ws[2]), m1 = mid(ws[1]), m3 = mid(ws[3]); return Math.abs(Math.hypot(m2[0] - m0[0], m2[1] - m0[1]) - Math.hypot(m3[0] - m1[0], m3[1] - m1[1])) < 0.01; })());
  check("4-pad: one human + three CPUs", humanCount() === 1 && cpuCount() === 3);
  check("4-pad: scoreboard four blocks (You / CPU / CPU 2 / CPU 3)", label("score-label-0") === "You" && label("score-label-1") === "CPU" && label("score-label-2") === "CPU 2" && label("score-label-3") === "CPU 3");
  check("4-pad: every CPU uses the chosen brain (expert)", sl()[1].preset === "expert" && sl()[2].preset === "expert" && sl()[3].preset === "expert");

  // The life values render on every block, one number per wall.
  api.state.lives = [1, 2, 3, 4];
  api.setMode("cpu-4-expert"); // re-run applyMode -> updateScores renders the live lives
  check("lives render on the 4-block scoreboard", label("score-0") === "1" && label("score-1") === "2" && label("score-2") === "3" && label("score-3") === "4");

  // VS with more paddles = every paddle human, labelled Player 1..n.
  api.setMode("tri3v");
  check("3-pad VS: all three paddles human", sl().every((p) => p.kind === "human"));
  check("3-pad VS: scoreboard labels Player 1/2/3", label("score-label-0") === "Player 1" && label("score-label-1") === "Player 2" && label("score-label-2") === "Player 3");
  api.setMode("sq4v");
  check("4-pad VS: all four paddles human", sl().every((p) => p.kind === "human"));
  check("4-pad VS: scoreboard labels Player 1..4", label("score-label-0") === "Player 1" && label("score-label-3") === "Player 4");

  // The controls hint names each paddle's keys for the current mode.
  api.setMode("cpu-4-expert");
  check("controls hint names the human paddle's keys", label("controls-hint").includes("W/S") && label("controls-hint").includes("Space"));
}

// --- 14: task 84 — hard (expert) CPU strategies: edge bounce & flick ---
// The expert brain ("Hard") picks, per incoming ball, one of: a plain
// return, an edge bounce (park so the ball lands on the paddle's end) or a
// flick (a moving paddle at contact punches spin into the return).
{
  api.setMode("expert");
  const cpu = sl()[1];

  // The roll happens in paddleHit: after a human hit the expert CPU's
  // strategy is either null (plain) or { type: "edge"|"flick", side: 1|-1 }.
  const shapes = [];
  for (let i = 0; i < 60; i++) {
    st().mode = "playing";
    st().lives = [7, 7];
    api.ball.x = 30; api.ball.y = 400; api.ball.vx = -6; api.ball.vy = 0; api.ball.spin = 0; // left -> hits human
    setY(sl()[0], 250); // human paddle right in front of the ball -> hit this frame
    cpu.reactTimer = 0; cpu.strategy = null;
    pump(1);
    const s = cpu.strategy;
    shapes.push(!s ? "plain" : s.type + (s.side < 0 ? "-" : "+"));
  }
  const counts = {};
  for (const s of shapes) counts[s] = (counts[s] || 0) + 1;
  check("expert CPU: every hit re-rolls a valid strategy (plain/edge±/flick±)",
    shapes.every((s) => /^(plain|edge[+-]|flick[+-])$/.test(s)));
  check("expert CPU: plain returns still common", (counts.plain || 0) >= 5);
  check("expert CPU: edge bounces rolled", (counts["edge+"] || 0) + (counts["edge-"] || 0) >= 5);
  check("expert CPU: flicks rolled", (counts["flick+"] || 0) + (counts["flick-"] || 0) >= 5);

  // The Easy (medium) brain has no strategyChance: its CPU never gets a plan.
  api.setMode("medium");
  const cpuE = sl()[1];
  for (let i = 0; i < 10; i++) {
    st().mode = "playing";
    st().lives = [7, 7];
    api.ball.x = 30; api.ball.y = 400; api.ball.vx = -6; api.ball.vy = 0; api.ball.spin = 0;
    setY(sl()[0], 250);
    cpuE.reactTimer = 0; cpuE.strategy = null;
    pump(1);
  }
  check("Easy (medium) CPU never gets a strategy (no strategyChance)", cpuE.strategy === null);

  // Aiming is verified by committing a strategy directly and watching the CPU
  // settle onto its target (the ball is parked far away, so it never reaches
  // the paddle during the settle). The ball crosses wall 1 (right, x=782) at
  // y=250 (straight shot); the edge point for side +1 is 250 + 45 = 295.
  api.setMode("expert");
  const cpuH = sl()[1];
  st().mode = "playing";
  st().lives = [7, 7];
  api.ball.x = 400; api.ball.y = 400; api.ball.vx = 6; api.ball.vy = 0; api.ball.spin = 0;
  cpuH.reactTimer = 0; cpuH.error = 0;
  cpuH.strategy = { type: "edge", side: 1 };
  cpuH.off = 285; // 10 short of the edge point: it settles onto it
  pump(12);
  check("edge strategy: CPU parks at the edge point (off ≈ 295)", Math.abs(cpuH.off - 295) < 5);

  // Flick: the paddle leads the edge point by up to 30 (the overshoot cap) in
  // its travel direction, so it settles 30 higher (off ≈ 325) than the edge
  // commit (295) — the ball is still ~60 frames away, so no contact yet.
  st().mode = "playing";
  st().lives = [7, 7];
  api.ball.x = 400; api.ball.y = 400; api.ball.vx = 6; api.ball.vy = 0; api.ball.spin = 0;
  cpuH.reactTimer = 0; cpuH.error = 0;
  cpuH.strategy = { type: "flick", side: 1 };
  cpuH.off = 315; // 10 short of the led point: it settles onto it
  pump(12);
  check("flick strategy: CPU leads the edge point (settles ≈ 325, not 295)",
    Math.abs(cpuH.off - 325) < 5);

  // Plain return (no strategy): the CPU must track the ball's projected
  // crossing point — the default behavior. Regression: the task-84 strategy
  // branch once replaced the plain aim, leaving target at the wall midpoint,
  // so the CPU never moved on any difficulty.
  api.setMode("expert");
  const cpuT = sl()[1];
  st().mode = "playing";
  st().lives = [7, 7];
  api.ball.x = 400; api.ball.y = 400; api.ball.vx = 6; api.ball.vy = -1; api.ball.spin = 0; // after 40 frames the ball's off is 210 (it tracks the ball's current position)
  cpuT.reactTimer = 0; cpuT.error = 0;
  cpuT.strategy = null;
  cpuT.off = 250; // parked at the wall midpoint
  pump(10);
  check("plain return: CPU starts tracking the incoming ball (off < 245)", cpuT.off < 245);
  pump(30);
  check("plain return: CPU tracks the crossing point (off ≈ 210, ball y ≈ 210)", Math.abs(cpuT.off - 210) < 8);

  // An edge commit actually produces an edge return: the ball is straight for
  // the wall (y=250); the edge point (295, side +1) is where the paddle parks;
  // the ball's contact offset is s = 250 - 295 = -45 (paddle at its end) ->
  // the return deflection is (45/53)·50° ≈ 42.4°, far steeper than a central
  // hit (which would return near 0°).
  api.setMode("expert");
  const cpuX = sl()[1];
  st().mode = "playing";
  st().lives = [7, 7];
  api.ball.x = 400; api.ball.y = 400; api.ball.vx = 6; api.ball.vy = 0; api.ball.spin = 0;
  cpuX.reactTimer = 0; cpuX.error = 0;
  cpuX.strategy = { type: "edge", side: 1 };
  cpuX.off = 295; // already parked at the edge point
  pump(80); // ball flies to wall 1, hits the paddle edge, returns
  const want = Math.sin((45 / 53) * (50 * Math.PI) / 180);
  check("edge strategy: the edge return is steeply deflected (≈42°, vs ≈0° for a center hit)",
    st().mode === "playing" && api.ball.vx < 0 &&
    Math.abs(Math.abs(api.ball.vy) / Math.hypot(api.ball.vx, api.ball.vy) - want) < 0.02);
}

// --- 15: task 87 — the curve (spin) effect is stronger and lasts longer ---
// A punch leaves ball.spin (punch × spinFactor) which nudges vy every frame,
// decaying × decay per frame. Task 87 raised spinFactor 0.05 → 0.06 (stronger
// curve per punch) and decay 0.96 → 0.97 (the curve survives most of the
// flight instead of fading in the first third).
{
  api.setMode("medium");
  check("MOMENTUM: spinFactor raised to 0.06 (was 0.05)", api.momentum.spinFactor === 0.06);
  check("MOMENTUM: decay slowed to 0.98 (was 0.96) so the curve lasts ~2x longer", api.momentum.decay === 0.98);

  // A punch of ~2 leaves spin ≈ 0.12. Give the ball that spin (parked high,
  // moving slowly right — vx 1.5 keeps it inside the field for the whole ~170-
  // frame run, bouncing off the stationary top/bottom walls only) and measure
  // the vy deflection: with the new constants it reaches ≈2.7 in 30 frames
  // (the old 0.05/0.96 reached only ≈1.8), and the spin is still alive after
  // 100 frames (the old 0.96 decay had already faded it to zero by ~frame 80).
  st().mode = "playing";
  st().lives = [7, 7];
  api.ball.x = 390; api.ball.y = 210; api.ball.vx = 1.5; api.ball.vy = 0; api.ball.spin = 2 * api.momentum.spinFactor;
  pump(30);
  check("curve: a punch spin deflects noticeably (|vy| ≈ 2.7 after 30 frames, old constants ≈ 1.8)",
    st().mode === "playing" && Math.abs(api.ball.vy) > 2.5);
  pump(70);
  check("curve: the spin is still alive after 100 frames (old 0.96 decay had faded it to ~frame 80)",
    api.ball.spin > 0);
  check("curve: the ball is still in play during the long curve (no accidental score)",
    st().mode === "playing");
  // The spin still fades eventually (it is decaying, not constant).
  const sAt100 = api.ball.spin;
  pump(70); // to ~frame 170: 0.98^170 * 0.12 drops below the 0.004 cutoff
  check("curve: the spin eventually fades to 0 (decay still works)", api.ball.spin === 0 && sAt100 > 0);
}

// --- 16: task 98 — automatic save state (mirrors ASnake task 64) ---
// One localStorage slot, no user controls: written on every pause, cleared on
// game over / new game, restored on page load. The same game instance saves
// and restores, so the restore path is exercised exactly as on a reload.
{
  const SAVE = "hg75_apong_save";
  localStorage.clear();

  // ready/game-over must not be saved
  api.setMode("medium");
  api.reset();
  api.save();
  check("ready state is not saved", localStorage.getItem(SAVE) === null);

  // a playing rally is saved on pause and the save carries the live state
  api.start(); // READY -> SERVE
  st().mode = "playing";
  st().lives = [2, 1, 7, 7]; // per-wall lives (the default field has 4 walls)
  st().rally = 9;
  api.ball.x = 300; api.ball.y = 250; api.ball.vx = -4; api.ball.vy = 1.5;
  api.ball.speed = 7.4; api.ball.spin = 0.05;
  setY(sl()[0], 140); setY(sl()[1], 360);
  api.save();
  const saved1 = JSON.parse(localStorage.getItem(SAVE));
  check("pause save exists while playing", !!saved1);
  check("save carries lives", saved1.lives[0] === 2 && saved1.lives[1] === 1);
  check("save carries ball + paddle positions", saved1.ball.x === 300 && saved1.ball.y === 250 && saved1.paddles[0] === 140 && saved1.paddles[1] === 360);

  // the pause flow (the real key path): playing -> pause writes the save
  keydown(" ", "Space"); // the game's keydown handler toggles the pause
  check("space pauses a playing game", st().mode === "paused");
  check("pause wrote the save slot", !!localStorage.getItem(SAVE));

  // a new game clears the save
  api.start();
  check("a new game clears the save", localStorage.getItem(SAVE) === null);

  // game over clears the save (a lost match is not resumed later)
  st().mode = "playing";
  st().lives = [7, 3, 7, 7];
  api.save();
  check("playing save exists before the match-deciding miss", !!localStorage.getItem(SAVE));
  st().lives[1] = 1; // the CPU wall is one life from the end
  api.ball.x = 790; api.ball.y = 400; api.ball.vx = 6; api.ball.vy = 0; // past the right paddle
  pump(2);
  check("game over is reached", st().mode === "game_over");
  check("game over clears the save", localStorage.getItem(SAVE) === null);

  // restore: set up a known saved pause, then rehydrate (mirrors a page load)
  api.start();
  st().mode = "playing";
  st().lives = [5, 2, 7, 7];
  st().rally = 3;
  api.ball.x = 500; api.ball.y = 300; api.ball.vx = 5; api.ball.vy = -2;
  api.ball.speed = 6.8; api.ball.spin = 0;
  setY(sl()[0], 200); setY(sl()[1], 330);
  api.save();
  check("restore returns true when a save exists", api.restore() === true);
  check("restored mode is paused", st().mode === "paused");
  check("restored lives match", st().lives[0] === 5 && st().lives[1] === 2);
  check("restored ball matches", api.ball.x === 500 && api.ball.y === 300 && api.ball.vx === 5 && api.ball.vy === -2);
  check("restored paddles match", sl()[0].off === 200 && sl()[1].off === 330);
  check("a restore consumes the save", localStorage.getItem(SAVE) === null);
  check("restore is a no-op with no save", api.restore() === false);

  // pause mid-SERVE: the countdown survives a reload, and resume continues it
  // (a serve with a remaining timer comes back to the countdown, not to play)
  api.start(); // READY -> SERVE, serveTimer = 55, ball centered
  st().serveTimer = 40;
  keydown(" ", "Space"); // the real pause path (SERVE -> PAUSED, writes the save)
  api.restore();
  check("a mid-serve pause restores as paused", st().mode === "paused");
  check("the serve countdown survived the save", st().serveTimer === 40);
  keydown(" ", "Space"); // resume -> the countdown continues (not a launch yet)
  check("resuming a mid-serve pause returns to the serve countdown", st().mode === "serve");
  pump(45); // the saved countdown runs down (a few extra frames: dt is not exactly 1.0)
  check("the countdown then launches the ball (serve -> playing)", st().mode === "playing");

  // pause mid-RALLY: the ball keeps its exact velocity, resume continues the rally
  api.start();
  st().mode = "playing";
  st().serveTimer = 0;
  api.ball.x = 400; api.ball.y = 400; api.ball.vx = 3; api.ball.vy = 0;
  setY(sl()[0], 400);
  api.save(); // a rally saved straight from playing (the 15 s autosave does this too)
  api.restore();
  check("a mid-rally save restores as paused too", st().mode === "paused");
  check("the rally ball kept its exact velocity", api.ball.vx === 3 && api.ball.vy === 0 && api.ball.x === 400);
  keydown(" ", "Space"); // resume the restored rally via the real key path
  check("resuming a restored rally goes back to play", st().mode === "playing");
  pump(5);
  check("the restored rally keeps moving", api.ball.x > 400);

  // a save from a different paddle count falls back to a fresh game
  api.start();
  st().mode = "playing";
  api.save();
  const mismatch = JSON.parse(localStorage.getItem(SAVE));
  mismatch.paddles = [100, 200, 300, 400]; // 4 paddles, but the mode has 2 slots
  mismatch.lives = [1, 2, 3, 4]; // from a 4-wall field
  localStorage.setItem(SAVE, JSON.stringify(mismatch));
  check("a mismatched paddle count falls back to a fresh game", api.restore() === false);
  check("the mismatched save is consumed (cleared)", localStorage.getItem(SAVE) === null);

  // corrupt data also falls back to a fresh game
  localStorage.setItem(SAVE, "{not json");
  check("corrupt data falls back to a fresh game", api.restore() === false);
  check("corrupt data is cleared", localStorage.getItem(SAVE) === null);

  // leaving the tab mirrors the live state (visibilitychange/pagehide)
  api.start();
  st().mode = "playing";
  api.ball.x = 350; api.ball.y = 400; api.ball.vx = 4; api.ball.vy = 0;
  setY(sl()[0], 400);
  api.clearSave();
  document.hidden = true;
  visChange.forEach((f) => f());
  check("hiding the tab saves the live state", !!localStorage.getItem(SAVE));
  document.hidden = false;
  api.clearSave();
  pageHide.forEach((f) => f());
  check("pagehide saves the live state", !!localStorage.getItem(SAVE));
  api.clearSave();
  unload.forEach((f) => f());
  check("beforeunload saves the live state", !!localStorage.getItem(SAVE));
}

// --- 17: task 103 — the life system (points are gone) ---
// A miss costs the ESCAPED wall a life; in a 3/4-paddle game a wall whose
// lives hit 0 becomes SOLID (the ball bounces off its full face) and the
// match continues until one wall is left. The Lives toolbar selector sets
// START_LIVES for the next match.
{
  const wById = (id) => api.walls().find((w) => w.wall === id);

  // -- 3-paddle (cpu-3-medium): a wall losing its last life becomes solid --
  // Triangle field: wall 0 = base (the human), wall 1 = upper slant,
  // wall 2 = lower slant (both CPUs).
  api.setMode("cpu-3-medium");
  api.start();
  st().lives = [7, 7, 1]; // the lower slant (wall 2) is one miss from going out
  const tw = api.walls();
  const lowMid = [(tw[2].ax + tw[2].bx) / 2, (tw[2].ay + tw[2].by) / 2];
  st().mode = "playing";
  api.ball.x = lowMid[0] + tw[2].nx * 40; // well past the lower slant (outside the field)
  api.ball.y = lowMid[1] + tw[2].ny * 40;
  api.ball.vx = tw[2].nx * 5; api.ball.vy = tw[2].ny * 5; api.ball.spin = 0;
  pump(3);
  check("3-pad: the escaped wall's last life is gone (lives [7,7,0])", st().lives[2] === 0 && st().lives[0] === 7 && st().lives[1] === 7);
  check("3-pad: the match CONTINUES (not game over yet — 2 walls are left)", st().mode === "serve");
  check("3-pad: the wall is solidified (its paddle was removed from the wall)", wById(2).solid === true && wById(2).paddles.length === 0);
  const solidSlot = sl().find((p) => p.wall === 2);
  check("3-pad: the solid wall's paddle slot is marked inactive (no more input/updates)", solidSlot.inactive === true);
  check("3-pad: the scoreboard keeps the solid wall's block, labelled 'Wall', showing 0", label("score-label-2") === "Wall" && label("score-2") === "0");

  // -- The solid wall now bounces like a full-face wall --
  pump(60); // serve countdown -> playing
  check("3-pad: the countdown ran (the game is playing again)", st().mode === "playing");
  const mid2 = [(wById(2).ax + wById(2).bx) / 2, (wById(2).ay + wById(2).by) / 2];
  api.ball.x = mid2[0] - wById(2).nx * 10;
  api.ball.y = mid2[1] - wById(2).ny * 10;
  api.ball.vx = wById(2).nx * 6; api.ball.vy = wById(2).ny * 6; api.ball.spin = 0; // into the solid wall
  pump(3);
  const vn = api.ball.vx * wById(2).nx + api.ball.vy * wById(2).ny;
  check("3-pad: the ball bounces off the SOLID wall's full face", st().mode === "playing" && vn < 0);
  check("3-pad: a bounce off the solid wall costs no life", st().lives[2] === 0);

  // -- The game ends when only one wall is left --
  st().lives[1] = 1; // the upper slant is now one miss from going out
  st().mode = "playing";
  const upMid = [(wById(1).ax + wById(1).bx) / 2, (wById(1).ay + wById(1).by) / 2];
  api.ball.x = upMid[0] + wById(1).nx * 40; // well past the upper slant (outside)
  api.ball.y = upMid[1] + wById(1).ny * 40;
  api.ball.vx = wById(1).nx * 5; api.ball.vy = wById(1).ny * 5; api.ball.spin = 0;
  pump(3);
  check("3-pad: the second wall fell -> game over (only wall 0 is left)", st().mode === "game_over");
  check("3-pad: the last standing wall (the human, wall 0) wins", st().winnerWall === 0 && label("overlay-title") === "YOU WIN!");
  check("3-pad: the final line shows the solid wall at 0 (Final lives 7–0–0)", document.getElementById("overlay-text").innerHTML.includes("7–0–0"));

  // -- A new game restores a solidified wall --
  api.start();
  check("3-pad: a new game un-solidifies the wall (its paddle is back)", wById(2).solid === false && wById(2).paddles.length === 1 && sl().find((p) => p.wall === 2).inactive === false);
  check("3-pad: the scoreboard is back to You / CPU / CPU 2", label("score-label-0") === "You" && label("score-label-1") === "CPU" && label("score-label-2") === "CPU 2");

  // -- 2-paddle: lives are set to the full starting value on (re)start --
  api.setMode("medium"); // back to the rectangle for the next parts
  api.start();
  api.setMode("human"); // 2-paddle, both walls human
  check("2-pad: both walls have their full starting lives again", st().lives[0] === 7 && st().lives[1] === 7);

  // -- The Lives selector (setLives) --
  api.reset(); // -> ready screen
  api.setLives(5);
  check("setLives: the ready screen shows the new starting lives (5)", st().lives[0] === 5 && st().lives[1] === 5);
  api.start(); // lives stay at 5 (the chosen value)
  st().lives = [4, 4]; // mid-match lives differ from the setting
  api.setLives(3); // changing the selector mid-match must NOT change the match
  check("setLives: a mid-match change does not alter the live match", st().lives[0] === 4 && st().lives[1] === 4);
  api.setLives(0); // out-of-range input
  check("setLives: out-of-range values are clamped and still don't touch a live match", st().lives[0] === 4 && st().lives[1] === 4);
  st().mode = "ready";
  api.setLives(100);
  check("setLives: clamps to 10 when the ready screen is shown", st().lives[0] === 10 && st().lives[1] === 10);
  api.setLives(7); // back to the default for the legacy-save check below

  // -- Legacy (pre-task-103) saves carry scores, not lives --
  const SAVE = "hg75_apong_save";
  api.clearSave();
  localStorage.setItem(SAVE, JSON.stringify({
    mode: "playing",
    scores: [3, 2, 0, 0], // the old shape (per WALL, 4 entries in the rectangle; no lives array)
    serveWall: 1,
    serveTimer: 0,
    rally: 1,
    ball: { x: 300, y: 400, vx: 4, vy: 0, speed: 6, spin: 0 },
    paddles: [250, 400]
  }));
  check("a legacy save (scores, no lives) still restores", api.restore() === true);
  check("a legacy save restarts the match at full lives (the current START_LIVES)", st().lives[0] === 7 && st().lives[1] === 7);
  check("a legacy save restores paused, like any save", st().mode === "paused");

  // -- The serve always goes toward the OPPOSITE wall of the one that missed --
  api.setMode("cpu-3-medium");
  api.start();
  st().lives = [7, 7, 7];
  const tw3 = api.walls();
  const m3 = [(tw3[2].ax + tw3[2].bx) / 2, (tw3[2].ay + tw3[2].by) / 2];
  st().mode = "playing";
  api.ball.x = m3[0] + tw3[2].nx * 40;
  api.ball.y = m3[1] + tw3[2].ny * 40;
  api.ball.vx = tw3[2].nx * 5; api.ball.vy = tw3[2].ny * 5; api.ball.spin = 0; // miss through the lower slant (wall 2)
  pump(3);
  check("3-pad: after a non-decisive miss the game is serving again (match continues)", st().mode === "serve");
  // The serve goes toward the opposite wall of the escaped one. In an
  // equilateral triangle every other wall's normal is equally anti-parallel
  // (dot −0.5), so the tie resolves to the first wall in the registry — wall 0,
  // the base (the same tie-break the old scoring used). The serve direction
  // must point along the base's outward normal, away from the missed slant.
  const sdot = st().serveDir.x * tw3[0].nx + st().serveDir.y * tw3[0].ny;
  check("3-pad: the serve goes toward the OPPOSITE wall of the miss (the base, by the anti-parallel tie-break)", sdot > 0.99);
}

// --- 18: task 104 — the "Wall" difficulty (the CPU side is just a solid wall)
// The player plays solo against themselves: the CPU paddle(s) are replaced by
// solid walls (the ball bounces off the full face). The wall is a boundary, not
// a player: no scoreboard block, no lives, never restored on a new match.
{
  const wById = (id) => api.walls().find((w) => w.wall === id);

  // -- 2-paddle Wall mode: human on wall 0, a SOLID wall on wall 1 --
  api.setMode("wall");
  api.start();
  check("wall mode: wall 1 is solid from the start (no paddle)", wById(1).solid === true && wById(1).paddles.length === 0);
  check("wall mode: the wall's slot is a boundary (no input, no updates)", sl().length === 2 && sl()[1].kind === "wall" && sl()[1].inactive === true);
  check("wall mode: the wall's scheme is the 'wall' kind", api.schemes.wall.kind === "wall" && sl()[1].schemes.length === 1);
  check("wall mode: the player wall keeps its scoreboard block (labelled 'You')", label("score-label-0") === "You");
  check("wall mode: the wall starts with 0 lives (a boundary, not a player)", st().lives[0] === 7 && st().lives[1] === 0);

  // -- A new match does NOT un-solidify the design wall --
  api.start();
  check("wall mode: a new game keeps the design wall solid (never restored)", wById(1).solid === true && wById(1).paddles.length === 0);
  check("wall mode: the design wall's lives stay 0 after a new game", st().lives[1] === 0 && st().lives[0] === 7);

  // -- The ball bounces off the solid wall's full face --
  st().mode = "playing";
  const mid1 = [(wById(1).ax + wById(1).bx) / 2, (wById(1).ay + wById(1).by) / 2];
  api.ball.x = mid1[0] - wById(1).nx * 10;
  api.ball.y = mid1[1] - wById(1).ny * 10;
  api.ball.vx = wById(1).nx * 6; api.ball.vy = wById(1).ny * 6; api.ball.spin = 0; // into the solid wall
  pump(3);
  check("wall mode: the ball bounces off the solid wall (velocity reverses)", st().mode === "playing" && (api.ball.vx * wById(1).nx + api.ball.vy * wById(1).ny) < 0);

  // -- The player can LOSE in Wall mode: the wall wins (winnerWall -1) --
  st().lives[0] = 1; // one miss from going out
  const mid0 = [(wById(0).ax + wById(0).bx) / 2, (wById(0).ay + wById(0).by) / 2];
  api.ball.x = mid0[0] + wById(0).nx * 40; // well past the player's paddle (outside)
  api.ball.y = mid0[1] + wById(0).ny * 40;
  api.ball.vx = wById(0).nx * 5; api.ball.vy = wById(0).ny * 5; api.ball.spin = 0;
  pump(3);
  check("wall mode: the player's last life is gone -> game over", st().mode === "game_over");
  check("wall mode: no wall wins — the WALL wins (winnerWall -1)", st().winnerWall === -1 && label("overlay-title") === "WALL WINS!");
  check("wall mode: the final line shows only the player's lives (Final lives 0)", document.getElementById("overlay-text").innerHTML.includes("Final lives 0"));

  // -- 3/4-paddle: every non-player wall is solid --
  api.setMode("cpu-3-wall");
  api.start();
  check("3-pad wall: both non-player walls are solid, the human wall is not", wById(1).solid === true && wById(2).solid === true && wById(0).solid === false);
  check("3-pad wall: only the human wall has a paddle", wById(0).paddles.length === 1 && wById(1).paddles.length === 0 && wById(2).paddles.length === 0);
  check("3-pad wall: the design walls start with 0 lives", st().lives[1] === 0 && st().lives[2] === 0 && st().lives[0] === 7);
  // The design walls contribute no scoreboard block: the final line lists only
  // the player's wall (one number, no en-dash separators).
  st().lives[0] = 1; // the player is one miss from going out
  st().mode = "playing";
  const m0w = [(wById(0).ax + wById(0).bx) / 2, (wById(0).ay + wById(0).by) / 2];
  api.ball.x = m0w[0] + wById(0).nx * 40;
  api.ball.y = m0w[1] + wById(0).ny * 40;
  api.ball.vx = wById(0).nx * 5; api.ball.vy = wById(0).ny * 5; api.ball.spin = 0; // miss through the player's wall
  pump(3);
  check("3-pad wall: the final line lists only the player's lives (design walls add no block)", st().mode === "game_over" && document.getElementById("overlay-text").innerHTML === "Final lives 0");

  api.setMode("cpu-4-wall");
  api.start();
  check("4-pad wall: the three non-player walls are solid, the human wall is not", wById(1).solid === true && wById(2).solid === true && wById(3).solid === true && wById(0).solid === false);
  check("4-pad wall: the design walls all start with 0 lives", st().lives[1] === 0 && st().lives[2] === 0 && st().lives[3] === 0 && st().lives[0] === 7);

  // -- Leaving Wall mode sheds the design wall (a mode switch rebuilds the field) --
  api.setMode("cpu-3-medium"); // triangle with real CPU paddles on walls 1, 2
  check("leaving wall mode: the field is rebuilt with real CPU paddles (no design walls)", wById(1).solid === false && wById(2).solid === false && wById(1).paddles.length === 1 && wById(2).paddles.length === 1);

  // -- And back again: the design wall is re-created on the wall mode --
  api.setMode("wall");
  check("back to wall mode: the design wall is solid again", wById(1).solid === true && wById(1).paddles.length === 0);
}

console.log("== " + pass + " passed, " + fail + " failed ==");
process.exit(fail === 0 ? 0 : 1);
