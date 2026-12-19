// ASnake - browser reimplementation of the terminal game (github.com/HandyGold75/ASnake).
// See SKILL.md (this folder) for the gameplay spec; the root SKILL.md for site rules.
//
// Design: one serializable `state` + `tick(state)` so a future P2P multiplayer
// can drive the same core (host runs the loop, peers send a direction).
// Grid-based: exactly 1 logic step per tick (TPS), rendering on rAF.

(function () {
  // ---------- tunables (mirrors the Go defaults of game.NewGame) ----------
  var GRID_W = 80, GRID_H = 40;   // cells; 2:1 like the terminal (2 chars per cell)
  var TPS = 30;                    // base logic rate (the Go default); effectiveTps() may lift it (task 71)
  var CELL = 12;                   // canvas px per cell -> 960x480, crisp 2:1
  var PLUS_ONE_SECONDS = 1;        // the "+1" indicator lifetime (Go: PlusOneDelay = 1 s); converted to ticks per effective TPS
  var DEFAULTS = {
    speed: 5,          // snake steps per second (cells/s; task 71)
    spawnDelay: 5,     // seconds between pea spawns (Go: SpawnDelay x TPS ticks); float, 0.1-60
    spawnLimit: 4,     // max peas on the field at once (Go: PeaSpawnLimit)
    spawnCount: 2,     // peas present at start (Go: PeaStartCount)
    field: 80          // field width in cells; the height is always width / 2 (2:1)
  };
  // per-option clamps (task 70): the toolbar inputs, the change handler and the
  // localStorage load all enforce the same min/max
  var OPTION_MINMAX = {
    speed: [1, 100], spawnDelay: [0.1, 60], spawnLimit: [1, 1000],
    spawnCount: [1, 1000], field: [20, 1000]
  };
  var STORE_KEY = "hg75_asnake_settings";
  var SAVE_KEY = "hg75_asnake_save";
  var DIRS = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] };
  var DIR_ANTI = { up: "down", right: "left", down: "up", left: "right" };
  var OPTION_KEYS = ["speed", "spawnDelay", "spawnLimit", "spawnCount", "field"];

  // ---------- settings (persisted; speed/spawnDelay apply live, the rest at start) ----------
  function loadSettings() {
    var s = {
      speed: DEFAULTS.speed,
      spawnDelay: DEFAULTS.spawnDelay,
      spawnLimit: DEFAULTS.spawnLimit,
      spawnCount: DEFAULTS.spawnCount,
      field: DEFAULTS.field
    };
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        var p = JSON.parse(raw);
        OPTION_KEYS.forEach(function (k) {
          // the pea rate is a float (task 70); everything else is an integer
          var v = k === "spawnDelay" ? parseFloat(p[k]) : parseInt(p[k], 10);
          if (!isFinite(v)) return;
          if (k === "field") {
            v = Math.round(v / 4) * 4;   // keep the 2:1 height an integer (width / 2)
          }
          var mm = OPTION_MINMAX[k];     // clamp to the option's min/max (task 70)
          if (v < mm[0]) v = mm[0];
          else if (v > mm[1]) v = mm[1];
          s[k] = v;
        });
      }
    } catch (e) { /* private mode - defaults */ }
    return s;
  }

  function saveSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }

  var settings = loadSettings();

  // ---------- effective TPS (task 71) ----------
  // Movement is capped at one cell per tick (the cadence below uses `if`,
  // never two moves in one tick), so a slider value above the base TPS could
  // never be reached. Instead the logic rate follows the slider: effective
  // TPS = max(base TPS, speed). Every other cadence that is expressed in
  // seconds (pea cycle, +1 indicator) converts with the effective TPS, so
  // their wall-clock timing never shifts when the rate follows the speed.
  function effectiveTps() {
    return Math.max(TPS, Math.max(1, Math.round(settings.speed)));
  }
  function plusOneTicks() {
    return Math.max(1, Math.round(PLUS_ONE_SECONDS * effectiveTps()));
  }

  // the grid follows the field setting; applies the saved size on boot (task 63)
  function syncFieldSize() {
    var w = settings.field;
    if (w % 2) w--;              // even width -> integer 2:1 height
    var mm = OPTION_MINMAX.field; // the field bounds live with the other options (task 70)
    if (w < mm[0]) w = mm[0];
    else if (w > mm[1]) w = mm[1];
    GRID_W = w;
    GRID_H = w / 2;
  }
  syncFieldSize();

  // ---------- game state (serializable; the multiplayer-ready core) ----------
  var state;      // { phase, players, peas, plusOneTicks, tick, startTime, gameOverAt }
  var acc = 0;    // ms accumulator for the fixed-tick loop
  var localId = "0";

  function newPlayer(x, y) {
    return { crd: [x, y], dir: "right", curDir: "right", tail: [], isGameOver: false, moveAccum: 0 };
  }

  function freshState() {
    return {
      phase: "ready",            // ready | playing | paused | over
      players: {},               // id -> player (multiplayer: more than one)
      peas: [],                  // [[x,y], ...]
      plusOneTicks: 0,           // ticks left on the +1 indicator
      tick: 0,
      startTime: 0,              // ms (performance.now) when play began
      playMs: 0,                 // ms actually played (the timer; pauses don't count, task 68)
      gameOverAt: 0
    };
  }

  function resetGame() {
    state = freshState();
    state.players[localId] = newPlayer(Math.floor(GRID_W / 2), Math.floor(GRID_H / 2));
    state.startTime = performance.now();
    acc = 0;
    showOverlay("ready");
  }

  function startGame() {
    resetGame();
    state.phase = "playing";
    state.startTime = performance.now();
    var n = Math.max(1, settings.spawnCount); // 0 means "no start peas" (Go allows 0)
    for (var i = 0; i < n; i++) spawnPea();
    hideOverlay();
    clearSave(); // a new game replaces any saved one (task 64)
  }

  // ---------- grid helpers (walls are wrap points, not cells; body = snake occupancy) ----------
  function bodySet(p) {
    var set = {};
    set[p.crd[0] + "," + p.crd[1]] = true;
    for (var i = 0; i < p.tail.length; i++) {
      set[p.tail[i][0] + "," + p.tail[i][1]] = true;
    }
    return set;
  }

  function spawnPea() {
    // same shape as the Go SpawnPea: up to 100 random tries for an empty cell
    for (var i = 0; i < 100; i++) {
      var x = 1 + Math.floor(Math.random() * (GRID_W - 2));
      var y = 1 + Math.floor(Math.random() * (GRID_H - 2));
      var key = x + "," + y;
      var taken = false;
      for (var id in state.players) {
        if (bodySet(state.players[id])[key]) { taken = true; break; }
      }
      if (taken) continue;
      for (var j = 0; j < state.peas.length; j++) {
        if (state.peas[j][0] === x && state.peas[j][1] === y) { taken = true; break; }
      }
      if (taken) continue;
      state.peas.push([x, y]);
      return;
    }
  }

  // one logic step for one player; mirrors game.UpdatePlayer from the Go version
  function updatePlayer(id) {
    var p = state.players[id];
    if (p.isGameOver) return;

    // collision set = the OLD body (head + tail). Go parity: the check reads
    // the screen before the tail tip is vacated, so moving onto the cell the
    // tail is about to leave also kills.
    var old = [p.crd[0], p.crd[1]];
    var body = {};
    body[old[0] + "," + old[1]] = true;
    for (var i = 0; i < p.tail.length; i++) {
      body[p.tail[i][0] + "," + p.tail[i][1]] = true;
    }

    var d = DIRS[p.dir];
    p.crd[0] += d[0];
    p.crd[1] += d[1];
    p.curDir = p.dir;

    // wrap through the walls (Go parity: moving onto a wall cell teleports
    // one cell inside the opposite edge - x<=0 -> CurX-1, x>=CurX -> 1)
    if (p.crd[0] <= 0) p.crd[0] = GRID_W - 2;
    else if (p.crd[0] >= GRID_W - 1) p.crd[0] = 1;
    if (p.crd[1] <= 0) p.crd[1] = GRID_H - 2;
    else if (p.crd[1] >= GRID_H - 1) p.crd[1] = 1;

    var atHead = p.crd[0] + "," + p.crd[1];

    if (body[atHead]) {                    // hit own body -> game over (head stays put)
      p.crd = old;
      p.isGameOver = true;
      state.gameOverAt = performance.now();
      if (id === localId) state.phase = "over";
      showOverlay("over");
      return;
    }

    var ate = false;
    for (var i = state.peas.length - 1; i >= 0; i--) {
      if (state.peas[i][0] === p.crd[0] && state.peas[i][1] === p.crd[1]) {
        state.peas.splice(i, 1);
        ate = true;
        break;
      }
    }

    if (ate) {
      p.tail.push(old);                    // grow by exactly one cell
      state.plusOneTicks = plusOneTicks();
    } else if (p.tail.length > 0) {
      p.tail.push(old);                    // slide the tail
      p.tail.shift();
    }
  }

  function tick() {
    state.tick++;

    // Go parity: the +1 decay check runs at the top of the loop, so it keeps
    // ticking even after game over; movement and the pea cycle stop.
    if (state.plusOneTicks > 0) state.plusOneTicks--;

    if (state.phase === "over") return;

    // player movement cadence (task 71): a fractional ticks-per-cell rate,
    // exactly speed cells/s in the average - no more round(TPS/speed) snapping.
    // Each tick deposits one "tick of movement"; a move is made (at most one
    // per tick, by design) whenever the deposit covers a cell. The remainder
    // keeps the average exact and the error under one tick.
    var moveEvery = effectiveTps() / Math.max(1, settings.speed);
    for (var id in state.players) {
      var pl = state.players[id];
      pl.moveAccum = (pl.moveAccum || 0) + 1;
      if (pl.moveAccum >= moveEvery) {
        pl.moveAccum -= moveEvery;
        updatePlayer(id);
      }
    }

    // pea cycle: every max(1, spawnDelay * effectiveTps) ticks (Go: updateFramePea)
    if (settings.spawnDelay > 0) {
      var framePea = Math.max(1, settings.spawnDelay * effectiveTps());
      if (state.tick % framePea === 0) {
        // prune peas that are no longer on the grid (eaten)
        for (var k = state.peas.length - 1; k >= 0; k--) {
          var pc = state.peas[k];
          var gone = false;
          for (var pid in state.players) {
            if (bodySet(state.players[pid])[pc[0] + "," + pc[1]]) { gone = true; break; }
          }
          if (gone) state.peas.splice(k, 1);
        }
        if (state.peas.length < settings.spawnLimit) spawnPea();
      }
    }
  }

  // ---------- input (Go key binds: WASD / HJKL / arrows; P/Esc pause; Q -> R restart) ----------
  var KEY_DIRS = {
    KeyW: "up", KeyD: "right", KeyS: "down", KeyA: "left",
    KeyK: "up", KeyL: "right", KeyJ: "down", KeyH: "left",
    ArrowUp: "up", ArrowRight: "right", ArrowDown: "down", ArrowLeft: "left"
  };

  function handleDir(dir) {
    var p = state.players[localId];
    if (!p || p.isGameOver || state.phase !== "playing") return;
    // cannot 180-deg reverse in one tick (Go parity: compared to curDir, the
    // last actually moved direction); a length-1 snake can still turn around
    if (p.tail.length > 0 && dir === DIR_ANTI[p.curDir]) return;
    p.dir = dir;
  }

  function togglePause() {
    if (state.phase === "playing") {
      state.phase = "paused";
      saveState(); // a paused game is restored after a tab close / reload (task 64)
      showOverlay("paused");
    } else if (state.phase === "paused") {
      state.phase = "playing";
      acc = 0; // no catch-up burst after the pause
      hideOverlay();
    }
  }

  // ---------- automatic save (task 64): one slot, written on every pause and
  // every ~15 s while playing; leaving the tab mirrors it; a new game or a game
  // over clears it; restoring consumes it ----------
  function saveState() {
    if (state.phase !== "playing" && state.phase !== "paused") return;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        tick: state.tick,
        plusOneTicks: state.plusOneTicks,
        peas: state.peas,
        players: state.players,
        playMs: state.playMs
      }));
    } catch (e) { /* private mode - ignore */ }
  }

  function clearSave() {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ }
  }

  // rehydrate a saved pause; returns true when there was something to restore
  function restoreState() {
    try {
      var raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return false;
      var s = JSON.parse(raw);
      if (!s || !s.players || !s.peas || typeof s.tick !== "number" ||
          (s.players["0"] || {}).crd === undefined) { clearSave(); return false; }
      clearSave(); // the restore consumes the save; the pause will re-save it
      state = {
        phase: "paused",
        players: s.players,
        peas: s.peas,
        plusOneTicks: s.plusOneTicks || 0,
        tick: s.tick,
        startTime: performance.now(),
        playMs: Math.max(0, s.playMs || 0),
        gameOverAt: 0
      };
      // drop anything that fell off a shrunken field
      state.peas = state.peas.filter(function (c) { return c[0] < GRID_W - 1 && c[1] < GRID_H - 1; });
      for (var id in state.players) {
        var p = state.players[id];
        if (p.crd[0] > GRID_W - 2) p.crd[0] = Math.floor(GRID_W / 2);
        if (p.crd[1] > GRID_H - 2) p.crd[1] = Math.floor(GRID_H / 2);
        while (p.tail.length && (p.tail[0][0] >= GRID_W - 1 || p.tail[0][1] >= GRID_H - 1)) p.tail.shift();
      }
      acc = 0;
      lastTime = performance.now();
      showOverlay("paused");
      return true;
    } catch (e) { clearSave(); return false; }
  }

  // ---------- overlay ----------
  var el = {};

  function showOverlay(kind) {
    var title = el["overlay-title"], text = el["overlay-text"], btn = el["start-btn"];
    if (kind === "ready") {
      title.textContent = "ASNAKE";
      text.innerHTML = "Eat the peas, wrap through the walls,<br>and don't hit your own tail.";
      btn.textContent = "Start";
    } else if (kind === "paused") {
      title.textContent = "PAUSED";
      text.innerHTML = "Press P or Esc to resume.";
      btn.textContent = "Resume";
    } else if (kind === "over") {
      title.textContent = "GAME OVER";
      var p = state.players[localId];
      // the length includes the head (+1 over the tail, task 88)
      text.innerHTML = "Length " + (p.tail.length + 1) + " &nbsp;-&nbsp; " + fmtTime(state.playMs) +
        "<br>Press Enter or R for a new game.";
      btn.textContent = "Play again";
    }
    btn.onclick = function () {
      if (kind === "paused") togglePause();
      else startGame();
    };
    el.overlay.classList.remove("hidden");
    btn.focus({ preventScroll: true });
  }

  function hideOverlay() {
    el.overlay.classList.add("hidden");
  }

  // ---------- stats bar (mirror of the Go stats bar: Time Length Size FPS TPS;
  // Length = tail + head, i.e. the peas eaten + 1, task 88) ----------
  function fmtTime(ms) {
    var t = Math.max(0, ms);
    function z(n) { return (n < 10 ? "0" : "") + n; }
    var h = Math.floor(t / 3600000);
    var m = Math.floor(t / 60000) % 60;
    var s = Math.floor(t / 1000) % 60;
    var mm = Math.floor(t) % 1000;
    return z(h) + ":" + z(m) + ":" + z(s) + "." + (mm < 100 ? "0" : "") + (mm < 10 ? "0" : "") + mm;
  }

  // FPS and TPS are both measured: frames redrawn / ticks run over one
  // rolling ~250 ms window (task 65) - not the target constants.
  var STAT_WINDOW_MS = 250;
  var statWindow = 0, fpsFrames = 0, fpsShown = 0, tpsTicks = 0, tpsShown = 0, lastStats = 0;
  // the TPS readout turns red below the effective target - 1 (task 72):
  // with a target of 30 the text is red at 28 or lower, but not at 29
  function tpsWarnBelow() { return effectiveTps() - 1; }

  function updateStats(now) {
    var recalced = false;
    if (now - statWindow > STAT_WINDOW_MS) {
      fpsShown = statWindow > 0 ? Math.round(fpsFrames * 1000 / (now - statWindow)) : 0;
      tpsShown = statWindow > 0 ? Math.round(tpsTicks * 1000 / (now - statWindow)) : 0;
      statWindow = now;
      fpsFrames = 0;
      tpsTicks = 0;
      recalced = true;
    }
    if (state.phase === "ready") {
      el.statsbar.classList.add("hidden");
      return;
    }
    el.statsbar.classList.remove("hidden");

    var p = state.players[localId];
    if (recalced) {
      // refreshed exactly when the measurement window recalculates them
      el.statLength.textContent = p.tail.length + 1; // length = tail + head (task 88)
      // the actual field size: the playable area inside the 1-cell border
      // (a field setting of 20 snaps to a 20x10 grid, whose field is 18x8)
      el.statSize.textContent = (GRID_W - 2) + "x" + (GRID_H - 2);
      el.statFps.textContent = fpsShown;
      el.statTps.textContent = tpsShown;
      el.statTps.classList[tpsShown < tpsWarnBelow() ? "add" : "remove"]("tps-warn"); // red when lagging (task 72)
    }
    if (now - lastStats < 100) return; // the time text is the only per-frame stat left
    lastStats = now;
    el.statTime.textContent = fmtTime(state.playMs); // pause time never counts (task 68)
  }

  // ---------- rendering (canvas, one square per cell) ----------
  var canvas, ctx;

  function render() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // faint grid
    ctx.strokeStyle = "rgba(255,255,255,0.045)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var x = 1; x < GRID_W; x++) {
      ctx.moveTo(x * CELL + 0.5, 0);
      ctx.lineTo(x * CELL + 0.5, canvas.height);
    }
    for (var y = 1; y < GRID_H; y++) {
      ctx.moveTo(0, y * CELL + 0.5);
      ctx.lineTo(canvas.width, y * CELL + 0.5);
    }
    ctx.stroke();

    // border wall (1 cell; the Go walls are black blocks)
    ctx.fillStyle = "#30303a";
    ctx.fillRect(0, 0, canvas.width, CELL);
    ctx.fillRect(0, canvas.height - CELL, canvas.width, CELL);
    ctx.fillRect(0, 0, CELL, canvas.height);
    ctx.fillRect(canvas.width - CELL, 0, CELL, canvas.height);

    // peas (yellow, Go ObjPea)
    ctx.fillStyle = "#fbdf56";
    for (var i = 0; i < state.peas.length; i++) {
      ctx.fillRect(state.peas[i][0] * CELL + 2, state.peas[i][1] * CELL + 2, CELL - 4, CELL - 4);
    }

    // snakes (white, Go ObjPlayer) - all players; the local head gets the accent
    for (var id in state.players) {
      var p = state.players[id];
      for (var t = 0; t < p.tail.length; t++) {
        ctx.fillStyle = id === localId ? "#e8ecf4" : "#9aa7bd";
        ctx.fillRect(p.tail[t][0] * CELL + 2, p.tail[t][1] * CELL + 2, CELL - 4, CELL - 4);
      }
      ctx.fillStyle = id === localId ? "#ffffff" : "#c3cede";
      ctx.fillRect(p.crd[0] * CELL + 1, p.crd[1] * CELL + 1, CELL - 2, CELL - 2); // head
    }

    // +1 indicator (green, Go ObjPlusOne) - like the original, one cell in
    // from the top-left corner (the Go font renders "+" at (2,2) and "1" at
    // (8,2); web equivalent: the corner cell area)
    if (state.plusOneTicks > 0) {
      ctx.fillStyle = "#3ddc84";
      ctx.font = "600 18px Hack, monospace";
      ctx.fillText("+1", CELL + 2, 2 * CELL - 2);
    }
  }

  // ---------- main loop: fixed-tick logic (TPS) + rAF rendering ----------
  var lastTime = 0, lastAutosave = 0;
  function frame(now) {
    fpsFrames++;

    // automatic save: every ~15 s while playing (task 64); the pagehide /
    // visibilitychange handlers mirror it when the tab is hidden or closed
    if (state.phase === "playing" && now - lastAutosave >= 15000) {
      lastAutosave = now;
      saveState();
    }

    var ticksThisFrame = 0;
    if (state.phase === "playing" || state.phase === "over") {
      var tickMs = 1000 / effectiveTps();
      var dt = now - lastTime;
      if (acc + dt > tickMs * 8) dt = tickMs * 8; // clamp tab-switch spikes
      acc += dt;
      if (state.phase === "playing") state.playMs += dt; // the timer pauses with the game (task 68)
      while (acc >= tickMs && (state.phase === "playing" || state.phase === "over")) {
        acc -= tickMs;
        tick(); // over-phase ticks are no-ops except the +1 decay (Go parity)
        ticksThisFrame++;
      }
    }
    lastTime = now;
    tpsTicks += ticksThisFrame;

    render();
    updateStats(now);
    requestAnimationFrame(frame);
  }

  // ---------- settings form (live where sensible) ----------
  function wireForm() {
    OPTION_KEYS.forEach(function (k) {
      el["set-" + k].value = settings[k];
      el["set-" + k].addEventListener("change", function () {
        var mm = OPTION_MINMAX[k];
        var v = k === "spawnDelay" ? parseFloat(this.value) : parseInt(this.value, 10);
        if (k === "field") {
          if (!isFinite(v)) v = DEFAULTS.field;
          v = Math.round(v / 4) * 4;   // steps of 4 keep the 2:1 height tidy
          if (v < mm[0]) v = mm[0];
          else if (v > mm[1]) v = mm[1];
          this.value = v;
          settings.field = v;
          // the field takes effect at the next start; the canvas follows
          // immediately while on the ready screen (task 63)
          syncFieldSize();
          if (canvas) { canvas.width = GRID_W * CELL; canvas.height = GRID_H * CELL; }
          saveSettings();
          return;
        }
        if (!isFinite(v)) v = DEFAULTS[k];
        if (v < mm[0]) v = mm[0];
        else if (v > mm[1]) v = mm[1];
        if (k === "spawnDelay") v = Math.round(v * 10) / 10;   // float, 1 decimal (task 70)
        settings[k] = v;
        this.value = v;
        saveSettings();
        // speed & spawn delay take effect on the very next tick (live);
        // spawn limit is enforced from the next spawn onward;
        // spawn count applies at the next start
      });
    });
  }

  // ---------- init ----------
  document.addEventListener("DOMContentLoaded", function () {
    canvas = document.getElementById("game");
    ctx = canvas.getContext("2d");
    canvas.width = GRID_W * CELL;
    canvas.height = GRID_H * CELL;

    el.overlay = document.getElementById("overlay");
    el["overlay-title"] = document.getElementById("overlay-title");
    el["overlay-text"] = document.getElementById("overlay-text");
    el["start-btn"] = document.getElementById("start-btn");
    el.statsbar = document.getElementById("statsbar");
    el.statTime = document.getElementById("stat-time");
    el.statLength = document.getElementById("stat-length");
    el.statSize = document.getElementById("stat-size");
    el.statFps = document.getElementById("stat-fps");
    el.statTps = document.getElementById("stat-tps");
    el["set-speed"] = document.getElementById("set-speed");
    el["set-spawnDelay"] = document.getElementById("set-spawn-delay");
    el["set-spawnLimit"] = document.getElementById("set-spawn-limit");
    el["set-spawnCount"] = document.getElementById("set-spawn-count");
    el["set-field"] = document.getElementById("set-field");

    wireForm();
    if (!restoreState()) resetGame(); // resume a saved pause, else a fresh game

    canvas.addEventListener("click", function () {
      if (state.phase === "playing") togglePause();
    });

    document.addEventListener("keydown", function (e) {
      // don't scroll the page while driving the snake
      if (KEY_DIRS[e.code] || e.code === "Space" || e.code === "Enter") e.preventDefault();

      if (KEY_DIRS[e.code]) {
        handleDir(KEY_DIRS[e.code]);
        return;
      }
      if (e.code === "Enter" || e.code === "Space") {
        if (state.phase === "ready" || state.phase === "over") startGame();
        else if (state.phase === "playing" || state.phase === "paused") togglePause();
        return;
      }
      if (e.code === "KeyP" || e.code === "Escape") {
        if (state.phase === "playing" || state.phase === "paused") togglePause();
        return;
      }
      if (e.code === "KeyR") {
        startGame();
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) saveState();               // leaving the tab (task 64)
      else if (state.phase === "playing") acc = 0;    // no catch-up burst
    });
    window.addEventListener("pagehide", function () { saveState(); });
    window.addEventListener("beforeunload", function () { saveState(); });

    lastTime = performance.now();
    requestAnimationFrame(frame);
  });

  // dev/testing hook: inspect the live state without touching the game logic.
  // `state` is the live (mutable) object - the future P2P module will reuse
  // it as the wire state. See SKILL.md §6.
  window.__asnake = {
    state: function () { return state; },
    settings: function () { return settings; },
    start: startGame,
    pause: togglePause,
    save: saveState,
    clearSave: clearSave,
    restore: function () { return restoreState(); }
  };
})();
