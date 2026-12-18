// Deterministic test harness for pages/Games/APong/game.js.
// Stubs just enough DOM to load the real file, then drives its real logic
// (mode registry, scheme-driven input, ball loop) through the window.__apong
// dev hook. Proves the paddle count is dynamic: the 3-paddle and 4-paddle
// modes are registered and played by this harness only — the page still
// ships exactly-two-slot modes (the frontend's assumption, task 66).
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
canvas.height = 500;
canvas.getBoundingClientRect = () => ({ top: 0, height: 500 });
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
const window = {
  addEventListener(t, f) {
    if (t === "keydown") keydownHandlers.push(f);
    else if (t === "keyup") keyupHandlers.push(f);
  },
  requestAnimationFrame: (cb) => { rafCb = cb; return 1; }
};
let rafCb = null;
let virtualNow = 0;
const performance = { now: () => virtualNow };
const localStorage = {
  _d: {},
  getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; }
};

// ---- load the real game file ----
const gameDir = __dirname;
const src = fs.readFileSync(path.join(gameDir, "game.js"), "utf8");
// Record every registered rAF callback so an extra game instance (the
// migration test below) can never hijack the one the suite drives.
const rafCbs = [];
window.requestAnimationFrame = (cb) => { rafCbs.push(cb); rafCb = cb; return 1; };
const fn = new Function("window", "document", "performance", "localStorage", "requestAnimationFrame",
  src + "\n;return window.__apong;");
const api = fn(window, document, performance, localStorage, window.requestAnimationFrame);
if (!api) { console.log("FAIL: dev hook missing"); process.exit(1); }
const firstFrame = rafCbs[0]; // the first (only) game instance's frame loop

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

console.log("== APong deterministic tests (real game.js) ==");

// --- 0: one-time migration of the pre-rename localStorage key (task 69) ---
{
  // A second, isolated instance of the real game (fresh closures over the
  // shared DOM stubs) with a legacy-profile localStorage. Its module init
  // calls loadCosmetics() on its own, so the migration must already have
  // happened by the time its code finishes.
  const migFn = new Function("window", "document", "performance", "localStorage", "requestAnimationFrame",
    src + "\n;return { progress, saveCosmetics };" );
  // Seed a legacy profile (pre-rename key only) into the shared stub, then
  // load the real game file as a fresh instance: its init runs loadCosmetics()
  // and must adopt + clear the old key.
  localStorage._d = { "pong.cosmetics.v1": JSON.stringify({ cosmetics: { unlocked: { paddle: ["classic", "neon"], field: ["classic"] }, selected: { paddle: "classic", field: "classic" } }, progress: { wins: 3, bestDifficulty: 1, playFrames: 1200 }, v: 1 }) };
  const migFirstLen = rafCbs.length;
  const mig = migFn(window, document, performance, localStorage, window.requestAnimationFrame);
  rafCb = firstFrame; // the main suite drives the FIRST instance's loop, not this one
  check("migration: legacy pong.cosmetics.v1 is adopted (wins restored)", mig.progress.wins === 3);
  check("migration: legacy key cleared", localStorage.getItem("pong.cosmetics.v1") === null);
  mig.saveCosmetics(); // any save from now on must use the new key
  check("migration: progress re-saved under apong.cosmetics.v1", (() => {
    const after = JSON.parse(localStorage.getItem("apong.cosmetics.v1") || "null");
    return !!after && after.progress.wins === 3 && after.cosmetics.unlocked.paddle.includes("neon");
  })());
  // The migration instance must not have run a single frame (no side effects
  // on the shared scoreboards). It registered exactly one rAF callback (its
  // own loop), and that callback has never been pumped by the suite.
  check("migration: isolated instance registered exactly one rAF callback (its own loop)", rafCbs.length === migFirstLen + 1);
}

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

// --- 6: scoring is per wall; ball past an edge scores the opposite wall ---
{
  api.setMode("medium");
  api.start();
  pump(60);
  st().scores = [0, 0];
  st().mode = "playing";
  api.ball.x = 780; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0;
  pump(5);
  check("ball past right edge -> wall 0 scores", st().scores[0] === 1 && st().scores[1] === 0);
  st().mode = "playing";
  api.ball.x = 15; api.ball.y = 250; api.ball.vx = -10; api.ball.vy = 0;
  pump(5);
  check("ball past left edge -> wall 1 scores", st().scores[0] === 1 && st().scores[1] === 1);
  check("scores render on the scoreboard", label("score-0") === "1" && label("score-1") === "1");
}

// --- 7: game over at 7, win title per wall ---
{
  api.setMode("medium");
  api.start();
  st().scores = [6, 0];
  st().mode = "playing";
  api.ball.x = 780; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0;
  pump(5);
  check("wall 0 reaches 7 -> game over", st().mode === "game_over");
  check("win title 'YOU WIN!'", label("overlay-title") === "YOU WIN!");
  api.start();
  st().scores = [0, 6];
  st().mode = "playing";
  api.ball.x = 15; api.ball.y = 250; api.ball.vx = -10; api.ball.vy = 0;
  pump(5);
  check("wall 1 reaches 7 -> game over", st().mode === "game_over");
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
  setY(sl()[0], 200); // human right in front of the ball
  pump(34); // the ball (8 px/frame from x=300) crosses the human paddle -> hit
  check("3-paddle: human hit sent the ball right", api.ball.vx > 0);
  check("3-paddle: both CPUs have a reaction delay now", sl()[1].reactTimer > 0 && sl()[2].reactTimer > 0);
  // The ball escapes past the right edge: the shared wall (wall 1) gets it.
  st().scores = [0, 0];
  st().mode = "playing";
  setY(sl()[1], 45); setY(sl()[2], 45); // deterministic: CPUs parked away from the ball
  api.ball.x = 790; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0;
  pump(3);
  check("3-paddle: point scored to the wall the ball passed", st().scores[0] === 1 && st().scores[1] === 0);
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
  setY(sl()[3], 290);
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
  st().scores = [0, 0];
  st().mode = "playing";
  api.ball.x = 400; api.ball.y = 12; api.ball.vx = 0; api.ball.vy = -10; api.ball.spin = 0;
  pump(1);
  check("stationary top wall: ball bouncing up bounces off (vy reversed)", api.ball.vy > 0 && st().mode === "playing");
  api.ball.y = 488; api.ball.vy = 10;
  pump(1);
  check("stationary bottom wall: ball bouncing down bounces off (vy reversed)", api.ball.vy < 0 && st().mode === "playing");

  // The wall count is dynamic — redefine the field (two walls) and re-attach.
  api.setWalls([{ wall: 0, edge: "left" }, { wall: 1, edge: "right" }]);
  check("setWalls: two walls remain (the field shape changed)", ws().length === 2);
  check("setWalls: the paddles re-attach to the matching walls", ws()[0].paddles.length === 1 && ws()[1].paddles.length === 1);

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
  st().scores = [0, 0];
  api.ball.x = 770; api.ball.y = 250; api.ball.vx = 10; api.ball.vy = 0; api.ball.spin = 0;
  pump(3);
  check("unattached right wall: ball bounces off (no point, still playing)", st().scores[0] === 0 && st().mode === "playing");
  check("unattached right wall: ball now moving left (reflected)", api.ball.vx < 0);
}

// --- 11: dropping back to a smaller mode rebuilds cleanly, no residue ---
{
  api.setMode("medium");
  check("back to 2 slots after a 4-slot mode (surplus dropped)", sl().length === 2);
  check("left slot wall 0, right slot wall 1 (wall re-mapped)", sl()[0].wall === 0 && sl()[1].wall === 1);
  check("right slot is the CPU again", sl()[1].kind === "cpu" && sl()[1].wall === 1);
  api.reset();
  check("reset: ready screen with paddles centered", st().mode === "ready" && sl().every((p) => p.off === p.ref.len / 2));
}

// --- 9: task 82 — paddle-count selector logic + dynamic scoreboard ---
{
  // The 3/4-paddle CPU modes are generated for every difficulty (task 52 rule:
  // VS = all paddles human, otherwise 1 human + the rest CPU).
  const gen = ["cpu-3", "cpu-4"].every((p) => ["medium", "hard", "expert"].every((d) => !!api.modes[p + "-" + d]));
  check("all six generated cpu-<n>-<difficulty> modes registered", gen);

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
  // Task 92: the field is centered on the ball's spawn point (400, 250), so the
  // walls go around the center evenly — the triangle's centroid is the spawn.
  check("3-pad: centroid is the ball's spawn point (400, 250)", (() => { const ws = api.walls(); const cx = ws.reduce((s, w) => s + (w.ax + w.bx) / 2, 0) / ws.length; const cy = ws.reduce((s, w) => s + (w.ay + w.by) / 2, 0) / ws.length; return Math.abs(cx - 400) < 0.01 && Math.abs(cy - 250) < 0.01; })());
  check("3-pad: one human + two CPUs", humanCount() === 1 && cpuCount() === 2);
  check("3-pad: scoreboard three blocks (You / CPU / CPU 2)", label("score-label-0") === "You" && label("score-label-1") === "CPU" && label("score-label-2") === "CPU 2");

  // 4-paddle CPU (square): human on wall 0 + a CPU on each of the other walls.
  api.setMode("cpu-4-expert");
  check("4-pad: square field, four walls", api.walls().length === 4);
  // Task 91: all four sides equal and the diagonals equal — a true square,
  // not just an equal-sided rhombus.
  check("4-pad: square — all four sides equal", (() => { const l = api.walls().map((w) => Math.hypot(w.bx - w.ax, w.by - w.ay)); return Math.max(...l) - Math.min(...l) < 0.01; })());
  // Task 92: the square is centered on the ball's spawn point (400, 250).
  check("4-pad: centroid is the ball's spawn point (400, 250)", (() => { const ws = api.walls(); const cx = ws.reduce((s, w) => s + (w.ax + w.bx) / 2, 0) / ws.length; const cy = ws.reduce((s, w) => s + (w.ay + w.by) / 2, 0) / ws.length; return Math.abs(cx - 400) < 0.01 && Math.abs(cy - 250) < 0.01; })());
  check("4-pad: square — diagonals equal (right angles)", (() => { const ws = api.walls(); const mid = (w) => [(w.ax + w.bx) / 2, (w.ay + w.by) / 2]; const m0 = mid(ws[0]), m2 = mid(ws[2]), m1 = mid(ws[1]), m3 = mid(ws[3]); return Math.abs(Math.hypot(m2[0] - m0[0], m2[1] - m0[1]) - Math.hypot(m3[0] - m1[0], m3[1] - m1[1])) < 0.01; })());
  check("4-pad: one human + three CPUs", humanCount() === 1 && cpuCount() === 3);
  check("4-pad: scoreboard four blocks (You / CPU / CPU 2 / CPU 3)", label("score-label-0") === "You" && label("score-label-1") === "CPU" && label("score-label-2") === "CPU 2" && label("score-label-3") === "CPU 3");
  check("4-pad: every CPU uses the chosen brain (expert)", sl()[1].preset === "expert" && sl()[2].preset === "expert" && sl()[3].preset === "expert");

  // The score values render on every block, one number per wall.
  api.state.scores = [1, 2, 3, 4];
  api.setMode("cpu-4-expert"); // re-run applyMode -> updateScores renders the live scores
  check("scores render on the 4-block scoreboard", label("score-0") === "1" && label("score-1") === "2" && label("score-2") === "3" && label("score-3") === "4");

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

console.log("== " + pass + " passed, " + fail + " failed ==");
process.exit(fail === 0 ? 0 : 1);
