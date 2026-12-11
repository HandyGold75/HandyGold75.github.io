"use strict";

// ---------- Setup ----------
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const overlay = document.getElementById("overlay");
const overlayTitle = document.getElementById("overlay-title");
const overlayText = document.getElementById("overlay-text");
const startBtn = document.getElementById("start-btn");
const scorePlayerEl = document.getElementById("score-player");
const scoreCpuEl = document.getElementById("score-cpu");
const scoreLabelPlayerEl = document.getElementById("score-label-player");
const scoreLabelCpuEl = document.getElementById("score-label-cpu");
const difficultySelect = document.getElementById("difficulty");
const themeSelect = document.getElementById("theme");

const W = canvas.width;
const H = canvas.height;

const PADDLE_W = 12;
const PADDLE_H = 90;
const PADDLE_MARGIN = 18;
const BALL_R = 8;
const WIN_SCORE = 7;

const STATE = {
  READY: "ready",
  SERVE: "serve",
  PLAYING: "playing",
  PAUSED: "paused",
  GAME_OVER: "game_over",
};

// ---------- Game state ----------
const state = {
  mode: STATE.READY,
  scorePlayer: 0,
  scoreCpu: 0,
  serveTo: 1, // 1 = ball goes right (toward CPU), -1 = left (toward player)
  serveTimer: 0,
  rally: 0,
  trail: [],
};

const player = {
  x: PADDLE_MARGIN,
  y: H / 2 - PADDLE_H / 2,
  vy: 0,
  prevY: H / 2 - PADDLE_H / 2,
  targetY: H / 2 - PADDLE_H / 2,
};

// ---------- Mode ----------
// The selector is labelled "Mode" in the UI; "difficulty" is kept as the
// internal name for the CPU presets. Preset keys are unchanged — only the
// display names shifted (old Medium is now "Easy", old Hard is now
// "Medium", old Expert is now "Hard").
// cpuSpeed: paddle travel speed (px per frame at 60fps)
// reactFrames: how long the CPU stays put after the player hits before it reacts
// aimError: random vertical aim offset, as a fraction of paddle height
// ballSpeed: base speed for serves on this difficulty
// ramp / speedCap: how much the CPU speeds up during long rallies
// returnToCenter: does the CPU drift back to center while the ball moves away
const DIFFICULTIES = {
  medium: { cpuSpeed: 3.4, reactFrames: 24, aimError: 0.25, ballSpeed: 5.5, ramp: 0.1,  speedCap: 4.2, returnToCenter: false },
  hard:   { cpuSpeed: 4.4, reactFrames: 12, aimError: 0.12, ballSpeed: 6.5, ramp: 0.15, speedCap: 5.2, returnToCenter: true },
  expert: { cpuSpeed: 7.5, reactFrames: 3,  aimError: 0.03, ballSpeed: 7.5, ramp: 0.2,  speedCap: 7.5, returnToCenter: true },
  // "human" is local two-player coop ("VS" mode): the right paddle is driven
  // by a second human, so the CPU fields are unused — only ballSpeed (serve
  // speed) matters.
  human:  { cpuSpeed: 7.5, reactFrames: 0,  aimError: 0,    ballSpeed: 6.5, ramp: 0.15, speedCap: 6.5, returnToCenter: false },
};
const DIFFICULTY_NAMES = {
  medium: "Easy",
  hard: "Medium",
  expert: "Hard",
  human: "VS",
};
const DIFFICULTY_ORDER = ["medium", "hard", "expert"];
const currentDifficulty = { value: "medium" };
const cpu = {
  x: W - PADDLE_MARGIN - PADDLE_W,
  y: H / 2 - PADDLE_H / 2,
  vy: 0,
  prevY: H / 2 - PADDLE_H / 2, // paddle-momentum source in coop mode
  speed: 4.1, // px per frame at 60fps
  reactTimer: 0, // frames left until the CPU reacts to the player's hit
  error: 0, // aim offset for the current rally (fraction of paddle height)
};

function applyDifficulty(name) {
  const preset = DIFFICULTIES[name];
  if (!preset) return;
  currentDifficulty.value = name;
  const coop = name === "human";
  cpu.speed = preset.cpuSpeed;
  cpu.reactTimer = 0;
  cpu.error = 0;
  ball.baseSpeed = preset.ballSpeed;
  if (state.mode !== STATE.PLAYING) ball.speed = preset.ballSpeed;
  // Right paddle is a second human, not the AI.
  scoreLabelPlayerEl.textContent = coop ? "Player 1" : "You";
  scoreLabelCpuEl.textContent = coop ? "Player 2" : "CPU";
  if (state.mode === STATE.GAME_OVER) {
    updateScores();
    const p1Won = state.scorePlayer > state.scoreCpu;
    const title = coop
      ? (p1Won ? "PLAYER 1 WINS!" : "PLAYER 2 WINS!")
      : p1Won ? "YOU WIN!" : "CPU WINS";
    showOverlay(
      title,
      `Final score ${state.scorePlayer} – ${state.scoreCpu}<br>${DIFFICULTY_NAMES[name]} selected.`,
      "Play again"
    );
  }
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

const keys = { up: false, down: false };
// Coop mode ("VS"): the right paddle is driven by a second human with the
// arrow keys or the numpad (Up/8 up, Down/2 down).
const p2keys = { up: false, down: false };
const isCoop = () => currentDifficulty.value === "human"; // "VS" mode in the UI
let mouseX = null;

// ---------- Paddle momentum ----------
// A moving paddle "punches" the ball a little in the direction it was
// traveling on contact. The player's contribution is the paddle's actual
// movement last frame (so lag spikes / bot-fast flicks can't be exploited),
// and the CPU's is its own velocity.
// transfer: fraction turned into extra ball vy
// maxPunch: hard cap on that extra vy, so extreme paddle velocities cannot
//           be abused
// spinFactor / decay: a small residual spin so the ball curves a bit in flight
const MOMENTUM = { transfer: 0.22, maxPunch: 2.6, spinFactor: 0.05, decay: 0.96 };

function paddleDeltaAtHit(isPlayer) {
  if (isPlayer) return player.y - player.prevY;
  // In coop the right paddle is player-driven, so use its actual last-frame
  // movement like P1 does; in solo the CPU's own velocity stands in.
  return isCoop() ? cpu.y - cpu.prevY : cpu.vy;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// ---------- Input ----------
function canvasY(clientY) {
  const rect = canvas.getBoundingClientRect();
  return (clientY - rect.top) * (canvas.height / rect.height);
}

canvas.addEventListener("mousemove", (e) => {
  mouseX = canvasY(e.clientY);
});

canvas.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 0) mouseX = canvasY(e.touches[0].clientY);
    e.preventDefault();
  },
  { passive: false }
);

window.addEventListener("keydown", (e) => {
  const upKey = e.key === "ArrowUp" || e.key === "w" || e.key === "W" || e.code === "Numpad8";
  const downKey = e.key === "ArrowDown" || e.key === "s" || e.key === "S" || e.code === "Numpad2";
  // In coop the arrow keys / numpad drive the right paddle (player 2);
  // W/S keep driving the left. In solo every scheme drives the left paddle.
  const usesP2 = isCoop() && (e.key === "ArrowUp" || e.key === "ArrowDown" || e.code === "Numpad8" || e.code === "Numpad2");
  if (usesP2) {
    if (upKey) p2keys.up = true;
    else if (downKey) p2keys.down = true;
  } else if (upKey) {
    keys.up = true;
    mouseX = null; // keyboard takes over
  } else if (downKey) {
    keys.down = true;
    mouseX = null;
  } else if (e.key === " ") {
    e.preventDefault();
    togglePauseOrStart();
  } else if (e.key === "r" || e.key === "R") {
    resetGame();
  }
});

window.addEventListener("keyup", (e) => {
  const upKey = e.key === "ArrowUp" || e.key === "w" || e.key === "W" || e.code === "Numpad8";
  const downKey = e.key === "ArrowDown" || e.key === "s" || e.key === "S" || e.code === "Numpad2";
  // Clear on both sides so a key held while switching modes can't stick.
  if (upKey) {
    keys.up = false;
    p2keys.up = false;
  }
  if (downKey) {
    keys.down = false;
    p2keys.down = false;
  }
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
  state.scorePlayer = 0;
  state.scoreCpu = 0;
  updateScores();
  hideOverlay();
  prepareServe(1);
}

function resetGame() {
  state.mode = STATE.READY;
  state.scorePlayer = 0;
  state.scoreCpu = 0;
  updateScores();
  player.y = H / 2 - PADDLE_H / 2;
  cpu.y = H / 2 - PADDLE_H / 2;
  ball.x = W / 2;
  ball.y = H / 2;
  ball.vx = 0;
  ball.vy = 0;
  ball.spin = 0;
  state.trail = [];
  showOverlay(
    "PONG",
    'Mouse or W / S / Arrow keys to move.<br>Space to start or pause.<br>Coop: pick "VS" mode — P1 uses W/S, P2 uses arrows or numpad.',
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

function prepareServe(direction) {
  state.serveTo = direction;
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
  const angle = (Math.random() * 0.6 - 0.3) * Math.PI; // -54°..+54°
  ball.vx = Math.cos(angle) * ball.speed * state.serveTo;
  ball.vy = Math.sin(angle) * ball.speed;
  state.mode = STATE.PLAYING;
}

function pointScored(side) {
  if (side === "player") {
    state.scorePlayer++;
    state.serveTo = -1; // loser serves: ball goes to CPU
  } else {
    state.scoreCpu++;
    state.serveTo = 1;
  }
  updateScores();

  if (state.scorePlayer >= WIN_SCORE || state.scoreCpu >= WIN_SCORE) {
    state.mode = STATE.GAME_OVER;
    ball.vx = 0;
    ball.vy = 0;
    ball.spin = 0;
    const won = state.scorePlayer >= WIN_SCORE;
    const coop = isCoop();
    if (won && !coop) recordWin(); // coop matches don't count as wins for cosmetics
    let extra = "";
    if (recentUnlocks.length) {
      extra = "<br>\u2728 New item unlocked: " + recentUnlocks.splice(0).map((i) => i.name).join(", ");
    }
    showOverlay(
      coop ? (won ? "PLAYER 1 WINS!" : "PLAYER 2 WINS!") : won ? "YOU WIN!" : "CPU WINS",
      `Final score ${state.scorePlayer} – ${state.scoreCpu}${extra}`,
      "Play again"
    );
  } else {
    prepareServe(state.serveTo);
  }
}

function updateScores() {
  scorePlayerEl.textContent = state.scorePlayer;
  scoreCpuEl.textContent = state.scoreCpu;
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
function updatePlayer(dt) {
  const speed = 7.5; // px per frame at 60fps
  player.prevY = player.y;
  if (keys.up) {
    player.y -= speed * dt;
    player.vy = -speed;
  } else if (keys.down) {
    player.y += speed * dt;
    player.vy = speed;
  } else if (mouseX !== null) {
    player.targetY = mouseX - PADDLE_H / 2;
    player.y += (player.targetY - player.y) * Math.min(1, 0.35 * dt);
    player.vy = (player.targetY - player.y) * 0.35;
  } else {
    player.vy *= Math.pow(0.9, dt);
  }
  player.y = Math.max(0, Math.min(H - PADDLE_H, player.y));
}

// Coop: the right paddle is driven by a second human (arrow keys / numpad).
// Same feel as updatePlayer.
function updateP2(dt) {
  const speed = 7.5; // px per frame at 60fps
  cpu.prevY = cpu.y;
  if (p2keys.up) {
    cpu.y -= speed * dt;
    cpu.vy = -speed;
  } else if (p2keys.down) {
    cpu.y += speed * dt;
    cpu.vy = speed;
  } else {
    cpu.vy *= Math.pow(0.9, dt);
  }
  cpu.y = Math.max(0, Math.min(H - PADDLE_H, cpu.y));
}

function updateCpu(dt) {
  if (isCoop()) {
    updateP2(dt);
    return;
  }
  // Late reaction: right after the player's hit the CPU simply stays put,
  // longer on easy. Then it starts tracking the ball.
  if (cpu.reactTimer > 0) {
    cpu.reactTimer -= dt;
    cpu.vy = 0;
    return;
  }

  const preset = DIFFICULTIES[currentDifficulty.value];

  // Presets with returnToCenter: false ("Easy"/"Medium"): no drift back to
  // center. While the ball is moving away the CPU stays put; it only starts
  // moving after the player's hit, once the reaction delay is over.
  if (!preset.returnToCenter && ball.vx <= 0) {
    cpu.vy = 0;
    return;
  }

  // Presets with returnToCenter: true ("Medium"/"Hard"): track the ball when
  // it's coming toward the CPU, otherwise drift back to center.
  let target = H / 2 - PADDLE_H / 2;
  if (ball.vx > 0) {
    const aimY = ball.y + cpu.error * PADDLE_H;
    target = aimY - PADDLE_H / 2;
  }
  const diff = target - cpu.y;
  const maxStep = cpu.speed * dt;
  if (Math.abs(diff) > 4) {
    const step = Math.max(-maxStep, Math.min(maxStep, diff * 0.15 * dt + Math.sign(diff) * 0.4 * dt));
    cpu.y += Math.max(-maxStep, Math.min(maxStep, step));
    cpu.vy = Math.max(-maxStep, Math.min(maxStep, step));
  } else {
    cpu.vy *= 0.8;
  }
  cpu.y = Math.max(0, Math.min(H - PADDLE_H, cpu.y));
}

function paddleHit(paddle, isPlayer) {
  // Relative position: -1 (hit top) .. +1 (hit bottom)
  const rel = (ball.y - (paddle.y + PADDLE_H / 2)) / (PADDLE_H / 2 + BALL_R);
  const clamped = Math.max(-1, Math.min(1, rel));
  const maxAngle = (50 * Math.PI) / 180;
  const angle = clamped * maxAngle;

  ball.speed = Math.min(ball.maxSpeed, ball.speed + ball.speedUp);
  const direction = isPlayer ? 1 : -1;
  ball.vx = Math.cos(angle) * ball.speed * direction;
  ball.vy = Math.sin(angle) * ball.speed;

  // Paddle momentum: a moving paddle pushes the ball a bit in the direction
  // it was traveling. The punch is capped (maxPunch) and the total speed is
  // clamped to maxSpeed, so extreme paddle velocities cannot be abused.
  const punchV = clamp(
    paddleDeltaAtHit(isPlayer) * MOMENTUM.transfer,
    -MOMENTUM.maxPunch,
    MOMENTUM.maxPunch
  );
  ball.vy += punchV;
  ball.spin = punchV * MOMENTUM.spinFactor; // slight curve in flight
  const totalSpeed = Math.hypot(ball.vx, ball.vy);
  if (totalSpeed > ball.maxSpeed) {
    ball.vx *= ball.maxSpeed / totalSpeed;
    ball.vy *= ball.maxSpeed / totalSpeed;
    ball.spin *= 0.5;
  }
  state.rally++;

  if (isPlayer && !isCoop()) {
    const preset = DIFFICULTIES[currentDifficulty.value];
    // The CPU needs a moment before it starts tracking this return.
    cpu.reactTimer = preset.reactFrames;
    // Fresh aim error for the return.
    cpu.error = (Math.random() * 2 - 1) * preset.aimError;
    // Slight speed-up for long rallies to keep the match fair but tense.
    if (state.rally % 6 === 0) {
      cpu.speed = Math.min(preset.speedCap, cpu.speed + preset.ramp);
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

  // Walls
  if (ball.y - BALL_R < 0) {
    ball.y = BALL_R;
    ball.vy = Math.abs(ball.vy);
  } else if (ball.y + BALL_R > H) {
    ball.y = H - BALL_R;
    ball.vy = -Math.abs(ball.vy);
  }

  // Player paddle (left)
  if (
    ball.vx < 0 &&
    ball.x - BALL_R <= player.x + PADDLE_W &&
    ball.x - BALL_R >= player.x - 6 &&
    ball.y >= player.y - BALL_R &&
    ball.y <= player.y + PADDLE_H + BALL_R
  ) {
    ball.x = player.x + PADDLE_W + BALL_R;
    paddleHit(player, true);
  }

  // CPU paddle (right)
  if (
    ball.vx > 0 &&
    ball.x + BALL_R >= cpu.x &&
    ball.x + BALL_R <= cpu.x + PADDLE_W + 6 &&
    ball.y >= cpu.y - BALL_R &&
    ball.y <= cpu.y + PADDLE_H + BALL_R
  ) {
    ball.x = cpu.x - BALL_R;
    paddleHit(cpu, false);
  }

  // Scoring
  if (ball.x < -BALL_R * 2) pointScored("cpu");
  else if (ball.x > W + BALL_R * 2) pointScored("player");
}

// ---------- Themes ----------
// Themes style everything *around* the field (page background, surfaces,
// text, buttons, overlay). The field, paddles and ball keep their fixed
// colors in draw() — re-theming those is a separate task.
const THEMES = {
  midnight: { bg: "#0b0e14", surface: "#11151f", border: "#232a3a", text: "#e8ecf4", muted: "#8b94a8", accent: "#4cc9f0", btnText: "#04121a", overlay: "rgba(7, 9, 14, 0.72)" },
  classic:  { bg: "#f4f4f4", surface: "#ffffff", border: "#c9c9c9", text: "#161616", muted: "#6b6b6b", accent: "#111111", btnText: "#ffffff", overlay: "rgba(255, 255, 255, 0.78)" },
  ember:    { bg: "#170f0d", surface: "#221512", border: "#3d2a22", text: "#f6e9df", muted: "#b08e79", accent: "#ff7a3c", btnText: "#211007", overlay: "rgba(20, 12, 10, 0.75)" },
  ocean:    { bg: "#071018", surface: "#0d1a24", border: "#1e3446", text: "#d9edf5", muted: "#7fa3b5", accent: "#2dd4bf", btnText: "#04211c", overlay: "rgba(4, 14, 20, 0.78)" },
  gold:     { bg: "#111111", surface: "#222222", border: "#333333", text: "#fbdf56", muted: "#8888bb", accent: "#5555ff", btnText: "#111111", overlay: "rgba(10, 10, 10, 0.78)" },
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
  classic: { label: "Classic", color: "#e8ecf4", glow: "rgba(232, 236, 244, 0.30)" },
  neon: { label: "Neon", color: "#37ff8b", glow: "rgba(55, 255, 139, 0.45)" },
  ember: { label: "Ember", color: "#ff7a3c", glow: "rgba(255, 122, 60, 0.45)" },
  gold: { label: "Gold", color: "#ffd166", glow: "rgba(255, 209, 102, 0.50)" },
  violet: { label: "Violet", color: "#b18cff", glow: "rgba(177, 140, 255, 0.45)" },
  rose: { label: "Rose", color: "#ff5d8f", glow: "rgba(255, 93, 143, 0.45)" },
};
const FIELD_SKINS = {
  classic: { label: "Classic", bg: "#0d1119", net: "rgba(139, 148, 168, 0.35)" },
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
let paddleSelect, fieldSelect;
let populateCosmeticSelects = () => {};
let unlockToastEl = null;
let unlockToastTimer = null;
const recentUnlocks = []; // items unlocked during the current game over, merged into that overlay
const selectedPaddleSkin = () => PADDLE_SKINS[cosmetics.selected.paddle] || PADDLE_SKINS.classic;
const selectedFieldSkin = () => FIELD_SKINS[cosmetics.selected.field] || FIELD_SKINS.classic;
const bestDifficultyName = () =>
  progress.bestDifficulty >= 0 ? DIFFICULTY_NAMES[DIFFICULTY_ORDER[progress.bestDifficulty]] : "\u2014";

function loadCosmetics() {
  try {
    const raw = localStorage.getItem("pong.cosmetics.v1");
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
      "pong.cosmetics.v1",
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
  const diffIdx = DIFFICULTY_ORDER.indexOf(currentDifficulty.value);
  if (diffIdx > progress.bestDifficulty) progress.bestDifficulty = diffIdx;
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
  paddleSelect = document.createElement("select");
  paddleSelect.id = "paddle-skin";
  paddleSelect.className = "toolbar-select";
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
  toolbar.appendChild(paddleSelect);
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

  paddleSelect.addEventListener("change", () => {
    cosmetics.selected.paddle = paddleSelect.value;
    saveCosmetics();
    paddleSelect.blur(); // keep arrow keys free for the paddles
  });
  fieldSelect.addEventListener("change", () => {
    cosmetics.selected.field = fieldSelect.value;
    saveCosmetics();
    fieldSelect.blur();
  });
  populateCosmeticSelects = () => {
    renderSelect(paddleSelect, "paddle");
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

  // Center net
  ctx.strokeStyle = field.net;
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 12]);
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.stroke();
  ctx.setLineDash([]);

  // Midline circle accent
  ctx.strokeStyle = "rgba(76, 201, 240, 0.12)";
  ctx.beginPath();
  ctx.arc(W / 2, H / 2, 60, 0, Math.PI * 2);
  ctx.stroke();

  // Ball trail
  for (let i = 0; i < state.trail.length; i++) {
    const t = state.trail[i];
    const alpha = (i / state.trail.length) * 0.3;
    ctx.fillStyle = `rgba(76, 201, 240, ${alpha})`;
    ctx.beginPath();
    ctx.arc(t.x, t.y, BALL_R * (0.4 + 0.6 * (i / state.trail.length)), 0, Math.PI * 2);
    ctx.fill();
  }

  // Paddles (player uses the selected skin, CPU stays classic)
  const pSkin = selectedPaddleSkin();
  ctx.shadowColor = pSkin.glow;
  ctx.shadowBlur = 10;
  ctx.fillStyle = pSkin.color;
  ctx.fillRect(player.x, player.y, PADDLE_W, PADDLE_H);
  ctx.shadowColor = PADDLE_SKINS.classic.glow;
  ctx.fillStyle = PADDLE_SKINS.classic.color;
  ctx.fillRect(cpu.x, cpu.y, PADDLE_W, PADDLE_H);
  ctx.shadowBlur = 0;

  // Ball (skip while waiting for serve countdown)
  if (state.mode === STATE.PLAYING || state.mode === STATE.PAUSED) {
    ctx.fillStyle = "#4cc9f0";
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
  } else if (state.mode === STATE.SERVE) {
    // Blinking "get ready" ball
    if (Math.floor(state.serveTimer / 8) % 2 === 0) {
      ctx.fillStyle = "rgba(76, 201, 240, 0.6)";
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
    updatePlayer(dt);
    updateCpu(dt);
    state.serveTimer -= dt;
    if (state.serveTimer <= 0) launchBall();
  } else if (state.mode === STATE.PLAYING) {
    updatePlayer(dt);
    updateCpu(dt);
    updateBall(dt);

    state.trail.push({ x: ball.x, y: ball.y });
    if (state.trail.length > 14) state.trail.shift();
  }

  draw();
  requestAnimationFrame(frame);
}

// ---------- Difficulty & theme controls ----------
// Blur after a change so arrow keys go to the paddles, not back to the
// dropdown (a focused <select> would otherwise change the difficulty on ↑/↓).
difficultySelect.addEventListener("change", () => {
  applyDifficulty(difficultySelect.value);
  difficultySelect.blur();
});
themeSelect.addEventListener("change", () => {
  applyTheme(themeSelect.value);
  themeSelect.blur();
});

applyDifficulty("medium");
applyTheme("midnight");

loadCosmetics();
buildCosmeticsUI();

resetGame();
requestAnimationFrame(frame);
