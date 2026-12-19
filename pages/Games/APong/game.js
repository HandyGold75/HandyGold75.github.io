"use strict";

// ---------- Setup ----------
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const overlay = document.getElementById("overlay");
const overlayTitle = document.getElementById("overlay-title");
const overlayText = document.getElementById("overlay-text");
const startBtn = document.getElementById("start-btn");
const scoreboardEl = document.getElementById("scoreboard");
const controlsHintEl = document.getElementById("controls-hint");
const difficultySelect = document.getElementById("difficulty");
const paddleSelect = document.getElementById("paddles");
const themeSelect = document.getElementById("theme");

const W = canvas.width;
const H = canvas.height;

const PADDLE_W = 12;
const PADDLE_H = 90;
const PADDLE_MARGIN = 18;
const BALL_R = 8;
const WIN_SCORE = 7;
const PADDLE_SPEED = 7.5; // human paddle travel, px per frame at 60fps

const STATE = {
  READY: "ready",
  SERVE: "serve",
  PLAYING: "playing",
  PAUSED: "paused",
  GAME_OVER: "game_over",
};

// ---------- Game state ----------
// Scores are per wall, sized to the current wall count: scores[w.wall] holds
// that wall's total. A point goes to the wall the ball passed on the opposite
// side (the geometrically opposite wall, see oppositeWall()); paddles sharing
// a wall score together. The scoreboard shows one block per wall that has a
// paddle (the two side walls in a rectangle, every wall in triangle/square).
const state = {
  mode: STATE.READY,
  scores: [0, 0], // per-wall scores, sized to walls.length by startGame()
  serveWall: 1, // wall id the ball is served toward (loser-serve rule)
  serveDir: { x: 1, y: 0 }, // unit vector the serve is launched along (toward the serving wall)
  serveTimer: 0,
  rally: 0,
  winnerWall: -1, // wall that took the match when GAME_OVER, else -1
  trail: [],
};

// ---------- Control schemes ----------
// A scheme is either a human input mapping (keys per direction, optionally
// the mouse) or a CPU brain (one of the DIFFICULTIES presets below). Modes
// (§Mode registry) attach schemes to walls; input, updating and drawing are
// all driven by the scheme, so adding a scheme is one table entry plus a
// reference from a mode — nothing else changes.
const SCHEMES = {
  wasd: { kind: "human", name: "W/S", up: ["w", "W"], down: ["s", "S"] },
  arrows: { kind: "human", name: "\u2191/\u2193", up: ["ArrowUp", "Numpad8"], down: ["ArrowDown", "Numpad2"] },
  mouse: { kind: "human", name: "mouse", mouse: true },
  // A 4th human scheme (U/O up/down + K) so an all-human 3/4-paddle match
  // never shares a key with the other three (WASD / arrows / mouse).
  ujk: { kind: "human", name: "U/O", up: ["u", "U"], down: ["o", "O"] },
  // A 4th human scheme (I/J up/down) so a 4-paddle all-human match can give
  // every paddle its own keys without any scheme sharing a key with another.
  ij: { kind: "human", name: "I/J", up: ["i", "I"], down: ["j", "J"] },
  // The CPU schemes are the "easy / medium / hard" brains. The task's naming
  // (easy/medium/hard) maps onto the preset keys, whose display names shifted
  // (see DIFFICULTIES): scheme "easy" runs the preset shown as "Easy".
  easy: { kind: "cpu", preset: "medium" },
  medium: { kind: "cpu", preset: "hard" },
  hard: { kind: "cpu", preset: "expert" },
};

// ---------- CPU presets ----------
// cpuSpeed: paddle travel speed (px per frame at 60fps)
// reactFrames: how long the CPU stays put after the other side hits, before it reacts
// aimError: random vertical aim offset, as a fraction of paddle height
// ballSpeed: base speed for serves against this brain
// ramp / speedCap: how much the CPU speeds up during long rallies
// returnToCenter: does the CPU drift back to center while the ball moves away
// strategyChance: the chance (per incoming ball, re-rolled on every hit) that
// the CPU plays a special return instead of a plain one — "edge" = let the
// ball land on the paddle's edge, "flick" = move just before the hit to punch
// spin into it (task 84). The hard/expert brain rolls both.
const DIFFICULTIES = {
  medium: { cpuSpeed: 3.4, reactFrames: 24, aimError: 0.25, ballSpeed: 5.5, ramp: 0.1, speedCap: 4.2, returnToCenter: false },
  hard: { cpuSpeed: 4.4, reactFrames: 12, aimError: 0.12, ballSpeed: 6.5, ramp: 0.15, speedCap: 5.2, returnToCenter: true },
  expert: { cpuSpeed: 7.5, reactFrames: 3, aimError: 0.03, ballSpeed: 7.5, ramp: 0.2, speedCap: 7.5, returnToCenter: true, strategyChance: 0.45 },
  // "human" is local two-player ("VS"): the right paddle is driven by a
  // second human, so the CPU fields are unused — only ballSpeed (serve
  // speed) matters.
  human: { cpuSpeed: 7.5, reactFrames: 0, aimError: 0, ballSpeed: 6.5, ramp: 0.15, speedCap: 6.5, returnToCenter: false },
};
const DIFFICULTY_NAMES = {
  medium: "Easy",
  hard: "Medium",
  expert: "Hard",
  human: "VS",
};
const DIFFICULTY_ORDER = ["medium", "hard", "expert"];

// ---------- Mode registry ----------
// A mode is a list of slots: { schemes: [scheme ids], wall: 0 | 1 }. The
// wall fixes the paddle's x; the attached schemes decide its control (a
// human slot may combine several input schemes, a CPU slot carries its
// brain). The slot count is NOT fixed: the 3/4-pad modes below (task 52)
// carry 3 or 4 slots, and the frontend is fully dynamic — the scoreboard
// builds one block per scoring wall and the paddles selector (2/3/4) picks
// the field shape (see §4 of SKILL.md).
const MODES = {
  medium: { label: "Easy", field: "rectangle", slots: [
    { schemes: ["wasd", "arrows", "mouse"], wall: 0 },
    { schemes: ["easy"], wall: 1 },
  ]},
  hard: { label: "Medium", field: "rectangle", slots: [
    { schemes: ["wasd", "arrows", "mouse"], wall: 0 },
    { schemes: ["medium"], wall: 1 },
  ]},
  expert: { label: "Hard", field: "rectangle", slots: [
    { schemes: ["wasd", "arrows", "mouse"], wall: 0 },
    { schemes: ["hard"], wall: 1 },
  ]},
  human: { label: "VS", field: "rectangle", ballSpeed: 6.5, slots: [
    { schemes: ["wasd", "mouse"], wall: 0 },
    { schemes: ["arrows"], wall: 1 },
  ]},
  // 3/4-paddle padel modes (task 52): the field takes one wall per paddle.
  // Every mode carries the field shape it needs (applyModeShape re-builds the
  // wall table when the mode changes); each slot sits on its own wall.
  //   3-pad: triangle field — left wall + the two slanted walls.
  //   4-pad: square field — the four walls.
  // CPU brains: "easy"/"medium"/"hard" (the Easy/Medium/Hard presets).
  // All-human 3/4-pad: one scheme per paddle, no key overlaps.
  tri3: { label: "3-pad", field: "triangle", slots: [
    { schemes: ["wasd", "arrows", "mouse"], wall: 0 },
    { schemes: ["medium"], wall: 1 },
    { schemes: ["medium"], wall: 2 },
  ]},
  tri3v: { label: "3-pad VS", field: "triangle", ballSpeed: 6.5, slots: [
    { schemes: ["wasd", "mouse"], wall: 0 },
    { schemes: ["arrows"], wall: 1 },
    { schemes: ["ujk"], wall: 2 },
  ]},
  sq4: { label: "4-pad", field: "square", slots: [
    { schemes: ["wasd", "mouse"], wall: 0 },
    { schemes: ["easy"], wall: 1 },
    { schemes: ["easy"], wall: 2 },
    { schemes: ["easy"], wall: 3 },
  ]},
  sq4v: { label: "4-pad VS", field: "square", ballSpeed: 6.5, slots: [
    { schemes: ["wasd", "mouse"], wall: 0 },
    { schemes: ["arrows"], wall: 1 },
    { schemes: ["ujk"], wall: 2 },
    { schemes: ["ij"], wall: 3 },
  ]},
};
const currentMode = { value: "medium" };
// The paddle-count selector (2 / 3 / 4) is a second axis on top of the Mode
// (difficulty) selector (task 82 / 52): it fixes the field shape and how
// many paddles there are; the Mode axis fixes who drives them (VS = all
// human, otherwise 1 human + the rest CPU).
let currentPaddleCount = 2;

// ---------- Slots (the live paddles) ----------
// One paddle object per slot of the current mode. Paddles are reused across
// mode switches (same wall) so a mid-rally mode change keeps positions.
let slots = [];

// A paddle sits on one side of a wall. Its canvas position (paddle's
// bounding-box top-left, x/y) is the authoritative, controllable value; the
// wall it is attached to is bound by attachPaddlesToWalls (p.ref) with a
// drawing angle (p.angle). `off` is the along-wall scalar of the paddle
// center; layoutPaddleCenter derives cx/cy so a paddle sits correctly on any
// wall, including the slanted triangle walls (task 52).
function makePaddle(wall) {
  return {
    wall,
    off: 0, // paddle center's along-wall scalar (from the wall a-point); layoutPaddleCenter derives cx/cy
    voff: 0, // along-wall velocity
    prevOff: 0, // paddle-momentum source
    targetOff: 0,
    input: { up: false, down: false },
    schemes: [], // resolved SCHEMES entries
    kind: "human", // "human" | "cpu"
    preset: null, // cpu: DIFFICULTIES key
    ref: null, // the wall object this paddle sits on (attachPaddlesToWalls)
    angle: 0, // paddle's along-wall angle (radians), for oriented drawing
    cx: 0, cy: 0, // paddle center (derived from the wall, layoutPaddleCenter)
    // per-CPU brain state
    cpuSpeed: 0,
    reactTimer: 0, // frames left until this CPU reacts to the last hit
    error: 0, // aim offset for the current rally (fraction of paddle height)
    // per-point plan for the next incoming ball (task 84): { type: "edge" | "flick", side: 1 | -1 }
    // or null for a plain return. Re-rolled on every opponent hit (paddleHit).
    strategy: null,
  };
}

// (Re)build the paddles from the current mode's slots. Existing paddles are
// kept (positions survive a mode switch); new ones are created, surplus are
// dropped. Re-resolves schemes/brain and clears stale key state.
function buildSlots() {
  const mode = MODES[currentMode.value];
  if (!mode) return;
  const prev = slots;
  slots = mode.slots.map((spec, i) => {
    const p = prev[i] || makePaddle(spec.wall);
    p.wall = spec.wall;
    // The paddle sits at its wall's midpoint (along-wall scalar). Positions are
    // reset on each (re)build so a field-shape change (task 81) is always clean.
    const w = walls.find((x) => x.wall === spec.wall);
    p.off = w ? w.len / 2 : 0;
    p.schemes = spec.schemes.map((id) => SCHEMES[id]).filter(Boolean);
    const cpuScheme = p.schemes.find((s) => s.kind === "cpu");
    p.kind = cpuScheme ? "cpu" : "human";
    p.preset = cpuScheme ? cpuScheme.preset : null;
    p.input = { up: false, down: false }; // keys from the old mode can't stick
    if (p.kind === "cpu") {
      p.cpuSpeed = DIFFICULTIES[p.preset].cpuSpeed;
      p.reactTimer = 0;
      p.error = 0;
      p.strategy = null;
    }
    return p;
  });
  attachPaddlesToWalls();
  for (const p of slots) layoutPaddleCenter(p);
  rebuildKeyMap();
}

// ---------- Field shapes (task 52 / 81) ----------
// The playfield takes one wall per paddle, except the 2-paddle modes which
// keep the standard rectangle (wall 0 = left, wall 1 = right, plus the
// stationary top/bottom). Triangle (3 walls) and square (4 walls) place the
// field inside the canvas with a small margin; every wall carries its own
// paddle in the 3/4-paddle modes.
// Side length for the equal-sided 3/4-paddle fields (tasks 91/92): the play
// area's short dimension (the canvas is 800×500, so H − 2·margin). The square
// is side×side; the triangle is equilateral with this side. Both are centered
// on the ball's spawn point (W/2, H/2) so the walls surround the center evenly.
const EQUAL_SIDE = H - 2 * PADDLE_MARGIN;
const FIELD_SHAPES = {
  rectangle: [
    { wall: 0, edge: "left" },
    { wall: 1, edge: "right" },
    { wall: 2, edge: "top" },
    { wall: 3, edge: "bottom" },
  ],
  // Triangle (task 92): a true equilateral triangle — all three sides equal
  // (side = EQUAL_SIDE, the same inset as the square) and centered on the
  // ball's spawn point (W/2, H/2) so the three walls surround the center
  // evenly. The base is the vertical wall (wall 0, the classic human side),
  // offset left of center by EQUAL_SIDE·√3/6; the two equal slants meet at
  // the right apex, offset right of center by EQUAL_SIDE·√3/3 (which puts the
  // centroid — where the ball spawns — at the field center).
  triangle: [
    { wall: 0, ax: W / 2 - EQUAL_SIDE * Math.sqrt(3) / 6, ay: PADDLE_MARGIN, bx: W / 2 - EQUAL_SIDE * Math.sqrt(3) / 6, by: H - PADDLE_MARGIN },
    { wall: 1, ax: W / 2 - EQUAL_SIDE * Math.sqrt(3) / 6, ay: PADDLE_MARGIN, bx: W / 2 + EQUAL_SIDE * Math.sqrt(3) / 3, by: H / 2 },
    { wall: 2, ax: W / 2 - EQUAL_SIDE * Math.sqrt(3) / 6, ay: H - PADDLE_MARGIN, bx: W / 2 + EQUAL_SIDE * Math.sqrt(3) / 3, by: H / 2 },
  ],
  // Square (task 91): a true square — all four sides equal (side =
  // EQUAL_SIDE), centered on the ball's spawn point. Wall ids 0..3 =
  // left/top/right/bottom so the classic left/right paddles stay on 0/1.
  square: [
    { wall: 0, ax: W / 2 - EQUAL_SIDE / 2, ay: PADDLE_MARGIN, bx: W / 2 - EQUAL_SIDE / 2, by: H - PADDLE_MARGIN },
    { wall: 1, ax: W / 2 - EQUAL_SIDE / 2, ay: PADDLE_MARGIN, bx: W / 2 + EQUAL_SIDE / 2, by: PADDLE_MARGIN },
    { wall: 2, ax: W / 2 + EQUAL_SIDE / 2, ay: PADDLE_MARGIN, bx: W / 2 + EQUAL_SIDE / 2, by: H - PADDLE_MARGIN },
    { wall: 3, ax: W / 2 - EQUAL_SIDE / 2, ay: H - PADDLE_MARGIN, bx: W / 2 + EQUAL_SIDE / 2, by: H - PADDLE_MARGIN },
  ],
};

// (Re)build the field from a shape definition. Called by applyMode when the
// mode's field differs from the current wall table (mode-driven field shape),
// and by the dev hook setWalls.
function applyModeShape(shapeId) {
  const defs = FIELD_SHAPES[shapeId] || FIELD_SHAPES.rectangle;
  walls = defs.map(makeWall);
  layoutWalls();
  attachPaddlesToWalls();
}

// ---------- Wall registry ----------
// The field boundary, expressed as a list of walls. The wall count is
// dynamic. Each wall is a geometric segment (ax,ay)-(bx,by) with an outward
// unit normal (nx,ny) pointing away from the field interior, so the ball
// bounces off any wall — straight or slanted — with the same physics
// (the generic reflection below). The default field is a rectangle (4 walls):
// the two side walls (wall 0 = left at x = PADDLE_MARGIN, wall 1 = right at
// x = W - PADDLE_MARGIN) each carry an attached paddle (active), while the
// two horizontal walls (wall 2 = top, wall 3 = bottom) span the full width
// and carry nothing (stationary — the ball bounces off their full face).
// The 3/4-paddle modes (task 52) replace this table with a triangle (3 walls)
// or square (4 walls), each wall carrying its own paddle.
// A wall with an attached paddle is active: the paddle moves by its scheme
// and a ball that gets past the paddle can score. A wall with nothing
// attached is stationary: the ball reflects off the wall's full face, as if
// it were a stationary paddle. The wall count and the paddles attached to
// each wall are independent — the mode decides the paddles (task 66), this
// table decides the field shape.
//
// Default segment geometry per edge name, so a wall can be described
// compactly as { wall, edge }. Slanted walls (task 52) pass explicit
// { wall, ax, ay, bx, by } instead.
const RECT_EDGES = {
  left:   { ax: PADDLE_MARGIN,     ay: 0,   bx: PADDLE_MARGIN,     by: H },
  right:  { ax: W - PADDLE_MARGIN, ay: 0,   bx: W - PADDLE_MARGIN, by: H },
  top:    { ax: 0,                 ay: 0,   bx: W,                 by: 0 },
  bottom: { ax: 0,                 ay: H,   bx: W,                 by: H },
};

// Build a wall object from a definition ({ wall, edge } for the default
// rectangle edge, or { wall, ax, ay, bx, by } for any segment).
function makeWall(def) {
  let ax, ay, bx, by;
  if (typeof def.ax === "number" && typeof def.bx === "number") {
    ax = def.ax; ay = def.ay; bx = def.bx; by = def.by;
  } else {
    const g = RECT_EDGES[def.edge] || RECT_EDGES.top;
    ax = g.ax; ay = g.ay; bx = g.bx; by = g.by;
  }
  return { wall: def.wall, edge: def.edge, ax, ay, bx, by, nx: 0, ny: -1, paddles: [] };
}

let walls = [
  makeWall({ wall: 0, edge: "left" }),
  makeWall({ wall: 1, edge: "right" }),
  makeWall({ wall: 2, edge: "top" }),
  makeWall({ wall: 3, edge: "bottom" }),
];

// A reference point inside the field (the average of the wall midpoints),
// used to orient each wall's normal outward.
function fieldCentroid() {
  let sx = 0, sy = 0;
  for (const w of walls) { sx += (w.ax + w.bx) / 2; sy += (w.ay + w.by) / 2; }
  const n = walls.length || 1;
  return { x: sx / n, y: sy / n };
}

// Orient every wall's outward normal: the perpendicular to its segment, flipped
// to point away from the field interior (the centroid). Recomputed whenever
// the wall list changes.
function layoutWalls() {
  const c = fieldCentroid();
  for (const w of walls) {
    const dx = w.bx - w.ax, dy = w.by - w.ay;
    const len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len;
    const mx = (w.ax + w.bx) / 2, my = (w.ay + w.by) / 2;
    if ((c.x - mx) * nx + (c.y - my) * ny > 0) { nx = -nx; ny = -ny; }
    w.nx = nx; w.ny = ny;
    w.dx = dx / len; w.dy = dy / len; // unit direction a -> b (the along-wall axis)
    w.len = len;
  }
}
layoutWalls();

// (Re)attach the current mode's paddles to their walls. Paddles whose wall
// id is not present in the field are ignored. Also binds each paddle to its
// wall object (p.ref) and sets its drawing angle (p.angle) so the paddle can
// sit on any wall orientation.
function attachPaddlesToWalls() {
  for (const w of walls) w.paddles.length = 0;
  for (const p of slots) {
    const w = walls.find((x) => x.wall === p.wall);
    if (w) {
      w.paddles.push(p);
      p.ref = w;
    } else {
      p.ref = null;
    }
  }
}

// Look up the wall object by its wall id.
const wallById = (id) => walls.find((w) => w.wall === id);

// ---------- Mode selection (task 82 / 52) ----------
// The two selectors combine into one MODES key: the Mode axis (medium/hard/
// expert/human) fixes the brain (and whether it is VS), the paddle count
// (2/3/4) fixes the field shape. 2 paddles map straight onto the classic
// keys; 3/4 paddles derive their mode from the mode base (CPU mode: the human
// paddle keeps the base slot's schemes, the rest take the base CPU brain on
// their own wall — task 52 "VS = all paddles human, otherwise 1 human + rest
// CPU") or the all-human tri3v/sq4v keys.
const PADDLE_BASE = { 3: "tri3", 4: "sq4" };
function computeModeKey(modeBase, count) {
  if (count === 2) return modeBase;
  if (modeBase === "human") return count === 3 ? "tri3v" : "sq4v";
  // The generated CPU mode for this difficulty + paddle count (created above);
  // key on the mode-base STRING, not the mode object.
  return "cpu-" + count + "-" + modeBase;
}
// The 3/4-paddle CPU modes (task 82): one human paddle on wall 0 with the
// selected difficulty, the rest CPU on the other walls — generated once from
// the paddle-count base so the selectors only ever reference existing keys.
for (const base of ["medium", "hard", "expert"]) {
  for (const count of [3, 4]) {
    const key = "cpu-" + count + "-" + base;
    if (MODES[key]) continue;
    const def = Object.assign({}, MODES[PADDLE_BASE[count]]);
    def.label = PADDLE_BASE[count].label + " \u00b7 " + MODES[base].label;
    const cpuScheme = MODES[base].slots[1].schemes[0];
    def.slots = [Object.assign({}, MODES[base].slots[0])];
    for (let w = 1; w < count; w++) def.slots.push({ schemes: [cpuScheme], wall: w });
    MODES[key] = def;
  }
}

// ---------- Dynamic scoreboard (task 82) ----------
// One block per wall that carries a paddle, rebuilt on every mode change
// (buildScoreboard): a 2-paddle rectangle shows two blocks (the side walls;
// top/bottom are stationary and score nothing), a triangle three, a square
// four. `scoreEls` pairs each block's label/value spans with its wall id so
// updateScores/updateScoreLabels never assume a fixed layout.
let scoreEls = []; // [{ label, value, wall }] per scoring wall, in wall order
// Per-wall scoreboard spans are looked up by id first and created only if
// absent: in the page the ids are not in the static HTML so this creates them;
// in the test harness (two game instances over one DOM stub) it makes both
// instances share the same spans. The block wrapper is recreated each build.
function scoreElFor(id, cls) {
  let el = document.getElementById(id);
  if (!el) { el = document.createElement("span"); el.id = id; }
  el.className = cls;
  return el;
}
function buildScoreboard() {
  scoreboardEl.textContent = "";
  scoreEls = [];
  for (const w of walls) {
    if (w.paddles.length === 0) continue; // stationary wall: no block
    const block = document.createElement("div");
    block.className = "score-block";
    const labelEl = scoreElFor("score-label-" + w.wall, "score-label");
    const valueEl = scoreElFor("score-" + w.wall, "score");
    block.appendChild(labelEl);
    block.appendChild(valueEl);
    scoreboardEl.appendChild(block);
    scoreEls.push({ label: labelEl, value: valueEl, wall: w.wall });
  }
}
function updateScoreLabels() {
  for (const e of scoreEls) e.label.textContent = sideLabel(e.wall);
}

// The wall the ball passed on the opposite side: the wall whose outward normal
// is the negative of the escape wall's (the two faces pointing at each other
// across the field). For the default left/right rectangle the escape from the
// left (wall 0) is a point for the right (wall 1) and vice versa, exactly as
// before. Returns null if the field has no such opposite (a degenerate shape).
function oppositeWall(escapeWall) {
  let best = null;
  let bestDot = 1; // anything above this (closer to -1) wins
  for (const w of walls) {
    if (w.wall === escapeWall.wall) continue;
    const dot = w.nx * escapeWall.nx + w.ny * escapeWall.ny;
    if (dot < bestDot) { bestDot = dot; best = w; }
  }
  return best;
}

// The serve direction: the unit vector from the field centroid toward the
// middle of the wall segment the ball is being served toward. For the default
// rectangle this is +x (toward the right wall) or -x (toward the left wall),
// the classic horizontal serve.
function serveDirOf(wall) {
  const c = fieldCentroid();
  const mx = (wall.ax + wall.bx) / 2, my = (wall.ay + wall.by) / 2;
  const vx = mx - c.x, vy = my - c.y;
  const len = Math.hypot(vx, vy) || 1;
  return { x: vx / len, y: vy / len };
}

// Derive a paddle's center (p.cx, p.cy) and drawing angle from the wall it is
// attached to, so it is drawn oriented along the wall. The paddle's position is
// the along-wall scalar p.off (its center on the wall line); the blade is
// centered PADDLE_W/2 into the field from the wall line so one face sits on the
// wall. For the current left/right rectangle this reproduces the classic
// vertical paddle exactly (left: cx = PADDLE_MARGIN + PADDLE_W/2, cy = off).
// p.angle is the wall's along-wall angle, used for oriented drawing.
function layoutPaddleCenter(p) {
  const w = p.ref;
  if (!w) return;
  const rx = w.ax + p.off * w.dx;
  const ry = w.ay + p.off * w.dy;
  p.cx = rx - (PADDLE_W / 2) * w.nx;
  p.cy = ry - (PADDLE_W / 2) * w.ny;
  p.angle = Math.atan2(w.dy, w.dx);
}

// A wall with nothing attached: the ball reflects off the wall's full face,
// as if it were a stationary paddle that never moves. The reflection is
// generic — it works for any segment orientation: v' = v - 2(v.n)n, with the
// ball snapped back to a distance BALL_R from the wall plane. A small
// tolerance on the segment projection covers the field's corners.
function stationaryBounce(w) {
  const d = (ball.x - w.ax) * w.nx + (ball.y - w.ay) * w.ny; // signed distance (negative = inside)
  if (d < -BALL_R) return;                 // ball has not reached the wall
  const vn = ball.vx * w.nx + ball.vy * w.ny; // velocity toward the wall
  if (vn <= 0) return;                     // ball moving away
  const sx = w.bx - w.ax, sy = w.by - w.ay;
  const s2 = sx * sx + sy * sy || 1;
  const t = ((ball.x - w.ax) * sx + (ball.y - w.ay) * sy) / s2;
  if (t < -0.02 || t > 1.02) return;       // outside this wall's segment
  ball.x -= (d + BALL_R) * w.nx;           // snap to the wall face
  ball.y -= (d + BALL_R) * w.ny;
  ball.vx -= 2 * vn * w.nx;                // reflect the velocity
  ball.vy -= 2 * vn * w.ny;
}

// A single paddle's collision on its wall. Generic — it works for any wall
// orientation: the ball bounces when its edge reaches the paddle's inner face
// (PADDLE_W from the wall line, into the field) within the paddle's length
// span. A ball that is outside the paddle's span slips past (a miss) and can
// score. For the current left/right rectangle this reduces exactly to the
// classic test (window [p.x-6, p.x+PADDLE_W] on x, [p.y-8, p.y+PADDLE_H+8] on y).
function paddleCollision(p) {
  const w = p.ref;
  if (!w) return;
  // The ball must be moving toward the paddle (toward the wall).
  if (ball.vx * w.nx + ball.vy * w.ny <= 0) return;
  // Signed distance of the ball center from the wall line (negative inside).
  const d = (ball.x - w.ax) * w.nx + (ball.y - w.ay) * w.ny;
  // The ball's outward edge reaches the paddle's inner face when the center is
  // at d = -(PADDLE_W + BALL_R). A tolerance on the far side (12px past the
  // face) lets a fast ball that has overshot the thin paddle in one frame still
  // register the hit (the ball can no longer be inside the paddle).
  const near = -(PADDLE_W + BALL_R);
  const far = 12 - BALL_R;
  if (d < near || d > far) return;
  // The ball must be within the paddle's length span; otherwise it is a miss.
  const s = (ball.x - p.cx) * w.dx + (ball.y - p.cy) * w.dy;
  if (Math.abs(s) > PADDLE_H / 2 + BALL_R) return;
  // Snap the ball so its outward edge sits on the paddle's inner face.
  ball.x += (near - d) * w.nx;
  ball.y += (near - d) * w.ny;
  paddleHit(p);
}

// Key -> {paddle, dir} lookup for the current mode (both e.key and e.code
// are tried). A key drives only the paddle that owns its scheme, so "W" can
// mean different paddles in different modes without special-casing.
let keyMap = {};
function rebuildKeyMap() {
  keyMap = {};
  for (const p of slots) {
    if (p.kind !== "human") continue;
    for (const s of p.schemes) {
      for (const k of s.up || []) if (!keyMap[k]) keyMap[k] = { paddle: p, dir: "up" };
      for (const k of s.down || []) if (!keyMap[k]) keyMap[k] = { paddle: p, dir: "down" };
    }
  }
}

// The paddle that follows the mouse (its human scheme has the mouse flag);
// null when no slot claims it.
function mousePaddle() {
  for (const p of slots) {
    if (p.kind === "human" && p.schemes.some((s) => s.mouse)) return p;
  }
  return null;
}

const isCoopMode = () => slots.length > 0 && slots.every((p) => p.kind === "human");

// Side (wall) names for the scoreboard (one per scoring wall, any count):
// the human wall is "You" (solo modes) or "Player n" (VS/co-op), every
// CPU wall is "CPU n".
function sideLabel(wall) {
  const p = slots.find((s) => s.wall === wall);
  if (p && p.kind === "human") {
    const n = slots.filter((s) => s.kind === "human").findIndex((s) => s === p) + 1;
    return isCoopMode() ? "Player " + n : "You";
  }
  const n = slots.filter((s) => s.kind === "cpu").findIndex((s) => s.wall === wall) + 1;
  return n > 1 ? "CPU " + n : "CPU";
}

function applyMode(name) {
  const mode = MODES[name];
  if (!mode) return;
  currentMode.value = name;
  // The field shape is mode-driven (task 81): (re)build the wall table for the
  // mode's shape (rectangle for 2-paddle, triangle/square for 3/4-paddle).
  applyModeShape(mode.field || "rectangle");
  buildSlots();
  const cpu = slots.find((p) => p.kind === "cpu");
  // Serve speed: the CPU brain's ballSpeed, or the mode's own for all-human
  // modes (VS uses the "human" preset's 6.5).
  ball.baseSpeed = cpu ? DIFFICULTIES[cpu.preset].ballSpeed : mode.ballSpeed || 6;
  if (state.mode !== STATE.PLAYING) ball.speed = ball.baseSpeed;
  // Side labels + scores (the scores array is sized to the wall count) + the
  // game-over overlay refresh (a mode change is safe mid-rally).
  buildScoreboard();
  updateScoreLabels();
  updateScores();
  if (controlsHintEl) controlsHintEl.textContent = controlsHintText();
  if (state.mode === STATE.GAME_OVER) {
    showOverlay(
      winTitle(state.winnerWall),
      `Final score ${scoreLine()}<br>${mode.label} selected.`,
      "Play again"
    );
  }
}

// "1–0–2–1" style final-score line, one number per scoring wall in order.
function scoreLine() {
  return walls
    .filter((w) => w.paddles.length > 0)
    .map((w) => state.scores[w.wall])
    .join("–");
}

// Controls readout for the current mode: which keys (and the mouse) drive
// each paddle, shown under the canvas and on the ready overlay.
function controlsHintText() {
  const parts = [];
  for (const p of slots) {
    const names = [];
    for (const s of p.schemes) if (s.kind === "human" && s.name && !names.includes(s.name)) names.push(s.name);
    if (names.length) parts.push(sideLabel(p.wall) + ": " + names.join(" + "));
  }
  if (parts.length) return parts.join(" \u00b7 ") + "  \u00b7  Space: start / pause  \u00b7  R: restart";
  return "Space: start / pause \u00b7 R: restart";
}

function winTitle(winnerWall) {
  const coop = isCoopMode();
  if (winnerWall === 0) return coop ? "PLAYER 1 WINS!" : "YOU WIN!";
  const n = slots.filter((s) => s.kind === "cpu").findIndex((s) => s.wall === winnerWall) + 1;
  return coop ? "PLAYER " + n + " WINS!" : (n > 1 ? "CPU " + n + " WINS" : "CPU WINS");
}

const ball = {
  x: W / 2,
  y: H / 2,
  vx: 0,
  vy: 0,
  baseSpeed: 6,
  speed: 6,
  speedUp: 0.22, // extra speed per paddle hit
  maxSpeed: 12.5,
  spin: 0, // per-frame vertical nudge left over from the last paddle hit
};

// ---------- Paddle momentum ----------
// A moving paddle "punches" the ball a little in the direction it was
// traveling on contact. A human paddle's contribution is its actual
// movement last frame (so lag spikes / bot-fast flicks can't be exploited);
// a CPU paddle's is its own velocity.
// transfer: fraction turned into extra ball vy
// maxPunch: hard cap on that extra vy, so extreme paddle velocities cannot
//           be abused
// spinFactor / decay: a residual spin so the ball curves in flight —
// a bit stronger and much longer-lasting than the original (task 87): 0.06
// per unit of punch (was 0.05), decaying 0.98 per frame (was 0.96, half-life
// ~34 frames) so the curve now survives most of the flight (half-life ~90).
const MOMENTUM = { transfer: 0.22, maxPunch: 2.6, spinFactor: 0.06, decay: 0.98 };

function paddleDeltaAtHit(p) {
  return p.kind === "human" ? p.off - p.prevOff : p.voff;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// ---------- Input ----------
function canvasY(clientY) {
  const rect = canvas.getBoundingClientRect();
  return (clientY - rect.top) * (canvas.height / rect.height);
}

let mouseY = null;

canvas.addEventListener("mousemove", (e) => {
  mouseY = canvasY(e.clientY);
});

canvas.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 0) mouseY = canvasY(e.touches[0].clientY);
    e.preventDefault();
  },
  { passive: false }
);

window.addEventListener("keydown", (e) => {
  const map = keyMap[e.key] || keyMap[e.code];
  if (map) {
    map.paddle.input[map.dir] = true;
    if (map.paddle === mousePaddle()) mouseY = null; // keyboard takes over
    return;
  }
  if (e.key === " ") {
    e.preventDefault();
    togglePauseOrStart();
  } else if (e.key === "r" || e.key === "R") {
    resetGame();
  }
});

window.addEventListener("keyup", (e) => {
  const map = keyMap[e.key] || keyMap[e.code];
  if (map) map.paddle.input[map.dir] = false;
});

startBtn.addEventListener("click", () => {
  if (state.mode === STATE.READY || state.mode === STATE.GAME_OVER) {
    startGame();
  } else if (state.mode === STATE.PAUSED) {
    resumeGame();
  }
});

// ---------- Flow control ----------
function startGame() {
  state.scores = new Array(walls.length).fill(0);
  state.winnerWall = -1;
  updateScores();
  hideOverlay();
  prepareServe(wallById(1) || wallById(0));
}

function resetGame() {
  state.mode = STATE.READY;
  state.scores = new Array(walls.length).fill(0);
  state.winnerWall = -1;
  updateScores();
  for (const p of slots) {
    const w = p.ref;
    p.off = w ? w.len / 2 : H / 2;
    p.voff = 0;
    p.prevOff = p.off;
    p.input = { up: false, down: false };
    layoutPaddleCenter(p);
  }
  ball.x = W / 2;
  ball.y = H / 2;
  ball.vx = 0;
  ball.vy = 0;
  ball.spin = 0;
  state.trail = [];
  showOverlay(
    "APONG",
    controlsHintText() + "<br>Coop: pick the \u201cVS\u201d mode \u2014 every paddle becomes a player.",
    "Start"
  );
}

function resumeGame() {
  state.mode = state.serveTimer > 0 ? STATE.SERVE : STATE.PLAYING;
  hideOverlay();
}

function togglePauseOrStart() {
  if (state.mode === STATE.READY || state.mode === STATE.GAME_OVER) {
    startGame();
  } else if (state.mode === STATE.PLAYING || state.mode === STATE.SERVE) {
    state.mode = STATE.PAUSED;
    showOverlay("PAUSED", "Press space to resume.", "Resume");
  } else if (state.mode === STATE.PAUSED) {
    resumeGame();
  }
}

function prepareServe(serveWall) {
  state.serveWall = serveWall.wall;
  state.serveDir = serveDirOf(serveWall);
  state.serveTimer = 55; // ~0.9s
  state.rally = 0;
  state.trail = [];
  ball.x = W / 2;
  ball.y = H / 2;
  ball.speed = ball.baseSpeed;
  ball.vx = 0;
  ball.vy = 0;
  ball.spin = 0;
  state.mode = STATE.SERVE;
}

function launchBall() {
  // Launch along the serve direction with a random ±54° spread around it (the
  // classic horizontal serve when the direction is horizontal).
  const base = Math.atan2(state.serveDir.y, state.serveDir.x);
  const angle = base + (Math.random() * 0.6 - 0.3) * Math.PI;
  ball.vx = Math.cos(angle) * ball.speed;
  ball.vy = Math.sin(angle) * ball.speed;
  state.mode = STATE.PLAYING;
}

function pointScored(winnerWall) {
  if (winnerWall < 0 || winnerWall >= state.scores.length) state.scores = new Array(walls.length).fill(0);
  state.scores[winnerWall]++;
  updateScores();

  const winner = state.scores.findIndex((s) => s >= WIN_SCORE);
  if (winner >= 0) {
    state.mode = STATE.GAME_OVER;
    state.winnerWall = winner;
    ball.vx = 0;
    ball.vy = 0;
    ball.spin = 0;
    const coop = isCoopMode();
    if (winner === 0 && !coop) recordWin(); // coop matches don't count as wins for cosmetics
    let extra = "";
    if (recentUnlocks.length) {
      extra = "<br>\u2728 New item unlocked: " + recentUnlocks.splice(0).map((i) => i.name).join(", ");
    }
    showOverlay(
      winTitle(winner),
      `Final score ${state.scores[0]} – ${state.scores[1]}${extra}`,
      "Play again"
    );
  } else {
    // The serve goes to the side that just scored.
    prepareServe(wallById(winnerWall) || wallById(1));
  }
}

function updateScores() {
  for (const e of scoreEls) e.value.textContent = state.scores[e.wall] || 0;
}

// ---------- Overlay ----------
function showOverlay(title, textHtml, btnLabel) {
  overlayTitle.textContent = title;
  overlayText.innerHTML = textHtml;
  startBtn.textContent = btnLabel;
  overlay.classList.remove("hidden");
}

function hideOverlay() {
  overlay.classList.add("hidden");
}

// ---------- Update ----------
// Drive every paddle of the current mode from its own scheme.
function updateSlots(dt) {
  for (const p of slots) {
    p.prevOff = p.off;
    if (p.kind === "human") updateHumanPaddle(p, dt);
    else updateCpuPaddle(p, dt);
    layoutPaddleCenter(p); // keep the center/angle in sync with the live position
  }
}

function updateHumanPaddle(p, dt) {
  if (p.input.up) {
    const d = -PADDLE_SPEED * dt;
    p.off += d; p.voff = d;
  } else if (p.input.down) {
    const d = PADDLE_SPEED * dt;
    p.off += d; p.voff = d;
  } else if (p === mousePaddle() && mouseY !== null) {
    // Mouse control: for the vertical walls that use the mouse (the classic
    // left/right, and the left wall of the 3/4-pad shapes) the along-wall
    // offset is the canvas y, so the paddle eases toward the pointer.
    const targetOff = mouseY;
    p.off += (targetOff - p.off) * Math.min(1, 0.35 * dt);
    p.voff = (targetOff - p.off) * 0.35;
  } else {
    p.voff *= Math.pow(0.9, dt);
  }
  const min = PADDLE_H / 2, max = (p.ref ? p.ref.len : H) - PADDLE_H / 2;
  p.off = Math.max(min, Math.min(max, p.off));
}

// A CPU paddle's "home" (where it drifts when the ball is moving away): the
// midpoint of its wall, as the along-wall scalar. For the left/right rectangle
// this is the classic canvas-center position.
function paddleWallHome(p) {
  return p.ref ? p.ref.len / 2 : H / 2;
}

// The ball's projected position along a paddle's wall (the along-wall scalar
// where the ball crosses the wall's line) — used for CPU aiming.
function ballOffOnWall(p) {
  const w = p.ref;
  if (!w) return ball.y;
  return (ball.x - w.ax) * w.dx + (ball.y - w.ay) * w.dy;
}

// CPU brain per paddle. Wall-aware: the ball is "incoming" when it moves toward
// this paddle's own wall (velocity has a component along the wall's outward
// normal), and the paddle drifts home to its wall's midpoint when the ball moves
// away. For the current left/right rectangle this reduces exactly to the classic
// single-CPU version (incoming from ball.vx, home at the canvas center).
function updateCpuPaddle(p, dt) {
  // Late reaction: right after the other side's hit the CPU simply stays put,
  // longer on easy. Then it starts tracking the ball.
  if (p.reactTimer > 0) {
    p.reactTimer -= dt;
    p.voff = 0;
    return;
  }

  const w = p.ref;
  const preset = DIFFICULTIES[p.preset];
  const incoming = w ? ball.vx * w.nx + ball.vy * w.ny > 0 : (ball.vx > 0);

  // Presets with returnToCenter: false ("Easy"/"Medium"): no drift back to
  // center. While the ball is moving away the CPU stays put; it only starts
  // moving after the other side's hit, once the reaction delay is over.
  if (!preset.returnToCenter && !incoming) {
    p.voff = 0;
    return;
  }

  // Presets with returnToCenter: true ("Medium"/"Hard"): track the ball when
  // it's coming, otherwise drift back to its wall's midpoint.
  let target = paddleWallHome(p);
  let maxStep = p.cpuSpeed * dt;
  if (incoming) {
    // A plain return aims at the projected contact point plus the per-rally
    // aim error. A strategy (task 84) retargets for a special return, both of
    // which park the paddle offset from the projected landing spot so the
    // ball lands on the paddle's edge (contact |s| ≈ PADDLE_H/2, the max
    // deflection) — "edge" parks there and holds; "flick" keeps moving at
    // contact so the paddle-momentum punch adds spin on top of the deflection.
    const half = PADDLE_H / 2;
    const lo = half, hi = w ? w.len - half : H - half;
    const park = (v) => Math.max(lo, Math.min(hi, v));
    if (p.strategy) {
      // Where the ball will cross this wall (along-wall scalar).
      // Frames until the ball crosses this wall's line (d0 is the signed
      // distance, negative inside; incoming guarantees v.n > 0, so the ratio is
      // positive). hitOff = where it lands, as the along-wall scalar.
      const d0 = (ball.x - w.ax) * w.nx + (ball.y - w.ay) * w.ny;
      const hitT = w ? Math.max(0, d0 / (-(ball.vx * w.nx + ball.vy * w.ny))) : 0;
      // The ball's position when it crosses the wall, projected onto the wall's
      // along-wall axis (its a-point is the origin of the along-wall scalar).
      const hitX = ball.x + ball.vx * hitT;
      const hitY = ball.y + ball.vy * hitT;
      const hitOff = w ? (hitX - w.ax) * w.dx + (hitY - w.ay) * w.dy : ball.y;
      const edgePoint = hitOff + p.strategy.side * half;
      if (p.strategy.type === "flick") {
        // Lead the edge point by as much as the paddle can travel before the
        // ball arrives (capped): the paddle is still moving on contact, so the
        // paddle-momentum punch adds spin to the already-deflected return.
        const flickSpeed = p.cpuSpeed * 1.7;
        const overshoot = Math.min(Math.max(0, hitT * flickSpeed - Math.abs(edgePoint - p.off)), 30);
        target = park(edgePoint + p.strategy.side * overshoot);
        maxStep = flickSpeed * dt;
      } else {
        target = park(edgePoint); // edge bounce: hold the paddle on the edge point
      }
    }
  }
  const diff = target - p.off;
  if (Math.abs(diff) > 4) {
    const step = Math.max(-maxStep, Math.min(maxStep, diff * 0.15 * dt + Math.sign(diff) * 0.4 * dt));
    p.off += Math.max(-maxStep, Math.min(maxStep, step));
    p.voff = Math.max(-maxStep, Math.min(maxStep, step));
  } else {
    p.voff *= 0.8;
  }
  const min = PADDLE_H / 2, max = (p.ref ? p.ref.len : H) - PADDLE_H / 2;
  p.off = Math.max(min, Math.min(max, p.off));
}

function paddleHit(p) {
  const w = p.ref;
  // Contact offset along the paddle's wall, normalized to -1 (the a-end, i.e.
  // "top" for the left/right rectangle) .. +1 (the b-end, "bottom").
  const s = (ball.x - p.cx) * w.dx + (ball.y - p.cy) * w.dy;
  const clamped = Math.max(-1, Math.min(1, s / (PADDLE_H / 2 + BALL_R)));
  const maxAngle = (50 * Math.PI) / 180;
  const angle = clamped * maxAngle;

  ball.speed = Math.min(ball.maxSpeed, ball.speed + ball.speedUp);
  // Return along the wall's inward normal, deflected by `angle` toward the
  // contact point (the inward normal rotated by the along-wall direction).
  // For the left/right rectangle this reduces exactly to the classic
  // vx = cos(angle)*speed*dir, vy = sin(angle)*speed (both walls have the same
  // along-wall direction, (0,1), so the deflection is screen-consistent).
  const cosA = Math.cos(angle), sinA = Math.sin(angle);
  ball.vx = (-w.nx * cosA + w.dx * sinA) * ball.speed;
  ball.vy = (-w.ny * cosA + w.dy * sinA) * ball.speed;

  // Paddle momentum: a moving paddle pushes the ball a bit along the wall in
  // the direction it was traveling. The punch is capped (maxPunch) and the
  // total speed is clamped to maxSpeed, so extreme paddle velocities cannot be
  // abused. (For the vertical rectangle this is the classic ball.vy += punchV.)
  const punchV = clamp(
    paddleDeltaAtHit(p) * MOMENTUM.transfer,
    -MOMENTUM.maxPunch,
    MOMENTUM.maxPunch
  );
  ball.vx += punchV * w.dx;
  ball.vy += punchV * w.dy;
  ball.spin = punchV * MOMENTUM.spinFactor; // slight curve in flight
  const totalSpeed = Math.hypot(ball.vx, ball.vy);
  if (totalSpeed > ball.maxSpeed) {
    ball.vx *= ball.maxSpeed / totalSpeed;
    ball.vy *= ball.maxSpeed / totalSpeed;
    ball.spin *= 0.5;
  }
  state.rally++;

  // Task 84: the next incoming ball gets a fresh plan for every CPU — usually
  // a plain return, sometimes an edge bounce or a flick (random edge side), so
  // a hard CPU randomly rotates between the three returns. Works in 3/4-pad
  // modes too (any hit re-rolls the CPUs).
  for (const c of slots) {
    if (c.kind !== "cpu") continue;
    const preset = DIFFICULTIES[c.preset];
    if (!preset.strategyChance) continue;
    const r = Math.random();
    if (r < preset.strategyChance * 0.5) c.strategy = { type: "edge", side: Math.random() < 0.5 ? 1 : -1 };
    else if (r < preset.strategyChance) c.strategy = { type: "flick", side: Math.random() < 0.5 ? 1 : -1 };
    else c.strategy = null;
  }

  if (p.kind === "human") {
    // Every CPU needs a moment before it starts tracking this return, and
    // gets a fresh aim error; long rallies ramp its speed (fair but tense).
    for (const c of slots) {
      if (c.kind !== "cpu") continue;
      const preset = DIFFICULTIES[c.preset];
      c.reactTimer = preset.reactFrames;
      c.error = (Math.random() * 2 - 1) * preset.aimError;
      if (state.rally % 6 === 0) {
        c.cpuSpeed = Math.min(preset.speedCap, c.cpuSpeed + preset.ramp);
      }
    }
  }
}

function updateBall(dt) {
  // Spin left over from the last paddle hit bends the flight a little and
  // fades out before the next paddle hit.
  if (ball.spin) {
    ball.vy += ball.spin * dt;
    ball.spin *= Math.pow(MOMENTUM.decay, dt);
    if (Math.abs(ball.spin) < 0.004) ball.spin = 0;
  }
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;

  // Wall interactions, driven by the wall registry. An active wall (a paddle
  // attached) is handled by its paddle — a ball that gets past the paddle
  // can score. A stationary wall (nothing attached) reflects the ball off
  // the wall's full face, as if it were a stationary paddle.
  for (const w of walls) {
    if (w.paddles.length > 0) {
      for (const p of w.paddles) paddleCollision(p);
    } else {
      stationaryBounce(w);
    }
  }

  // Scoring: the ball passed all paddles off the field — it crossed one of the
  // wall segments beyond a small margin (BALL_R*2). The escape wall is the one
  // it is furthest beyond (a ball slipping out of a corner is still a point for
  // the side it got past, matching the classic rectangle). The point goes to
  // the wall on the opposite side (oppositeWall: the most anti-parallel face).
  // Stationary walls reflect the ball before it can cross, so an escape always
  // goes through a wall the ball got past its paddle on.
  let escape = null;
  let bestDist = -Infinity;
  for (const w of walls) {
    const d = (ball.x - w.ax) * w.nx + (ball.y - w.ay) * w.ny; // >0 = beyond the wall
    if (d > BALL_R * 2 && d > bestDist) { bestDist = d; escape = w; }
  }
  if (escape) {
    const target = oppositeWall(escape);
    pointScored(target ? target.wall : escape.wall);
  }
}

// ---------- Themes ----------
// Themes style everything *around* the field (page background, surfaces,
// text, buttons, overlay). The field, paddles and ball keep their fixed
// colors in draw() — re-theming those is a separate task.
const THEMES = {
  midnight: { bg: "#0b0e14", surface: "#11151f", border: "#232a3a", text: "#e8ecf4", muted: "#8b94a8", accent: "#4cc9f0", btnText: "#04121a", overlay: "rgba(7, 9, 14, 0.72)" },
  classic: { bg: "#f4f4f4", surface: "#ffffff", border: "#c9c9c9", text: "#161616", muted: "#6b6b6b", accent: "#111111", btnText: "#ffffff", overlay: "rgba(255, 255, 255, 0.78)" },
  ember: { bg: "#170f0d", surface: "#221512", border: "#3d2a22", text: "#f6e9df", muted: "#b08e79", accent: "#ff7a3c", btnText: "#211007", overlay: "rgba(20, 12, 10, 0.75)" },
  ocean: { bg: "#071018", surface: "#0d1a24", border: "#1e3446", text: "#d9edf5", muted: "#7fa3b5", accent: "#2dd4bf", btnText: "#04211c", overlay: "rgba(4, 14, 20, 0.78)" },
  gold: { bg: "#111111", surface: "#222222", border: "#333333", text: "#fbdf56", muted: "#8888bb", accent: "#5555ff", btnText: "#111111", overlay: "rgba(10, 10, 10, 0.78)" },
};

function applyTheme(name) {
  const t = THEMES[name];
  if (!t) return;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--bg", t.bg);
  rootStyle.setProperty("--surface", t.surface);
  rootStyle.setProperty("--border", t.border);
  rootStyle.setProperty("--text", t.text);
  rootStyle.setProperty("--muted", t.muted);
  rootStyle.setProperty("--accent", t.accent);
  rootStyle.setProperty("--btn-text", t.btnText);
  rootStyle.setProperty("--overlay", t.overlay);
}

// ---------- Cosmetics ----------
// Unlockable appearances. Earning an item: total wins, beating a
// difficulty, or playing in game time (tracked between points). Items are
// saved in localStorage and can be selected in the toolbar.
const PADDLE_SKINS = {
  classic: { label: "Classic", color: "#bbbbff", glow: "rgba(187, 187, 255, 0.30)" },
  neon: { label: "Neon", color: "#37ff8b", glow: "rgba(55, 255, 139, 0.45)" },
  ember: { label: "Ember", color: "#ff7a3c", glow: "rgba(255, 122, 60, 0.45)" },
  gold: { label: "Gold", color: "#ffd166", glow: "rgba(255, 209, 102, 0.50)" },
  violet: { label: "Violet", color: "#b18cff", glow: "rgba(177, 140, 255, 0.45)" },
  rose: { label: "Rose", color: "#ff5d8f", glow: "rgba(255, 93, 143, 0.45)" },
};
const FIELD_SKINS = {
  classic: { label: "Classic", bg: "#111111", net: "rgba(136, 136, 187, 0.35)" },
  ember: { label: "Ember", bg: "#1a0f0a", net: "rgba(255, 150, 90, 0.30)" },
  ocean: { label: "Ocean", bg: "#08131a", net: "rgba(90, 200, 235, 0.30)" },
  forest: { label: "Forest", bg: "#0a1410", net: "rgba(120, 220, 160, 0.30)" },
  royal: { label: "Royal", bg: "#0e0d1a", net: "rgba(177, 140, 255, 0.35)" },
  sand: { label: "Sand", bg: "#1a1610", net: "rgba(232, 205, 148, 0.30)" },
};

const progress = {
  wins: 0,
  bestDifficulty: -1, // index in DIFFICULTY_ORDER of hardest difficulty ever beaten
  playFrames: 0,
};
const unlockValue = (key, value) => {
  if (key === "playFrames") return `${Math.ceil(value / 60)} minutes`;
  if (key === "bestDifficulty") return `beat ${DIFFICULTY_NAMES[DIFFICULTY_ORDER[value]]}`;
  if (key === "wins") return value === 1 ? "1 win" : `${value} wins`;
  return `${value} ${key}`;
};

const COSMETICS = {
  paddle: [
    { id: "classic", kind: "paddle", name: "Classic Paddle", desc: "The original look.", unlock: { key: null, value: 0 } },
    { id: "neon", kind: "paddle", name: "Neon Paddle", desc: "Glowing green blade.", unlock: { key: "wins", value: 3 } },
    { id: "ember", kind: "paddle", name: "Ember Paddle", desc: "Hot, like a lit fuse.", unlock: { key: "bestDifficulty", value: 2 } },
    { id: "violet", kind: "paddle", name: "Violet Paddle", desc: "A splash of royal purple.", unlock: { key: "playFrames", value: 600 } },
    { id: "gold", kind: "paddle", name: "Golden Paddle", desc: "Shines under any light.", unlock: { key: "wins", value: 10 } },
    { id: "rose", kind: "paddle", name: "Rose Paddle", desc: "Blush pink, hard to miss.", unlock: { key: "bestDifficulty", value: 3 } },
  ],
  field: [
    { id: "classic", kind: "field", name: "Classic Field", desc: "Simple and clean.", unlock: { key: null, value: 0 } },
    { id: "ember", kind: "field", name: "Ember Field", desc: "Warm amber shadows.", unlock: { key: "wins", value: 5 } },
    { id: "ocean", kind: "field", name: "Ocean Field", desc: "Deep underwater tones.", unlock: { key: "bestDifficulty", value: 1 } },
    { id: "forest", kind: "field", name: "Forest Field", desc: "Dark greens and moss.", unlock: { key: "playFrames", value: 1800 } },
    { id: "royal", kind: "field", name: "Royal Field", desc: "Regal midnight purple.", unlock: { key: "bestDifficulty", value: 2 } },
    { id: "sand", kind: "field", name: "Sand Field", desc: "Desert warm neutrals.", unlock: { key: "playFrames", value: 5400 } },
  ],
};

let cosmetics = { unlocked: { paddle: ["classic"], field: ["classic"] }, selected: { paddle: "classic", field: "classic" } };
let paddleSkinSelect, fieldSelect; // cosmetic skin selects (paddleSelect above is the paddle-COUNT select, task 82)
let populateCosmeticSelects = () => {};
let unlockToastEl = null;
let unlockToastTimer = null;
const recentUnlocks = []; // items unlocked during the current game over, merged into that overlay
const selectedPaddleSkin = () => PADDLE_SKINS[cosmetics.selected.paddle] || PADDLE_SKINS.classic;
const selectedFieldSkin = () => FIELD_SKINS[cosmetics.selected.field] || FIELD_SKINS.classic;
const bestDifficultyName = () =>
  progress.bestDifficulty >= 0 ? DIFFICULTY_NAMES[DIFFICULTY_ORDER[progress.bestDifficulty]] : "\u2014";

const COSMETICS_KEY = "apong.cosmetics.v1";
const LEGACY_KEY = "pong.cosmetics.v1"; // pre-rename key (Pong -> APong, task 69)

function loadCosmetics() {
  try {
    // One-time migration: progress saved under the old "pong.*" key moves
    // to the new "apong.*" key (and the old key is cleared once read).
    let raw = localStorage.getItem(COSMETICS_KEY);
    let migrated = false;
    if (raw === null && localStorage.getItem(LEGACY_KEY) !== null) {
      raw = localStorage.getItem(LEGACY_KEY);
      migrated = true;
    }
    if (migrated) localStorage.removeItem(LEGACY_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    const saved = parsed.cosmetics && typeof parsed.cosmetics === "object" ? parsed.cosmetics : {};
    for (const kind of ["paddle", "field"]) {
      const valid = COSMETICS[kind].map((c) => c.id);
      if (Array.isArray(saved.unlocked && saved.unlocked[kind])) {
        cosmetics.unlocked[kind] = saved.unlocked[kind].filter((id) => valid.includes(id));
        if (cosmetics.unlocked[kind].length === 0) cosmetics.unlocked[kind] = ["classic"];
      }
      if (saved.selected && valid.includes(saved.selected[kind])) {
        cosmetics.selected[kind] = saved.selected[kind];
      }
    }
    const p = parsed.progress;
    if (p && typeof p === "object") {
      progress.wins = Number.isFinite(p.wins) ? p.wins : 0;
      progress.bestDifficulty = Number.isFinite(p.bestDifficulty) ? p.bestDifficulty : -1;
      progress.playFrames = Number.isFinite(p.playFrames) ? p.playFrames : 0;
    }
  } catch {
    /* storage unavailable or corrupt — start fresh */
  }
}

function saveCosmetics() {
  try {
    localStorage.setItem(
      COSMETICS_KEY,
      JSON.stringify({ cosmetics, progress, v: 1 })
    );
  } catch {
    /* private mode etc. — cosmetics still work for the session */
  }
}

function isUnlocked(item) {
  return item.unlock.key === null ||
    (cosmetics.unlocked[item.kind] || []).includes(item.id);
}

function unlockItem(item) {
  if (isUnlocked(item)) return;
  cosmetics.unlocked[item.kind].push(item.id);
  saveCosmetics();
  populateCosmeticSelects();
  recentUnlocks.push(item);
  if (state.mode === STATE.PLAYING || state.mode === STATE.SERVE) {
    // Mid-rally unlock (e.g. time based): a quick toast, not an overlay.
    showToast(`New cosmetic unlocked: ${item.name}`);
  }
}

function showToast(msg) {
  if (!unlockToastEl) {
    unlockToastEl = document.createElement("div");
    unlockToastEl.className = "unlock-toast";
    document.body.appendChild(unlockToastEl);
  }
  unlockToastEl.textContent = msg;
  unlockToastEl.classList.add("show");
  clearTimeout(unlockToastTimer);
  unlockToastTimer = setTimeout(() => unlockToastEl.classList.remove("show"), 3000);
}

function recordWin() {
  progress.wins += 1;
  const cpu = slots.find((p) => p.kind === "cpu");
  if (cpu) {
    const diffIdx = DIFFICULTY_ORDER.indexOf(cpu.preset);
    if (diffIdx > progress.bestDifficulty) progress.bestDifficulty = diffIdx;
  }
  checkUnlocks();
  saveCosmetics();
}

function checkUnlocks() {
  for (const kind of ["paddle", "field"]) {
    for (const item of COSMETICS[kind]) {
      if (item.unlock.key === null) continue;
      const cur = progress[item.unlock.key];
      if (cur >= item.unlock.value) unlockItem(item);
    }
  }
}

function fmtPlayTime(frames) {
  const s = Math.floor(frames / 60);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function buildCosmeticsUI() {
  const toolbar = document.querySelector(".toolbar");
  if (!toolbar) return;
  const label = document.createElement("label");
  label.className = "select-label";
  label.setAttribute("for", "paddle-skin");
  label.textContent = "Paddle";
  paddleSkinSelect = document.createElement("select");
  paddleSkinSelect.id = "paddle-skin";
  paddleSkinSelect.className = "toolbar-select";
  const fieldLabel = document.createElement("label");
  fieldLabel.className = "select-label";
  fieldLabel.setAttribute("for", "field-skin");
  fieldLabel.textContent = "Field";
  fieldSelect = document.createElement("select");
  fieldSelect.id = "field-skin";
  fieldSelect.className = "toolbar-select";
  const moreBtn = document.createElement("button");
  moreBtn.className = "btn more-btn";
  moreBtn.textContent = "More";
  moreBtn.title = "Cosmetics & progress";
  toolbar.appendChild(label);
  toolbar.appendChild(paddleSkinSelect);
  toolbar.appendChild(fieldLabel);
  toolbar.appendChild(fieldSelect);
  toolbar.appendChild(moreBtn);

  moreBtn.addEventListener("click", () => showCosmeticsOverlay());

  const renderSelect = (sel, kind) => {
    sel.textContent = "";
    for (const item of COSMETICS[kind]) {
      const opt = document.createElement("option");
      opt.value = item.id;
      const locked = !isUnlocked(item);
      opt.textContent = locked ? `\u{1F512} ${item.name}` : item.name;
      opt.disabled = locked;
      if (cosmetics.selected[kind] === item.id) opt.selected = true;
      sel.appendChild(opt);
    }
  };

  paddleSkinSelect.addEventListener("change", () => {
    cosmetics.selected.paddle = paddleSkinSelect.value;
    saveCosmetics();
    paddleSkinSelect.blur(); // keep arrow keys free for the paddles
  });
  fieldSelect.addEventListener("change", () => {
    cosmetics.selected.field = fieldSelect.value;
    saveCosmetics();
    fieldSelect.blur();
  });
  populateCosmeticSelects = () => {
    renderSelect(paddleSkinSelect, "paddle");
    renderSelect(fieldSelect, "field");
  };
  populateCosmeticSelects();
}

function showCosmeticsOverlay() {
  // Pause the match while the overlay is open, resume on close.
  const wasActive = state.mode === STATE.PLAYING || state.mode === STATE.SERVE;
  if (wasActive) state.mode = STATE.PAUSED;

  const closeBtn = document.createElement("button");
  closeBtn.className = "btn";
  closeBtn.textContent = "Close";
  closeBtn.addEventListener("click", () => {
    hideOverlay();
    closeBtn.replaceWith(startBtn);
    if (wasActive) resumeGame();
  });
  const section = (kind) => COSMETICS[kind]
    .map((item) => {
      const locked = !isUnlocked(item);
      const stateText = locked ? `Locked · needs ${unlockValue(item.unlock.key, item.unlock.value)}` : "Unlocked";
      const selected = cosmetics.selected[kind] === item.id ? " · selected" : "";
      return `<div class="cosmetic-row ${locked ? "locked" : ""}">
        <span class="cosmetic-name">${item.name}</span>
        <span class="cosmetic-state">${stateText}${selected}</span>
      </div>`;
    })
    .join("");
  const body = [
    `<div class="progress-box">`,
    `<div class="progress-row"><span>Wins</span><span>${progress.wins}</span></div>`,
    `<div class="progress-row"><span>Best difficulty beaten</span><span>${bestDifficultyName()}</span></div>`,
    `<div class="progress-row"><span>Time played</span><span>${fmtPlayTime(progress.playFrames)}</span></div>`,
    `</div>`,
    `<h3 class="cosmetic-heading">Paddles</h3>${section("paddle")}`,
    `<h3 class="cosmetic-heading">Fields</h3>${section("field")}`,
    `<p class="cosmetic-hint">Win matches, beat harder difficulties, and keep playing to unlock new looks.</p>`,
  ].join("");
  showOverlay("COSMETICS", body, "");
  startBtn.replaceWith(closeBtn);
}

// ---------- Render ----------
function draw() {
  ctx.clearRect(0, 0, W, H);

  const field = selectedFieldSkin();

  // Background
  ctx.fillStyle = field.bg;
  ctx.fillRect(0, 0, W, H);

  // Field boundary: stroke the wall segments so the field shape is always
  // visible (the rectangle's sides sit on the canvas edge, but 3/4-paddle
  // fields have slanted walls that would otherwise be invisible).
  ctx.strokeStyle = field.net;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const w of walls) {
    ctx.moveTo(w.ax, w.ay);
    ctx.lineTo(w.bx, w.by);
  }
  ctx.stroke();

  // Center net + midline circle accent: these make sense only for the
  // standard two-paddle rectangle (a vertical divider). Other field shapes
  // (task 52) have no center line, so they are drawn only when every wall is
  // an axis-aligned rectangle edge (exactly four, left/right/top/bottom).
  const rectField = walls.length === 4 && walls.every((w) => RECT_EDGES[w.edge]);
  if (rectField) {
    ctx.strokeStyle = field.net;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 12]);
    ctx.beginPath();
    ctx.moveTo(W / 2, 0);
    ctx.lineTo(W / 2, H);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(85, 85, 255, 0.12)";
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 60, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Ball trail
  for (let i = 0; i < state.trail.length; i++) {
    const t = state.trail[i];
    const alpha = (i / state.trail.length) * 0.3;
    ctx.fillStyle = `rgba(85, 85, 255, ${alpha})`;
    ctx.beginPath();
    ctx.arc(t.x, t.y, BALL_R * (0.4 + 0.6 * (i / state.trail.length)), 0, Math.PI * 2);
    ctx.fill();
  }

  // Paddles: human paddles use the selected skin (+ glow), CPUs stay classic.
  // Each paddle is drawn oriented along its wall (translated to its center,
  // rotated to the wall's along-wall angle). For the left/right rectangle the
  // rotation is 90deg, which renders the blade exactly as before.
  const pSkin = selectedPaddleSkin();
  for (const p of slots) {
    const skin = p.kind === "human" ? pSkin : PADDLE_SKINS.classic;
    ctx.shadowColor = skin.glow;
    ctx.shadowBlur = 10;
    ctx.fillStyle = skin.color;
    ctx.save();
    ctx.translate(p.cx, p.cy);
    ctx.rotate(p.angle);
    ctx.fillRect(-PADDLE_H / 2, -PADDLE_W / 2, PADDLE_H, PADDLE_W);
    ctx.restore();
  }
  ctx.shadowBlur = 0;

  // Ball (skip while waiting for serve countdown)
  if (state.mode === STATE.PLAYING || state.mode === STATE.PAUSED) {
    ctx.fillStyle = "#5555ff";
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
  } else if (state.mode === STATE.SERVE) {
    // Blinking "get ready" ball
    if (Math.floor(state.serveTimer / 8) % 2 === 0) {
      ctx.fillStyle = "rgba(85, 85, 255, 0.6)";
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// ---------- Main loop ----------
let lastTime = performance.now();
let lastProgressCheck = 0;

function frame(now) {
  // Normalize delta time to 60fps frame units.
  const dt = Math.min(2.5, (now - lastTime) / (1000 / 60));
  lastTime = now;

  // Track play time only while a point is actually in play.
  if (state.mode === STATE.PLAYING) {
    progress.playFrames += dt;
    if (now - lastProgressCheck > 600) {
      lastProgressCheck = now;
      checkUnlocks();
    }
  }

  if (state.mode === STATE.SERVE) {
    updateSlots(dt);
    state.serveTimer -= dt;
    if (state.serveTimer <= 0) launchBall();
  } else if (state.mode === STATE.PLAYING) {
    updateSlots(dt);
    updateBall(dt);

    state.trail.push({ x: ball.x, y: ball.y });
    if (state.trail.length > 14) state.trail.shift();
  }

  draw();
  requestAnimationFrame(frame);
}

// ---------- Mode / paddle-count / theme controls ----------
// Blur after a change so arrow keys go to the paddles, not back to the
// dropdown (a focused <select> would otherwise change the mode on ↑/↓). The
// Mode and Paddles selectors combine via computeModeKey (task 82).
difficultySelect.addEventListener("change", () => {
  applyMode(computeModeKey(difficultySelect.value, currentPaddleCount));
  difficultySelect.blur();
});
paddleSelect.addEventListener("change", () => {
  const count = parseInt(paddleSelect.value, 10) || 2;
  if (count === currentPaddleCount) return;
  currentPaddleCount = count;
  applyMode(computeModeKey(difficultySelect.value, count));
  paddleSelect.blur();
});
themeSelect.addEventListener("change", () => {
  applyTheme(themeSelect.value);
  themeSelect.blur();
});

applyMode("medium");
applyTheme("gold");

loadCosmetics();
buildCosmeticsUI();

resetGame();
requestAnimationFrame(frame);

// ---------- Dev / test hook ----------
// Live handles for the deterministic harness (apong-test.js). `state`, `ball`
// and `slots()` are the live game objects; registerMode/setMode let the
// harness define and drive modes of any size (3/4 paddles, task 52).
window.__apong = {
  state: state,
  ball: ball,
  progress: progress,
  slots: () => slots,
  walls: () => walls,
  setWalls: (defs) => {
    walls = defs.map(makeWall);
    layoutWalls();
    attachPaddlesToWalls();
  },
  modes: MODES,
  schemes: SCHEMES,
  momentum: MOMENTUM,
  registerMode: (name, def) => { MODES[name] = def; },
  setMode: applyMode,
  computeModeKey: (modeBase, count) => computeModeKey(modeBase, count),
  start: startGame,
  reset: resetGame,
};
