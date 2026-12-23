// Deterministic test harness for pages/Games/ASnake/game.js.
// Stubs just enough DOM to load the real file, then drives its real logic
// (state, loop, keydown handler) through the window.__asnake dev hook.
// Run: node asnake-test.js
"use strict";
const fs = require("fs");
const path = require("path");

// ---- minimal DOM stubs the game touches ----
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
    textContent: "",
    innerHTML: "",
    value: "5",
    onclick: null
  };
}
const els = {};
function elById(id) { if (!els[id]) els[id] = makeEl(); return els[id]; }

const ctxStub = new Proxy({}, { get: (t, p) => t[p] || function () {} });

const keydownHandlers = [];
const document = {
  addEventListener(t, f) {
    if (t === "DOMContentLoaded") document._domReady = f;
    else if (t === "keydown") keydownHandlers.push(f);
  },
  getElementById: elById,
  querySelector: () => makeEl(),
  hidden: false
};
const canvas = elById("game");
canvas.getContext = () => ctxStub;

let rafCb = null;
const window = {
  addEventListener() {},
  requestAnimationFrame: (cb) => { rafCb = cb; return 1; }
};
let virtualNow = 0;
const performance = { now: () => virtualNow };
const localStorage = {
  _d: {},
  getItem(k) { return this._d[k] || null; },
  setItem(k, v) { this._d[k] = v; },
  removeItem(k) { delete this._d[k]; }
};

// ---- load the real game file ----
const gameDir = __dirname;
const src = fs.readFileSync(path.join(gameDir, "game.js"), "utf8");
const fn = new Function("window", "document", "performance", "localStorage", "requestAnimationFrame",
  src + "\n;return window.__asnake;");
const api = fn(window, document, performance, localStorage, window.requestAnimationFrame);
if (!api) { console.log("FAIL: dev hook missing"); process.exit(1); }

// run the real DOMContentLoaded init
document._domReady();

// The field's default is now 40 (task 97 follow-up), but the field-geometry
// tests below were written for the 80x80 field, so run them on that size
// (each test that changes the field restores to 80 at the end).
{
  const _f = els["set-field"];
  _f.value = "80";
  _f.listeners["change"].forEach(f => f.call(_f));
}

// ---- drive the real rAF loop ----
function pump(ms, step) {
  // 34ms frames -> each frame carries exactly one 33.33ms tick (deterministic)
  step = step || 34;
  let t = 0;
  while (t < ms) {
    virtualNow += step;
    t += step;
    const cb = rafCb;
    rafCb = null;
    cb(virtualNow);
  }
}

// drive the real keydown handler (as the browser would)
function key(code) {
  const ev = { code: code, preventDefault() {} };
  keydownHandlers.forEach(f => f(ev));
}

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name); }
}

console.log("== ASnake deterministic tests (real game.js) ==");

// --- 1: fresh start ---
api.start();
let st = api.state();
check("phase 'playing' after start", st.phase === "playing");
check("single local player '0'", Object.keys(st.players).length === 1 && !!st.players["0"]);
check("head at center (41,41)", st.players["0"].crd[0] === 41 && st.players["0"].crd[1] === 41);
check("start peas present (fixed at 3)", st.peas.length === 3);
check("fresh snake has no tail", st.players["0"].tail.length === 0);

// --- 2: eat -> grow exactly 1, pea consumed, +1 lit ---
st.peas = st.peas.filter(p => p[1] !== 41);   // clear any start peas on the snake's row
st.peas.push([42, 41]);                       // pea directly in front
st.players["0"].dir = "right";
st.players["0"].curDir = "right";
pump(230);                                     // speed 5 -> 1 cell per 6 ticks -> 1 move in ~200ms
st = api.state();
check("pea consumed", !st.peas.some(p => p[0] === 42 && p[1] === 41));
check("head at (42,41)", st.players["0"].crd[0] === 42 && st.players["0"].crd[1] === 41);
check("grew by exactly 1", st.players["0"].tail.length === 1);
check("old head kept as first tail cell", st.players["0"].tail[0][0] === 41 && st.players["0"].tail[0][1] === 41);
check("+1 indicator lit after eating", st.plusOneTicks > 0);

// --- 3: +1 decays after ~1 s ---
pump(1500);
st = api.state();
check("+1 cleared after ~1s", st.plusOneTicks === 0);

// --- 4: 180-degree reversal blocked via the real keydown handler ---
api.start();
st = api.state();
st.players["0"].tail.push([40, 41]);          // a tail so the guard engages
key("KeyA");                                   // left = reverse of curDir 'right'
st = api.state();
check("180-deg reversal blocked (dir stays right)", st.players["0"].dir === "right");
key("KeyW");                                   // up is a legal turn
st = api.state();
check("90-deg turn allowed (dir up)", st.players["0"].dir === "up");

// --- 5: self-collision -> game over, head snaps back ---
api.start();
st = api.state();
st.players["0"].crd = [41, 41];
st.players["0"].dir = "right";
st.players["0"].curDir = "right";
st.players["0"].tail = [[42, 41], [43, 41], [44, 41]];  // own body in front
pump(300);                                     // one movement step
st = api.state();
check("self-collision sets isGameOver", st.players["0"].isGameOver === true);
check("phase 'over'", st.phase === "over");
check("head snapped back to (41,41) on death", st.players["0"].crd[0] === 41 && st.players["0"].crd[1] === 41);

// --- 6: wrap through the right wall ---
api.start();
st = api.state();
st.players["0"].crd = [80, 41];               // rightmost playable column
st.players["0"].dir = "right";
st.players["0"].curDir = "right";
pump(300);
st = api.state();
check("wraps right wall -> col 1", st.players["0"].crd[0] === 1);

// --- 7: wrap through the top wall ---
// note: test 6 left dir 'right'; set both crd AND dir fresh here
api.start();
st = api.state();
st.players["0"].crd = [40, 1];
st.players["0"].dir = "up";
st.players["0"].curDir = "up";
pump(300);
st = api.state();
check("wraps top wall -> row 80 (innermost top row)", st.players["0"].crd[1] === 80);

// --- 8: pea spawn limit respected ---
api.start();
st = api.state();
st.peas.length = 0;
// force the spawn branch: with spawnDelay 5 -> every 150 ticks
// instead of waiting, simulate by pumping a long time and checking the cap
let over = 0;
for (let i = 0; i < 20; i++) {
  pump(10000); // ~5 pea cycles each
  st = api.state();
  if (st.peas.length > 4) over++;
}
check("pea count never exceeds the limit (4)", over === 0 && st.peas.length <= 4);

// --- 9: after game over the world freezes (Go parity: the loop idles) ---
api.start();
st = api.state();
st.players["0"].crd = [40, 20];
st.players["0"].dir = "right";
st.players["0"].curDir = "right";
st.players["0"].tail = [[41, 20], [42, 20], [43, 20]];
pump(300);                                   // collides -> over
st = api.state();
check("game over reached", st.phase === "over");
const peasAtOver = st.peas.length;
st.plusOneTicks = 30;                        // force the indicator on
pump(500);                                    // a few over-phase ticks
st = api.state();
check("+1 still decays during game over", st.plusOneTicks < 30);
check("head frozen after game over", st.players["0"].crd[0] === 40 && st.players["0"].crd[1] === 20);
check("no new peas spawn after game over", st.peas.length === peasAtOver);
pump(1500);
st = api.state();
check("+1 fully cleared by the time the loop would stop", st.plusOneTicks === 0);

// --- 10: adjustable field size (task 63) - square, no snapping to intervals (task 97) ---
const fieldEl = els["set-field"];
fieldEl.value = "43";   // not a multiple of 4 -> proves the old /4 snap is gone
fieldEl.listeners["change"].forEach(f => f.call(fieldEl));
check("field is applied exactly (no snap to an interval)", parseInt(fieldEl.value, 10) === 43);
check("settings.field updated", api.settings().field === 43);
check("canvas resized to 45x45 (540x540)", els["game"].width === 540 && els["game"].height === 540);
api.start();
st = api.state();
check("head starts at the new center (22,22)", st.players["0"].crd[0] === 22 && st.players["0"].crd[1] === 22);
check("peas spawn inside the field", st.peas.every(p => p[0] > 0 && p[0] < 44 && p[1] > 0 && p[1] < 44));

// restore the standard test field for any later run in the same session
fieldEl.value = "80";
fieldEl.listeners["change"].forEach(f => f.call(fieldEl));

// --- 11: pause saves state; a new game clears it; restore rehydrates a pause (task 64) ---
api.start();                                   // a fresh running game
st = api.state();
st.players["0"].crd = [10, 10];
st.players["0"].dir = "down";
st.players["0"].curDir = "down";
st.players["0"].tail = [[10, 9], [10, 8]];
st.peas = [[20, 20]];
st.tick = 123;
api.pause();                                   // playing -> paused (writes the save)
st = api.state();
check("pause sets phase 'paused'", st.phase === "paused");
check("pause writes the save slot", !!localStorage.getItem("hg75_asnake_save"));
api.start();                                   // a new game must clear that save
check("a new game clears the save", localStorage.getItem("hg75_asnake_save") === null);
check("a new game is running (not a restore)", api.state().phase === "playing");

// restore path: set up a known state, save it, then rehydrate (mirrors a page reload)
api.start();
st = api.state();
st.players["0"].crd = [15, 15];
st.players["0"].dir = "down";
st.players["0"].curDir = "down";
st.players["0"].tail = [[15, 14]];
st.peas = [[30, 10]];
st.tick = 77;
api.save();                                     // persist exactly this state
check("restore returns true when a save exists", api.restore() === true);
st = api.state();
check("restored phase is paused", st.phase === "paused");
check("restored head matches", st.players["0"].crd[0] === 15 && st.players["0"].crd[1] === 15);
check("restored tail matches", st.players["0"].tail.length === 1 && st.players["0"].tail[0][0] === 15 && st.players["0"].tail[0][1] === 14);
check("restored peas match", st.peas.length === 1 && st.peas[0][0] === 30 && st.peas[0][1] === 10);
check("restored tick matches", st.tick === 77);
check("a save is consumed by the restore", localStorage.getItem("hg75_asnake_save") === null);
check("restore is a no-op with no save", api.restore() === false);

// --- 11b: the TPS readout is measured, not the constant (task 65) ---
api.start();                                     // base TPS is 30; 34 ms harness frames
pump(1000);                                     // ~30 ticks, ~29 frames
const tpsShown = parseInt(els["stat-tps"].textContent, 10);
const fpsShown = parseInt(els["stat-fps"].textContent, 10);
check("measured TPS readout ~30 (27-33)", tpsShown >= 27 && tpsShown <= 33);
check("measured FPS readout ~29 (28-34, display = rAF here)", fpsShown >= 28 && fpsShown <= 34);
api.pause();
pump(1000);                                     // paused: no ticks, but frames keep rendering
const tpsPaused = parseInt(els["stat-tps"].textContent, 10);
check("measured TPS reads 0 while paused", tpsPaused === 0);
api.pause();                                    // resume

// --- 12: the timer pauses with the game (task 68) ---
api.start();
pump(1000);                                     // ~1 s of active play
let t1 = api.state().playMs;
check("timer runs while playing", t1 >= 900 && t1 <= 1100);
api.pause();
pump(1000);                                     // ~1 s paused
let t2 = api.state().playMs;
check("timer frozen while paused", t2 === t1);
api.pause();                                    // resume
pump(1000);                                     // ~1 s more active play
let t3 = api.state().playMs;
check("timer runs again after resume", t3 >= t2 + 900 && t3 <= t2 + 1100);

// --- 13: linear movement cadence + effective TPS (task 71, base TPS 30) ---
// pump(ms, 20) with 20 ms frames: 1030 ms = 51 frames -> exactly 30 ticks at
// 30 tps (1020 ms / 33.33 ms; the remainder never reaches the 31st tick)
function setSpeed(v) {
  const sEl = els["set-speed"];
  sEl.value = String(v);
  sEl.listeners["change"].forEach(f => f.call(sEl));
}

setSpeed(5);
api.start();
pump(1030, 20);
st = api.state();
check("speed 5 -> exactly 5 moves in 1 s (x 46)", st.players["0"].crd[0] === 46);

setSpeed(20);   // was 15/s before task 71 (round(30/20) -> 1 move per 2 ticks)
api.start();
pump(1030, 20);
st = api.state();
check("speed 20 -> exactly 20 moves in 1 s (x 61)", st.players["0"].crd[0] === 61);

setSpeed(7);    // not a divisor of TPS: the fractional cadence stays exact
api.start();
pump(1030, 20);
st = api.state();
check("speed 7 -> exactly 7 moves in 1 s (x 48)", st.players["0"].crd[0] === 48);

setSpeed(35);   // above the base TPS: the effective TPS follows the slider
api.start();
st = api.state();
st.players["0"].crd = [5, 41];  // start near the left wall: 50 moves fit without wrapping
pump(400, 20);   // let the rolling stat windows settle at the new rate
pump(1040, 20);  // 1440 ms at 35 tps -> exactly 50 ticks -> 50 moves
st = api.state();
check("speed 35 -> exactly 50 moves in 1.44 s (x 55)", st.players["0"].crd[0] === 55);
const tpsNow = parseInt(els["stat-tps"].textContent, 10);
check("measured TPS follows the slider (~35, 32-36)", tpsNow >= 32 && tpsNow <= 36);

// moveAccum round-trips through the save slot
api.pause();
const saved = JSON.parse(localStorage.getItem("hg75_asnake_save"));
check("moveAccum is serialized in the save slot", typeof saved.players["0"].moveAccum === "number");
api.restore();
check("restored player has a numeric moveAccum", typeof api.state().players["0"].moveAccum === "number");

// --- 14: the stats bar and the game-over screen show LENGTH (tail + 1),
// not the pea count (task 88) ---
api.start();
st = api.state();
st.peas = [];                                 // no peas, so no accidental growth
st.players["0"].tail = [[40, 41], [39, 41]];  // a length-3 snake (head + 2)
pump(400);                                    // at least one stat window recalculation
st = api.state();
check("stats bar shows the length (tail + 1 = 3)", parseInt(els["stat-length"].textContent, 10) === 3);
// a length-1 snake reads 1 (the head)
api.start();
st = api.state();
st.peas = [];
st.players["0"].tail = [];
pump(400);
check("a fresh snake has length 1 (the head)", parseInt(els["stat-length"].textContent, 10) === 1);
// the game-over screen carries the same +1
api.start();
st = api.state();
st.peas = [];
st.players["0"].crd = [41, 41];
st.players["0"].dir = "right";
st.players["0"].curDir = "right";
st.players["0"].tail = [[42, 41], [43, 41], [44, 41]];  // tail 3 -> length 4
pump(300);                                     // collides -> over
st = api.state();
check("game over reached (length test)", st.phase === "over");
check("game-over screen shows the length (tail + 1 = 4)", els["overlay-text"].innerHTML.indexOf("Length 4") === 0);

// --- 15: the Size stat shows the actual playable area, not the requested
// field (the 1-cell border is excluded; task 89) ---
const sizeField = els["set-field"];
sizeField.value = "20";
sizeField.listeners["change"].forEach(f => f.call(sizeField));
api.start();
pump(400);                                    // at least one stat window recalculation
check("field 20 displays the size 20x20", els["stat-size"].textContent === "20x20");
sizeField.value = "80";
sizeField.listeners["change"].forEach(f => f.call(sizeField));
api.start();
pump(400);
check("field 80 displays the size 80x80", els["stat-size"].textContent === "80x80");

console.log("== " + pass + " passed, " + fail + " failed ==");
process.exit(fail === 0 ? 0 : 1);
