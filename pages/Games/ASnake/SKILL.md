# ASnake — SKILL.md

How to work on the ASnake game page (`pages/Games/ASnake/`). Plain
HTML/CSS/JS — no frameworks, no build step, no dependencies (site-wide rule,
root `SKILL.md` §0).

**Status:** implemented (task 59). `ASnake.html` is the game page,
`game.js` the game (one IIFE), `style.css` the scoped styles, and
`asnake-test.js` a deterministic node test harness (`node asnake-test.js`).
Multiplayer is not implemented yet — the core stays network-ready for a
later P2P module (plan in §7). Keep this file in sync as the game changes.

## Before you work on a task

**Mark the task as *in progress* first** (in the task tracker) before
starting on it, and leave it in progress until it's done or handed off.

## 1. What the game is

A reimplementation of the terminal game **ASnake**
(https://github.com/HandyGold75/ASnake, Go + ANSI escapes) as a browser
game. The original renders a cell grid of characters (`██` blocks, 2 chars
per cell wide); the web version renders the same grid on a canvas, 1 cell per square,
on a **square** field (`width = height` — the terminal's 2:1 aspect was
dropped in task 97).

**Gameplay (keep parity with the original):**
- One snake (single player for now). The head starts in the center, moving
  right. The snake has no initial tail.
- Eating a **pea** (yellow) grows the tail by 1 cell and lights the **+1**
  indicator (green, rendered as a 5×7 block font at cell (2,2) and (8,2) in
  the original; the web version shows a small "+1" text instead, one cell in
  from the top-left corner). The indicator turns off again after 1 s
  (`PlusOneDelay` × TPS ticks) — and, like the original, keeps decaying even
  after game over, since the Go check runs at the top of the loop.
- The snake **wraps** through the walls (left edge → right edge, etc.); the
  border is a 1-cell wall (black `██`).
- **Game over** when the head's next cell is already occupied by the snake
  (its own tail — the walls never kill, they're wrap points).
- **Pea spawning:** at start, `Spawn Count` peas appear. Afterwards, every
  `Spawn Delay` × TPS ticks: remove peas that are no longer on the grid
  (eaten), then spawn one new pea in a random empty cell (up to 100 tries)
  if the total is below `Spawn Limit`.
- **Movement cadence (task 71):** a fractional accumulator — exactly `Speed`
  cells/sec in the average. Each tick deposits one "tick of movement"; a move
  (at most one per tick, by design) fires when the deposit covers a cell, and
  `moveAccum` carries the fractional remainder. The old `round(TPS/Speed)`
  snapping is gone (the 20 → 15/s, 21 → 30/s cliff no longer exists), and the
  effective TPS follows the slider (see §4) so speeds above the base are
  actually reachable.

**Options the user can change (must exist in the UI, per task 59):**
| Option | Default (Go menu) | Meaning |
|---|---|---|
| Speed (PlayerSpeed) | 5 | snake cells per second (linear, 1–100; task 71) |
| Spawn Delay | 5 | seconds between pea spawns (×TPS ticks) |
| Spawn Limit | 3 (Go menu; 4 in NewGame) | max peas on the field at once |
| Start peas | (3, fixed) | peas present at start — a fixed constant `START_PEAS 3`, not a user option (the option was removed in task 95) |
| TPS | 30 | base internal logic ticks per second (the Go default; the effective rate follows the speed slider — task 71) |
| FPS | 60 | render rate (or lock render to TPS) |
| Field size | 40 | field size in cells (10–1000, no snapping); the field is **square** — width and height both equal the size, which is the **playable** area; the 1-cell border wall is outside it and does not count (task 97) |

**Multiplayer** is deliberately *not* implemented yet (plan in §7). The
original is server-authoritative over TCP pools (see §3); the web version
will later do it **peer-to-peer** — so the game core must stay network-
ready: single `tick()` step function, serializable state, no global
mutable mess.

## 2. Controls (target, from the original key binds)

- **Move:** `W/A/S/D`, `H/J/K/L`, Arrow keys — any of them sets the
  direction; you cannot 180°-reverse in one tick (check `CurDir`).
- **Pause / resume:** `P` or `ESC` (singleplayer only; shows "Paused").
- **Quit / restart:** `Q` (original) → web version: restart control (R).
- Directions queue: the original applies the new `Dir` immediately to the
  next tick; one change per tick is the effective feel (a second keypress in
  the same tick overwrites before the tick runs — that's how quick U-turns
  work in the original too: `Dir` changes, but `CurDir` only updates per
  tick, so a second keypress can't reverse the *last moved* direction).

## 3. Original architecture (reference, do not copy structure)

`main.go` — CLI: `-server`, `-ip`, `-port`, `-max-clients`; TUI main menu
with the options above (SinglePlayer: Start, Low Performance (lock FPS to
TPS), Target TPS 30, Target FPS 60, Player Speed 5, Spawn Delay 5, Spawn
Limit 3, Spawn Count 1; MultiPlayer: IP + Port connect).

`game/game.go` — `Game` { `Config`, `State{Players map, PeaCrds,
PlusOneActive, TpsTracker}`, `Screen` }. Single loop `loopSingle(i)`:
- `i % max(1, TPS/PlayerSpeed) == 0` → `UpdatePlayer` (move, wrap, eat/
  grow, game-over check),
- `i % max(1, SpawnDelay*TPS) == 0` → prune dead peas, spawn if below limit,
- `PlusOneActive && i % max(1, PlusOneDelay*TPS) == 0` → clear +1.
`UpdatePlayer`: move head by `Dir`, wrap `<=0 → CurX-1`, `>=CurX → 1`
(same for Y), then read the cell: player → game over (head snaps back);
pea → eat (delete pea, append old head to tail, +1 active); else → move tail
(append old head, remove first, clear that cell).

`screen/screen.go` — 2-D grid of `uint8` objects (0 empty, 1 wall, 2 plus
one, 3 warning, 4 pea, 5 player) rendered as ANSI; 5×7 ASCII font table for
strings ("Game Over", "+1", "Paused").

`server/server.go` — TCP, line protocol (`Join`/`Accept`/`waiting`), pools
of up to N clients (default 4); forced 50×50 grid; per-pool config:
`SpawnDelay = max(1, 5-N)`, `SpawnLimit = 4N`, `SpawnCount = 2N`; 1-min
queue (or 2 players) before start; server broadcasts full `GameState` JSON
on each change; clients render state, send `dir\n`.

## 4. Web implementation (as built; the task-59 shape)

- **Files:** `ASnake.html` (entry, site skeleton + nav), `game.js` (all
  game logic, one IIFE), `style.css` (scoped to `.asnake-wrap`),
  `asnake-test.js` (node test harness, not shipped logic). No other files.
- **Grid:** adjustable via the toolbar *Field size* control (task 63, made
  square in task 97): a single value = the playable cell count of width **and**
  height (the field is 1:1, no snapping to intervals), 10–1000; default `40`
  at 12 px/cell (the grid is field + the 1-cell wall → 42×42, a 504×504
  canvas). The field size is the **playable** area — the 1-cell border wall is
  outside the field and does not count for it (Go parity: `Screen.CurX/CurY`
  is the playable area, the walls sit beyond it).
- **Theme:** the site's default color scheme (root `SKILL.md` §4.7; APong's
  gold is the reference) — `#111` bg, `#222` panels, `#55f` accent,
  `#fbdf56` peas/headings AND the stats-bar & toolbar value text (APong's `--text`; no mint light-blue), `#88b` muted, white snake, green `+1`.
- **State object** (serializable, network-ready): `state` = `{ phase,
  players: {id -> {crd, dir, curDir, tail, isGameOver, moveAccum}}, peas: [[x,y]...],
  plusOneTicks, tick, startTime, playMs, gameOverAt }`; settings persist to
  `localStorage["hg75_asnake_settings"]`; the automatic save (task 64) uses
  `localStorage["hg75_asnake_save"]`. `playMs` is the played-time counter
  (the Time stat and the game-over line both read it; it never advances
  while paused — task 68). Inspect via the `window.__asnake` dev hook.
- **Loop:** base TPS 30 via `requestAnimationFrame` + accumulator, clamped
  to 8 ticks on tab switches; logic steps are exactly 1 tick — no dt-scaled
  physics, the game is grid-based. **Effective TPS (task 71):**
  `effectiveTps() = max(30, speed)` — movement is capped at one cell per
  tick, so the logic rate *follows the speed slider* whenever it would
  otherwise cap the snake. Every second-based cadence converts with the
  effective rate (pea cycle `spawnDelay × effectiveTps`, `+1` =
  `round(1 s × effectiveTps)`) so their wall-clock timing never shifts. The
  loop's tick interval and the measured-TPS stat (and its red-warn threshold,
  task 72) all use the effective rate — a speed-35 game ticks at 35 and reads
  ~35.
- **Rendering:** one canvas, full redraw each frame (grid is small, cheap).
- **Game-over freeze:** on `phase === "over"` the loop keeps ticking (the
  `+1` still decays, Go parity) but movement and the pea cycle stop —
  the world is frozen behind the overlay.
- **Save state (automatic, task 64):** one slot, no user controls — written
  on every pause, every ~15 s while playing, and when the tab is hidden or
  closed (`visibilitychange`/`pagehide`/`beforeunload`); cleared on a new
  game or game over; on page load a saved game is restored straight into the
  paused state (snake, tail, peas, tick count and the played-time all as they
  were). A restore first validates and clamps the state to the current field
  size (out-of-bounds peas/tail cells are dropped, a head off a shrunken field
  is centered).
- **Options UI:** toolbar (like APong): Speed, Spawn Delay ("pea rate"),
  Spawn Limit ("pea cap"), Field size — speed & spawn delay apply live, limit
  from the next spawn, field size at the next start (the canvas resizes
  immediately while on the ready screen); the starting pea count is a fixed
  constant (`START_PEAS 3`), not an option (removed in task 95). Persisted to
  `localStorage["hg75_asnake_settings"]` (site `hg75_` prefix). Every value is
  clamped to its option bounds (task 70): Speed 1–100, Pea rate a **float**
  0.1–60, Pea cap 1–1000, Field size 10–1000 — enforced by the inputs, the
  change handler and the load (stored values are clamped too; the pea rate
  keeps one decimal).
- **Stats bar:** mirror of the original: `Time  Length  Size  FPS  TPS` as a
  thin bar above the canvas. `Length` = tail + head (the peas eaten + 1,
  task 88); `Size` = the playable area in `WxH` (the 1-cell border excluded —
  a field size of 80 reads `80x80`, the default 40 reads `40x40`). Both FPS and TPS are
  **measured** (frames redrawn / ticks run in a rolling 250 ms window,
  task 65) — the TPS slot used to just print the constant 30 (it now
  measures the *effective* rate, which can exceed 30). The TPS value turns
  red (`#ff5c5c`, `.tps-warn`) while the measured rate is below the effective
  target − 1 — with a target of 30, red at 28 or lower, but not at 29
  (task 72). DOM writes follow the data: the recalculated values (and
  Peas/Size) refresh exactly
  when the 250 ms window recalculates; Time is the only stat written on its
  own throttle (every 100 ms).
- **Multiplayer (later, P2P):** a future module owns the transport
  (WebRTC data channels, host-authoritative like the Go server: host runs
  the loop, peers send `{dir}`). `game.js` already reads
  `state.players[id]` for the local player id (`localId = "0"`) and renders
  every player (non-local snakes in gray) — never hardcode a single
  player; keep `tick()` pure w.r.t. `state` + `settings`. Full plan in §7.

## 5. Tunables

All in `game.js` top (constants): base `TPS 30` (the *effective* rate is
`max(30, speed)`, see §4), `FPS 60`, `PLAYER_SPEED 5` (cells/sec),
`SPAWN_DELAY 5`, `SPAWN_LIMIT 4`, and a fixed `START_PEAS 3` (the `Spawn
Count` option was removed in task 95), plus `OPTION_MINMAX` — the per-option
min/max (task 70): Speed 1–100, spawnDelay a float 0.1–60, spawnLimit 1–1000,
field 10–1000. The field entry also drives `syncFieldSize` (default 40; the
field is square, width = height, and is the playable area — the grid is
field + 2, task 97 — see §4).

## 6. Run / verify

- Serve the site root: `cd ~/HandyGold75.github.io && python3 -m http.server
  8931`, open `pages/Games/ASnake/ASnake.html`.
- Syntax check: `node --check game.js`.
- Parity checks vs the original: wrap at all 4 walls; no 180° reverse in
  one tick; growth = exactly +1 cell per pea; +1 indicator ~1 s; pea count
  never exceeds Spawn Limit; game over only on own body.
- Field & save state: the harness also covers the adjustable field (input
  snap, canvas resize, new center, spawn bounds) and the save slot (pause →
  saved, new game → cleared, restore → paused rehydrate, timer frozen while
  paused).
- **No time-sensitive verification:** do not verify by "do X, wait N s,
  check again" — processing power makes real time between actions
  unreliable (a 5 s sleep can take several minutes of wall time). Never
  assume N seconds passed just because you waited. For behavior checks,
  verify the fact (it did / did not pause) rather than the exact elapsed
  time; if a precise timing check is required, ask the user first.

## 7. Multiplayer plan (P2P) — next task, not started yet

Goal: same gameplay, 2–4 players over **WebRTC data channels**,
**host-authoritative** — a direct mirror of the Go server's architecture
(§3). The site stays fully static: there is **no signaling server**, so
the WebRTC handshake exchange is manual (copy/paste). If a signaling
service is ever approved, that is the only part of this plan that changes.

**Roles (mirrors the Go server/client split):**
- **Host** = the Go server: runs the loop (this `tick()`), owns all state,
  spawns peas, checks game over; broadcasts the **full `state`** every
  tick (Go broadcasts the full `GameState` JSON on each change — no
  diffs, no interpolation; the game is tick-quantized, same as the
  original, so a peer's worst case is one late tick).
- **Peers** = the Go clients: send only their own input — one message per
  keypress, `{"type":"dir","dir":"up|down|left|right"}` (Go: a `dir\n`
  line); they replace their local `state` with what the host sends and
  render. Peers never run the logic.
- **Player ids:** host is `"0"` (already the default `localId`); each join
  gets `"1"`, `"2"`, … up to `maxClients` (Go default 4). `localId` is the
  only per-view constant — each view reads `state.players[localId]` for
  its own snake.

**Session flow (mirrors Go's `server.go` handshake/queue):**
1. Host switches the toolbar mode to **Multi** (new mode, like Go's TUI
   menu SinglePlayer/MultiPlayer) and gets a **join code**.
2. A peer pastes the code in the same UI. The exchange is one
   copy/paste round-trip: the host copies an **offer** string (base64 SDP),
   the peer pastes it back and returns an **answer** string — like Go's
   `Join`/`Accept`/`waiting` handshake, over the user's clipboard instead
   of TCP.
3. Host queues the peer (Go: 1-minute queue or the 2nd player starts) →
   everyone goes to `phase: "playing"`. Seed settings per Go's per-pool
   parity for N players: `SpawnDelay = max(1, 5-N)`, `SpawnLimit = 4N`,
   `SpawnCount = 2N`; Go also forces a 50×50 grid in multiplayer — decide
   then whether P2P keeps 80×40 or follows that.
4. **Disconnect:** the host drops (or respawns) the player's snake, the
   peer shows a "connection lost" overlay, the host can restart the game
   for everyone (full-state broadcast makes a restart trivial).

**Wire protocol (JSON, both directions):**
- peer → host: `{"type":"dir","dir":"up"}` — input only.
- host → peer: `{"type":"state","tick":n,"state":{...}}` — the full
  serializable `state` from §4, one broadcast per tick (effective rate —
  ~30/s at the defaults, ~1–2 KB
  with small tails).
- Everything else (restart, quit) is a host-originated state change, not
  a separate message type.

**What `game.js` must keep true (already true; the plan depends on it):**
- `tick()` is a **pure function of `state` + `settings`** — the host calls
  it, peers never do; no host-only globals.
- All player handling goes through `state.players[id]`; rendering already
  loops **all** players (non-local snakes in gray) — a peer view just tints
  its own snake via the same `id === localId` check with its own id.
- `phase: "over"` currently keys off the **local** player's death
  (`id === localId`); multiplayer keeps that rule per view (a peer's view
  freezes when *its* snake dies — `isGameOver` is already per-player) —
  while the host's loop keeps running for the others.
- `window.__asnake` is the seam: the P2P module wraps it (start/phase
  control + input handling), it does not rewrite the core.

**UI additions (APong-style, gold theme §4.7):**
- Toolbar: mode select (Single / Multi) + join-code field in Multi.
- Overlays: show-code / paste-code screens, "waiting for players" (Go's
  `waiting`), connection-lost.
- Stats bar: per-player lengths (Go shows the local player's tail; in
  Multi show all players' lengths, local first).

**Testing (extend `asnake-test.js`, same style — drive the real game.js):**
- Deterministic 2-player tick: seed `state.players["0"]` and
  `players["1"]` with different dirs, run ticks — both move/wrap/eat,
  each can die independently, pea cycle unaffected.
- Wire round-trip: `JSON.stringify(state)` → rehydrate into a second copy
  of the game with a different `localId` → confirm it renders the full
  world (no host-only globals; the peer view is just another `localId`).
