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
const livesSelect = document.getElementById("lives");

const W = canvas.width;
const H = canvas.height;

const PADDLE_W = 12;
const PADDLE_H = 90;
const PADDLE_MARGIN = 18;
const BALL_R = 8;
let START_LIVES = 7; // lives each side starts with (toolbar selector "Lives", task 103)
const PADDLE_SPEED = 7.5; // human paddle travel, px per frame at 60fps
const SAVE_KEY = "hg75_apong_save"; // automatic save slot (task 98; mirrors ASnake's hg75_asnake_save)

const STATE = {
  READY: "ready",
  SERVE: "serve",
  PLAYING: "playing",
  PAUSED: "paused",
  GAME_OVER: "game_over",
};

// ---------- Game state ----------
// Lives are per wall, sized to the current wall count: lives[w.wall] holds
// that wall's remaining lives (it starts with START_LIVES). A point goes AGAINST
// the wall the ball passed (the ball escaping through a wall is that wall's
// miss); the match is won by the last wall whose lives are above zero — so in
// a 2-paddle game the human wins when the CPU's lives hit 0, and in the
// 3/4-paddle modes a wall whose lives hit 0 becomes a SOLID wall (its paddle
// is gone; the ball bounces off its full face) and play continues until one
// winner is left (task 103). The scoreboard shows one block per wall that has
// a paddle or is solid (the two side walls in a rectangle, every wall in
// triangle/square).
const state = {
  mode: STATE.READY,
  lives: [0, 0], // per-wall lives, sized to walls.length by startGame()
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
  // "wall" (task 104): no paddle at all — the wall becomes a solid boundary
  // (the ball bounces off its full face). Used by the "Wall" difficulty so the
  // player can play solo against themselves (2-pad: the far wall is solid;
  // 3/4-pad: every non-player wall is solid). The wall gets no scoreboard
  // lives (a solid wall shows 0) and never takes part in play.
  wall: { kind: "wall" },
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
  // "Wall" difficulty (task 104): the CPU side is just a SOLID wall — no
  // paddle, no lives, the ball bounces off its full face. Solo play: the
  // player plays against themselves (in 3/4-pad form, via the generated keys,
  // every non-player wall is solid).
  wall: { label: "Wall", field: "rectangle", ballSpeed: 6.5, slots: [
    { schemes: ["wasd", "arrows", "mouse"], wall: 0 },
    { schemes: ["wall"], wall: 1 },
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
    inactive: false, // task 103: set when the wall solidifies (the paddle is out of play)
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
// dropped. Re-resolves schemes/brain and clears stale key state. A paddle whose
// wall was solidified mid-match (task 103) is out of play until its wall is
// restored (startGame) — inactive paddles are skipped by update/collision/draw
// but the slot survives so positions survive the mode switch.
function buildSlots() {
  const mode = MODES[currentMode.value];
  if (!mode) return;
  const prev = slots;
  slots = mode.slots.map((spec, i) => {
    const p = prev[i] || makePaddle(spec.wall);
    p.wall = spec.wall;
    p.inactive = false; // the slot is (re)used; a mid-match solidification is reset
    // The paddle sits at its wall's midpoint (along-wall scalar). Positions are
    // reset on each (re)build so a field-shape change (task 81) is always clean.
    const w = walls.find((x) => x.wall === spec.wall);
    p.off = w ? w.len / 2 : 0;
    p.schemes = spec.schemes.map((id) => SCHEMES[id]).filter(Boolean);
    const cpuScheme = p.schemes.find((s) => s.kind === "cpu");
    // The "wall" scheme (task 104): no paddle — the wall is solid (the ball
    // bounces off its full face). The slot is a boundary, not a player: it is
    // out of play and its wall stays solid for the whole match.
    const wallSlot = p.schemes.some((s) => s.kind === "wall");
    p.kind = cpuScheme ? "cpu" : wallSlot ? "wall" : "human";
    if (wallSlot) { p.inactive = true; if (w) w.solid = true; }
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

// ---------- Field shapes (task 52 / 81 / 96) ----------
// The playfield takes one wall per paddle, except the 2-paddle modes which
// keep the standard rectangle (wall 0 = left, wall 1 = right, plus the
// stationary top/bottom). Triangle (3 walls) and square (4 walls) place the
// field inside the canvas with a small margin; every wall carries its own
// paddle in the 3/4-paddle modes.
// The canvas is a square (800×800, task 96). The classic 2-paddle rectangle
// stays WIDER than it is tall (width = W, height = RECT_H) and is centered
// vertically, so it sits as a horizontal band in the middle of the canvas; the
// extra vertical space is there for the 3/4-paddle fields to use. The square
// fills the whole canvas (side = W − 2·margin); the equilateral triangle is
// sized to the width (see TRI_SIDE below) so its apex just reaches the right
// margin. All shapes stay centered on the ball's spawn point (W/2, H/2).
// Classic rectangle: full canvas width, fixed height, centered (task 96).
const RECT_H = 500;
const RECT_TOP = (H - RECT_H) / 2;
// Square: side = the inset canvas dimension (square canvas, so W = H).
const EQUAL_SIDE = W - 2 * PADDLE_MARGIN;
// Triangle: the same side as the square would overshoot the right edge of the
// canvas (the apex reaches W/2 + side·√3/3 > W − margin), so fit it to the
// width: apex at W − margin gives side = (W/2 − margin)·√3 (task 96). The
// triangle grows taller than the square's inset (side·√3/2 ≈ 0.866·W) and is
// centered on the spawn point, which fits the 800×800 canvas.
const TRI_SIDE = (W / 2 - PADDLE_MARGIN) * Math.sqrt(3);
const FIELD_SHAPES = {
  rectangle: [
    { wall: 0, edge: "left" },
    { wall: 1, edge: "right" },
    { wall: 2, edge: "top" },
    { wall: 3, edge: "bottom" },
  ],
  // Triangle (task 92 / 96): a true equilateral triangle — all three sides
  // equal (side = TRI_SIDE, sized to the width so the apex reaches the right
  // margin) and centered on the ball's spawn point (W/2, H/2) so the three
  // walls surround the center evenly. The base is the vertical wall (wall 0,
  // the classic human side), offset left of center by TRI_SIDE·√3/6; the two
  // equal slants meet at the right apex (W − PADDLE_MARGIN, H/2), offset
  // right of center by TRI_SIDE·√3/3 (which puts the centroid — where the
  // ball spawns — at the field center). The base spans H/2 ± TRI_SIDE/2
  // (half the base length), keeping all three sides equal to TRI_SIDE.
  triangle: [
    { wall: 0, ax: W / 2 - TRI_SIDE * Math.sqrt(3) / 6, ay: H / 2 - TRI_SIDE / 2, bx: W / 2 - TRI_SIDE * Math.sqrt(3) / 6, by: H / 2 + TRI_SIDE / 2 },
    { wall: 1, ax: W / 2 - TRI_SIDE * Math.sqrt(3) / 6, ay: H / 2 - TRI_SIDE / 2, bx: W - PADDLE_MARGIN, by: H / 2 },
    { wall: 2, ax: W / 2 - TRI_SIDE * Math.sqrt(3) / 6, ay: H / 2 + TRI_SIDE / 2, bx: W - PADDLE_MARGIN, by: H / 2 },
  ],
  // Square (task 91): a true square — all four sides equal (side =
  // EQUAL_SIDE), centered on the ball's spawn point. On the square canvas it
  // fills the canvas with the standard inset. Wall ids 0..3 = left/top/right/
  // bottom so the classic left/right paddles stay on 0/1.
  square: [
    { wall: 0, ax: PADDLE_MARGIN, ay: PADDLE_MARGIN, bx: PADDLE_MARGIN, by: H - PADDLE_MARGIN },
    { wall: 1, ax: PADDLE_MARGIN, ay: PADDLE_MARGIN, bx: W - PADDLE_MARGIN, by: PADDLE_MARGIN },
    { wall: 2, ax: W - PADDLE_MARGIN, ay: PADDLE_MARGIN, bx: W - PADDLE_MARGIN, by: H - PADDLE_MARGIN },
    { wall: 3, ax: PADDLE_MARGIN, ay: H - PADDLE_MARGIN, bx: W - PADDLE_MARGIN, by: H - PADDLE_MARGIN },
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
// The default rectangle's edges — the full canvas width, the fixed height
// RECT_H, and the vertical centering (task 96): the band runs RECT_TOP to
// RECT_TOP + RECT_H.
const RECT_EDGES = {
  left:   { ax: PADDLE_MARGIN,     ay: RECT_TOP, bx: PADDLE_MARGIN,     by: RECT_TOP + RECT_H },
  right:  { ax: W - PADDLE_MARGIN, ay: RECT_TOP, bx: W - PADDLE_MARGIN, by: RECT_TOP + RECT_H },
  top:    { ax: 0,                 ay: RECT_TOP, bx: W,                 by: RECT_TOP },
  bottom: { ax: 0,                 ay: RECT_TOP + RECT_H, bx: W,        by: RECT_TOP + RECT_H },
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
  return { wall: def.wall, edge: def.edge, ax, ay, bx, by, nx: 0, ny: -1, paddles: [], solid: false };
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
    // A solidified wall (task 103) keeps NO paddle — the ball bounces off its
    // full face. Its slot stays (marked inactive) until the wall is restored.
    if (w && !w.solid) {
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
for (const base of ["medium", "hard", "expert", "wall"]) {
  for (const count of [3, 4]) {
    const key = "cpu-" + count + "-" + base;
    if (MODES[key]) continue;
    const def = Object.assign({}, MODES[PADDLE_BASE[count]]);
    def.label = MODES[PADDLE_BASE[count]].label + " \u00b7 " + MODES[base].label;
    // The "Wall" difficulty (task 104) replaces every CPU side with a solid
    // wall; CPU modes keep the base CPU brain.
    const cpuScheme = base === "wall" ? "wall" : MODES[base].slots[1].schemes[0];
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
// True when the wall is solid BY DESIGN (it carries the "wall" scheme,
// task 104) rather than solidified mid-match (task 103). Design walls are
// boundaries, not players: no scoreboard block, no lives.
const isDesignWall = (w) => slots.some(
  (p) => p.wall === w.wall && p.schemes.some((s) => s.kind === "wall")
);

function buildScoreboard() {
  scoreboardEl.textContent = "";
  scoreEls = [];
  for (const w of walls) {
    // A wall gets a block when it carries a paddle, or when it was solidified
    // mid-match (task 103: its block stays, showing 0 lives, so the side that
    // fell out is visible for the rest of the match). Stationary walls
    // (rectangle top/bottom) and design walls (the "wall" scheme, task 104 —
    // solid from the start, never a player) never get a block.
    if (w.paddles.length === 0 && (!w.solid || isDesignWall(w))) continue;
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

// Re-render the scoreboard after a mid-match solidification (task 103): the
// solidified wall's block must STAY (it now shows 0 lives), whereas a wall
// with nothing attached in a freshly built field gets no block at all.
function rebuildScoreboardAndLabels() {
  buildScoreboard();
  updateScoreLabels();
  updateScores();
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
    if (!p.inactive && p.kind === "human" && p.schemes.some((s) => s.mouse)) return p;
  }
  return null;
}

const isCoopMode = () => slots.length > 0 && slots.every((p) => p.kind === "human");

// Side (wall) names for the scoreboard (one per scoring wall, any count):
// the human wall is "You" (solo modes) or "Player n" (VS/co-op), every
// CPU wall is "CPU n".
function sideLabel(wall) {
  const w = wallById(wall);
  if (w && w.solid) return "Wall"; // out of play (task 103): a solid wall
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
  // Side labels + lives display (the lives array is sized to the wall count) +
  // the game-over overlay refresh (a mode change is safe mid-rally).
  rebuildScoreboardAndLabels();
  if (controlsHintEl) controlsHintEl.textContent = controlsHintText();
  if (state.mode === STATE.GAME_OVER) {
    clearSave(); // the lost match's save is gone (task 98)
    showOverlay(
      winTitle(state.winnerWall),
      `Final score ${scoreLine()}<br>${mode.label} selected.`,
      "Play again"
    );
  }
}

// "6–7–0" style final line, one number per wall that takes lives (a paddle
// wall, or a solidified wall that already fell to 0) in order.
function scoreLine() {
  return walls
    .filter((w) => w.paddles.length > 0 || (w.solid && !isDesignWall(w)))
    .map((w) => state.lives[w.wall])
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
  if (winnerWall < 0) return "WALL WINS!"; // the wall difficulty beat the player (task 104)
  const p = slots.find((s) => s.wall === winnerWall);
  if (p && p.kind === "human") {
    const n = slots.filter((s) => s.kind === "human").findIndex((s) => s === p) + 1;
    return isCoopMode() ? "PLAYER " + n + " WINS!" : "YOU WIN!";
  }
  const n = slots.filter((s) => s.kind === "cpu").findIndex((s) => s.wall === winnerWall) + 1;
  return n > 1 ? "CPU " + n + " WINS" : "CPU WINS";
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

function canvasX(clientX) {
  const rect = canvas.getBoundingClientRect();
  return (clientX - rect.left) * (canvas.width / rect.width);
}

let mouseX = null;
let mouseY = null;

canvas.addEventListener("mousemove", (e) => {
  mouseX = canvasX(e.clientX);
  mouseY = canvasY(e.clientY);
});

canvas.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 0) {
      mouseX = canvasX(e.touches[0].clientX);
      mouseY = canvasY(e.touches[0].clientY);
    }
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
  state.lives = new Array(walls.length).fill(START_LIVES);
  // Walls that never carry a paddle (the "Wall" difficulty, task 104) get 0
  // lives, like a wall solidified mid-match — solid boundaries, not players.
  for (const p of slots) {
    if (p.schemes.some((s) => s.kind === "wall")) state.lives[p.wall] = 0;
  }
  state.winnerWall = -1;
  // A new match restores any wall a previous match solidified (task 103):
  // its paddle comes back, so every wall is live again. A "wall" scheme wall
  // (task 104) is ALWAYS solid and is never restored.
  for (const w of walls) {
    if (!w.solid) continue;
    // A "wall" scheme wall (task 104) is always solid — never restored.
    if (slots.some((p) => p.wall === w.wall && p.schemes.some((s) => s.kind === "wall"))) continue;
    w.solid = false;
    for (const p of slots) if (p.wall === w.wall) p.inactive = false;
  }
  // Re-attach in case a paddle was dropped when its wall solidified.
  attachPaddlesToWalls();
  rebuildScoreboardAndLabels();
  hideOverlay();
  prepareServe(wallById(1) || wallById(0));
  clearSave(); // a new game replaces any saved one (task 98)
}

// The walls still in the match (lives above zero). The match ends when exactly
// one wall is left (task 103); walls that hit zero mid-match are solidified
// instead, so the play can continue.
const liveWalls = () => walls.filter(
  (w) => w.paddles.length > 0 && state.lives[w.wall] > 0
);

// A wall's last life is gone (task 103, >2-paddle games): remove its paddle(s)
// and make the wall solid — the ball now bounces off its full face, and the
// game continues until there is 1 winner. The scoreboard keeps the wall's
// block (it shows 0 lives); its label becomes "Wall". The paddle objects stay
// in `slots` (marked inactive) so positions survive if the wall is restored.
function solidifyWall(w) {
  w.solid = true;
  w.paddles.length = 0;
  for (const p of slots) if (p.wall === w.wall) { p.inactive = true; p.ref = null; }
  rebuildScoreboardAndLabels();
}

function resetGame() {
  state.mode = STATE.READY;
  state.lives = new Array(walls.length).fill(START_LIVES);
  for (const p of slots) {
    if (p.schemes.some((s) => s.kind === "wall")) state.lives[p.wall] = 0;
  }
  state.winnerWall = -1;
  // Ready screen shows a fresh field: undo any mid-match solidification
  // (task 103), restoring every paddle. A "wall" scheme wall (task 104) is
  // always solid and is never restored.
  for (const w of walls) {
    if (!w.solid) continue;
    if (slots.some((p) => p.wall === w.wall && p.schemes.some((s) => s.kind === "wall"))) continue;
    w.solid = false;
    for (const p of slots) if (p.wall === w.wall) p.inactive = false;
  }
  attachPaddlesToWalls();
  rebuildScoreboardAndLabels();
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
    saveState(); // a paused game is restored after a tab close / reload (task 98)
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

// Task 103: `escapedWall` is the wall the ball got PAST (its paddle missed).
// That wall loses one life. When its lives hit zero in a 2-paddle game the
// match is over (only two walls ever take lives there). In a 3/4-paddle game
// the wall is solidified (the ball bounces off its full face from now on) and
// the game continues until there is 1 winner. The next serve always goes
// toward the opposite wall (the side that just won the point; loser-serve).
function pointScored(escapedWall) {
  if (escapedWall < 0 || escapedWall >= state.lives.length) {
    state.lives = new Array(walls.length).fill(START_LIVES);
  }
  state.lives[escapedWall]--;
  updateScores();

  if (state.lives[escapedWall] > 0) {
    // The wall that missed still has lives: the match continues. The serve
    // goes toward the side that just WON the point (the loser "serves"), as
    // before (oppositeWall: the geometrically opposite face).
    prepareServe(oppositeWall(wallById(escapedWall)) || wallById(escapedWall) || wallById(1));
    return;
  }
  // The escaped wall is out of lives. In a 2-paddle match (or whenever that
  // leaves exactly one wall still alive) the match is over and the last
  // standing wall wins. In a >2-paddle match the wall is solidified — the
  // ball bounces off its full face from now on — and the match continues.
  const live = liveWalls();
  if (live.length <= 1) {
    state.mode = STATE.GAME_OVER;
    // In the "Wall" difficulty (task 104) the player's wall can be the last
    // one to fall: then no wall wins — the wall wins (winnerWall -1).
    state.winnerWall = live.length === 1 ? live[0].wall : -1;
    ball.vx = 0;
    ball.vy = 0;
    ball.spin = 0;
    clearSave(); // a lost match is not saved (task 98)
    showOverlay(
      winTitle(state.winnerWall),
      `Final lives ${scoreLine()}`,
      "Play again"
    );
  } else {
    const w = wallById(escapedWall);
    if (w) solidifyWall(w);
    prepareServe(oppositeWall(w || walls[0]) || (w || wallById(1)));
  }
}

function updateScores() {
  for (const e of scoreEls) e.value.textContent = state.lives[e.wall] || 0;
}

// The "Lives" toolbar selector (task 103): sets how many lives each side
// starts with. While a match is in progress the current lives are kept
// (changing the setting mid-match would change the result); it applies to the
// next match. Clamped to 1..10.
function setLives(n) {
  const v = Math.max(1, Math.min(10, parseInt(n, 10) || START_LIVES));
  START_LIVES = v;
  if (state.mode === STATE.READY || state.mode === STATE.GAME_OVER) {
    state.lives = new Array(walls.length).fill(v);
    updateScores();
  }
}

// ---------- Automatic save (task 98): one localStorage slot, no user
// controls — mirrors ASnake (task 64). Written on every pause, every ~15 s
// while a rally or serve is in flight, and when the tab is hidden or closed;
// cleared when the game is lost or a new match starts; on page load a saved
// game is restored straight into the paused state. The restore is defensive:
// mode, lives, the solidified walls and every paddle position are validated
// against the current field, and a save from a different paddle count (or
// corrupt data) falls back to a fresh game. Saves from before task 103
// (scores instead of lives) are accepted but start the match at full lives. ----------
function saveState() {
  if (state.mode !== STATE.PLAYING && state.mode !== STATE.SERVE && state.mode !== STATE.PAUSED) return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      mode: state.mode,
      lives: state.lives,
      solid: walls.filter((w) => w.solid).map((w) => w.wall),
      serveWall: state.serveWall,
      serveTimer: state.serveTimer,
      rally: state.rally,
      ball: { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy, speed: ball.speed, spin: ball.spin },
      paddles: slots.map((p) => p.off),
    }));
  } catch (e) { /* private mode — ignore */ }
}

function clearSave() {
  try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ }
}

// Rehydrate a saved game; returns true when there was something to restore.
// Consumes the save (a pause will re-save it).
function restoreState() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    const okMode = s && (s.mode === STATE.PLAYING || s.mode === STATE.SERVE || s.mode === STATE.PAUSED);
    // A save from BEFORE task 103 (or a tampered one) carries scores, not
    // lives: accept either shape (a legacy save loses its point tally and
    // restarts the match at full lives — the save can never crash the page).
    const rawLives = s.lives;
    const legacyScores = s.lives === undefined && Array.isArray(s.scores) && s.scores.length === walls.length &&
      s.scores.every((v) => Number.isInteger(v) && v >= 0);
    const okLives = Array.isArray(rawLives) && rawLives.length === walls.length &&
      rawLives.every((v) => Number.isInteger(v) && v >= 0);
    const okPaddles = Array.isArray(s.paddles) && s.paddles.length === slots.length &&
      s.paddles.every((v) => typeof v === "number" && Number.isFinite(v));
    const okBall = s.ball && typeof s.ball.x === "number" && typeof s.ball.y === "number";
    const okServe = typeof s.serveWall === "number" && s.serveWall >= 0 && s.serveWall < walls.length;
    if (!okMode || (!okLives && !legacyScores) || !okPaddles || !okBall) { clearSave(); return false; }
    clearSave(); // the restore consumes the save; a pause will re-save it

    state.lives = legacyScores ? new Array(walls.length).fill(START_LIVES) : rawLives.slice();
    state.winnerWall = -1;
    state.rally = Number.isInteger(s.rally) ? s.rally : 0;
    state.trail = [];
    state.serveWall = okServe ? s.serveWall : 1;
    state.serveDir = serveDirOf(wallById(state.serveWall) || walls[0]);
    state.serveTimer = Number.isFinite(s.serveTimer) ? s.serveTimer : 0;
    // A mid-match solidification (task 103) is restored from the saved wall
    // state: a solid wall has no paddle, the ball bounces off its full face.
    for (const w of walls) w.solid = false;
    if (Array.isArray(s.solid)) {
      for (const w of walls) {
        if (s.solid.indexOf(w.wall) >= 0) w.solid = true;
      }
    }
    attachPaddlesToWalls();
    for (const p of slots) {
      const w = wallById(p.wall);
      p.inactive = !!(w && w.solid);
    }

    ball.x = clamp(s.ball.x, BALL_R, W - BALL_R);
    ball.y = clamp(s.ball.y, BALL_R, H - BALL_R);
    ball.vx = typeof s.ball.vx === "number" ? s.ball.vx : 0;
    ball.vy = typeof s.ball.vy === "number" ? s.ball.vy : 0;
    ball.speed = Number.isFinite(s.ball.speed) ? s.ball.speed : ball.baseSpeed;
    ball.spin = typeof s.ball.spin === "number" ? s.ball.spin : 0;
    if (s.mode === STATE.SERVE) {
      // A serve mid-countdown re-blanks the ball (it blinks in the center
      // again) and runs the countdown down from the saved timer.
      ball.x = W / 2; ball.y = H / 2;
      ball.vx = 0; ball.vy = 0; ball.spin = 0;
      if (state.serveTimer <= 0) state.serveTimer = 55; // a fresh short countdown
    }

    for (let i = 0; i < slots.length; i++) {
      const p = slots[i];
      const lo = PADDLE_H / 2;
      const hi = (p.ref ? p.ref.len : H) - PADDLE_H / 2;
      p.off = clamp(s.paddles[i], lo, hi);
      p.prevOff = p.off;
      p.voff = 0;
      layoutPaddleCenter(p);
    }

    updateScores();
    // Like ASnake, a saved game always comes back paused (resumeGame() picks
    // up where it left off: a serve countdown resumes its countdown, a rally
    // resumes the rally).
    state.mode = STATE.PAUSED;
    showOverlay("PAUSED", "Press space to resume.", "Resume");
    lastTime = performance.now(); // no catch-up burst after the restore
    return true;
  } catch (e) { clearSave(); return false; }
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
    if (p.inactive) continue; // task 103: the wall is solid — the paddle is out of play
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
  } else if (p === mousePaddle() && mouseY !== null && mouseX !== null) {
    // Mouse control: project the pointer onto the paddle's wall (the along-wall
    // scalar), so it eases toward the pointer on any wall orientation (task 96
    // — the rectangle walls are offset from the canvas origin, and the 3/4-pad
    // walls can be slanted). For the classic vertical left wall this is just
    // canvasY minus the wall's a-point y.
    const w = p.ref;
    const targetOff = w ? (mouseX - w.ax) * w.dx + (mouseY - w.ay) * w.dy : mouseY;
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
    } else {
      // Plain return (no strategy): aim at the ball's projected crossing point
      // plus the per-rally aim error — the CPU's default tracking behavior.
      target = ballOffOnWall(p) + p.error * PADDLE_H;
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
    // The ball got PAST this wall's paddle (a miss): that wall loses a life
    // (task 103).
    pointScored(escape.wall);
  }
}

// ---------- Render ----------
function draw() {
  ctx.clearRect(0, 0, W, H);

  // Background
  ctx.fillStyle = "#111111";
  ctx.fillRect(0, 0, W, H);

  // Field boundary: stroke the wall segments so the field shape is always
  // visible (the rectangle's sides sit on the canvas edge, but 3/4-paddle
  // fields have slanted walls that would otherwise be invisible).
  ctx.strokeStyle = "rgba(136, 136, 187, 0.35)";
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
    ctx.strokeStyle = "rgba(136, 136, 187, 0.35)";
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 12]);
    ctx.beginPath();
    ctx.moveTo(W / 2, RECT_TOP);
    ctx.lineTo(W / 2, RECT_TOP + RECT_H);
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

  // Paddles: each is drawn oriented along its wall (translated to its center,
  // rotated to the wall's along-wall angle). For the left/right rectangle that
  // is 90deg, which renders the blade exactly as before.
  // All paddles share the single classic color (the cosmetic skins are gone).
  ctx.fillStyle = "#bbbbff";
  for (const p of slots) {
    if (p.inactive) continue; // task 103: a solid wall's paddle is not drawn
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
let lastAutosave = 0; // wall-clock ms of the last automatic save (task 98)

function frame(now) {
  // Normalize delta time to 60fps frame units.
  const dt = Math.min(2.5, (now - lastTime) / (1000 / 60));
  lastTime = now;

  // Automatic save: every ~15 s while a rally or serve is in flight (task 98).
  // A pause saves immediately (togglePauseOrStart); the pagehide / beforeunload
  // handlers below mirror the state when the tab is hidden or closed.
  if ((state.mode === STATE.PLAYING || state.mode === STATE.SERVE) && now - lastAutosave >= 15000) {
    lastAutosave = now;
    saveState();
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

// ---------- Mode / paddle-count controls ----------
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
// The "Lives" selector (task 103): how many lives each side starts with —
// it applies to the next match (never to a match in progress).
livesSelect.addEventListener("change", () => {
  setLives(livesSelect.value);
  livesSelect.blur();
});

applyMode("medium");
setLives(livesSelect.value); // the toolbar's current choice is the starting lives

// Leaving the tab mirrors the live state into the save slot (task 98); a
// paused game is already saved, and saveState ignores ready/game-over.
window.addEventListener("visibilitychange", () => { if (document.hidden) saveState(); });
window.addEventListener("pagehide", () => saveState());
window.addEventListener("beforeunload", () => saveState());

if (!restoreState()) resetGame(); // resume a saved pause, else a fresh game (task 98)
requestAnimationFrame(frame);

// ---------- Dev / test hook ----------
// Live handles for the deterministic harness (apong-test.js). `state`, `ball`
// and `slots()` are the live game objects; registerMode/setMode let the
// harness define and drive modes of any size (3/4 paddles, task 52).
window.__apong = {
  state: state,
  ball: ball,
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
  setLives: (n) => setLives(n),
  start: startGame,
  reset: resetGame,
  save: saveState,
  clearSave: clearSave,
  restore: restoreState,
};
