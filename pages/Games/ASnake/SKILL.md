# ASnake — SKILL.md

How to work on the ASnake game page (`pages/Games/ASnake/`). Plain
HTML/CSS/JS — no frameworks, no build step, no dependencies (site-wide rule,
root `SKILL.md` §0).

**Status:** the game itself is not implemented yet — `ASnake.html` is a
placeholder ("Coming soon"). The reimplementation is planned as a follow-up
task; this file is the spec for it, so keep it in sync as the game lands.

## Before you work on a task

**Mark the task as *in progress* first** (in the task tracker) before
starting on it, and leave it in progress until it's done or handed off.

## 1. What the game is

A reimplementation of the terminal game **ASnake**
(https://github.com/HandyGold75/ASnake, Go + ANSI escapes) as a browser
game. The original renders a cell grid of characters (`██` blocks, 2 chars
per cell wide); the web version renders the same grid on a canvas, 1 cell per
square (2:1 aspect ratio kept from the terminal: `cols = 2 × rows` feel).

**Gameplay (keep parity with the original):**
- One snake (single player for now). The head starts in the center, moving
  right. The snake has no initial tail.
- Eating a **pea** (yellow) grows the tail by 1 cell and lights the **+1**
  indicator (green, rendered as a 5×7 block font at cell (2,2) and (8,2) in
  the original; the web version shows a small "+1" text instead, top-left
  area). The indicator turns off again after 1 s (`PlusOneDelay` × TPS ticks).
- The snake **wraps** through the walls (left edge → right edge, etc.); the
  border is a 1-cell wall (black `██`).
- **Game over** when the head's next cell is already occupied by the snake
  (its own tail — the walls never kill, they're wrap points).
- **Pea spawning:** at start, `Spawn Count` peas appear. Afterwards, every
  `Spawn Delay` × TPS ticks: remove peas that are no longer on the grid
  (eaten), then spawn one new pea in a random empty cell (up to 100 tries)
  if the total is below `Spawn Limit`.
- **Movement cadence:** the snake moves every `max(1, TPS / PlayerSpeed)`
  logic ticks (default 30/5 = 6 ticks → 5 cells/sec at default speed).

**Options the user can change (must exist in the UI, per task 59):**
| Option | Default (Go menu) | Meaning |
|---|---|---|
| Speed (PlayerSpeed) | 5 | snake steps per TPS window; 1 = slowest |
| Spawn Delay | 5 | seconds between pea spawns (×TPS ticks) |
| Spawn Limit | 3 (Go menu; 4 in NewGame) | max peas on the field at once |
| Spawn Count | 1 (Go menu; 2 in NewGame) | peas present at start |
| TPS | 30 | internal logic ticks per second |
| FPS | 60 | render rate (or lock render to TPS) |

**Multiplayer** is deliberately *not* implemented yet. The original is
server-authoritative over TCP pools (see §3); the web version will later do
it **peer-to-peer** — so the game core must stay network-ready: single
`update()` step function, serializable state, no global mutable mess.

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

## 4. Web implementation plan (the task-59 shape)

- **Files:** `ASnake.html` (entry, site skeleton + nav), `game.js` (all
  game logic, one IIFE), `style.css` (scoped to `.asnake-wrap` /
  `#asnake-stage`). No other files.
- **Grid:** `cols × rows` cells (target ~72×36 on a 1080px stage → cell
  size from canvas; keep 2:1). Border cells = wall; playable area is the
  inner rectangle.
- **State object** (serializable, network-ready): `{ players: [{id, crd,
  dir, curDir, tail: [[x,y]...], isGameOver}], peas: [[x,y]...],
  plusOne: {active, ticksLeft}, tick, config: {...} }`.
- **Loop:** fixed TPS (default 30, option-adjustable) via
  `requestAnimationFrame` + accumulator (Pong-style `dt` clamping is fine
  here too, but logic steps must be exactly 1/tick — no dt-scaled physics,
  the game is grid-based).
- **Rendering:** one canvas; redraw grid each render frame (or dirty cells
  — grid is small, full redraw at 60 fps is cheap). Colors follow the
  original object palette: empty `#0b0e14`-ish, wall dark gray/black, pea
  yellow, snake white, +1 green, "Game Over"/"Paused" red (warning).
- **Options UI:** toolbar (like Pong) with the §1 table: Speed, Spawn
  Delay, Spawn Limit, Spawn Count, TPS/FPS — applied live where sensible
  (speed & spawn delay mid-game; count/limit at restart), persisted to
  `localStorage["hg75_asnake_settings"]` (site `hg75_` prefix).
- **Stats bar:** mirror the original: `Time  Peas (tail length)  Size CxR
  FPS TPS` as a thin bar under/over the canvas.
- **Multiplayer (later, P2P):** `update(state, input)` must be pure w.r.t.
  one state object; a future module owns the transport (WebRTC data
  channels, host-authoritative like the Go server: host runs the loop,
  peers send `{dir}`). Design `game.js` so the loop reads
  `state.players[id]` for the local player id (default `"0"`) — never
  hardcode a single player.

## 5. Tunables

All in `game.js` top (constants), mirroring the Go defaults: `TPS 30`,
`FPS 60`, `PLAYER_SPEED 5`, `SPAWN_DELAY 5`, `SPAWN_LIMIT 4`, `SPAWN_COUNT 2`
(choose the Go *defaults* of NewGame, which are what a fresh singleplayer
game actually runs; the menu defaults 3/1 are what the menu pre-fills).

## 6. Run / verify

- Serve the site root: `cd ~/HandyGold75.github.io && python3 -m http.server
  8931`, open `pages/Games/ASnake/ASnake.html`.
- Syntax check: `node --check game.js`.
- Parity checks vs the original: wrap at all 4 walls; no 180° reverse in
  one tick; growth = exactly +1 cell per pea; +1 indicator ~1 s; pea count
  never exceeds Spawn Limit; game over only on own body.
