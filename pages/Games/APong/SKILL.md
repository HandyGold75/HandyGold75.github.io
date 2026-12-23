# APong — SKILLS.md

APong = "Another game of Pong" (same naming convention as ASnake = Another game
of Snake, task 69). The project was renamed from `Pong` to `APong` (folder,
entry and all docs).

Inventory of what this project does and where each skill lives (all in `game.js`
unless noted). Plain HTML/CSS/JS — no frameworks, no build step, no dependencies.

## Architecture: schemes, modes, slots, walls (tasks 66 & 67)

The game is built out of four tables so the **number of paddles and the
number of walls are both dynamic** — 2 (rectangle, the classic layout), 3
(triangle) and 4 (square) paddle modes all ship (tasks 52 & 82):

- **`SCHEMES`** — the available control schemes. Human schemes map keys to a
  direction (`wasd`, `arrows`, `mouse`, `ujk`, `ij` — a slot may combine
  several); CPU schemes attach a brain (`easy`/`medium`/`hard` → the
  `DIFFICULTIES` presets `medium`/`hard`/`expert`). The `wall` scheme
  (task 104) is a marker: the slot's wall becomes a **solid** boundary (no
  paddle at all — the ball bounces off its full face). Adding a scheme = one
  table entry.
- **`MODES`** — a mode is a list of **slots**: `{ schemes: [ids], wall: n }`
  plus a `field` shape id. The wall fixes the paddle's wall (and its
  orientation via `layoutPaddleCenter`); the schemes decide its control. The
  slot count is NOT fixed: 2-slot rectangle modes, 3-slot `tri3`/`tri3v`
  (triangle field) and 4-slot `sq4`/`sq4v` (square field) modes, plus the
  generated `cpu-3-*`/`cpu-4-*` modes (1 human + rest CPU, see §4).
  `apong-test.js` registers and plays 3- and 4-slot modes.
- **`slots`** — the live paddle objects, one per slot of the current mode
  (built by `buildSlots()` on every mode change; paddles are reused per
  index so positions survive a mode switch). Input (`keyMap`), updating
  (`updateSlots` → human or CPU), collision, and drawing all iterate over
  `slots` — nothing else hardcodes a paddle count.

- **`walls`** (task 67) — the **field boundary**, a list of walls (dynamic
  count). The default field is a rectangle (4 walls): the two side walls
  (`wall 0` = left, `wall 1` = right) each carry an **attached paddle
  (active)** and the two horizontal walls (`wall 2` = top, `wall 3` = bottom)
  carry **nothing (stationary)** — the ball bounces off their full face. The
  3/4-paddle modes (task 52) switch the field to a **triangle** (3 walls,
  all sides equal — an equilateral triangle with side = `TRI_SIDE`,
  sized to the canvas width so its apex reaches the right margin) or a **square** (4 walls, all sides
  equal — a true square of side `EQUAL_SIDE`), with one paddle on every
  wall (task 91). Both shapes are centered on the ball's spawn point
  (W/2, H/2) so the walls go around the center evenly: the square spans
  W/2 ± side/2, and the triangle's centroid is at the spawn point (base at
  W/2 − side·√3/6, apex at W/2 + side·√3/3; task 92) — driven by the
  mode's `field` id through `applyModeShape()`
  (`FIELD_SHAPES` table: rectangle/triangle/square). A wall **with** an
  attached paddle is *active*: the paddle moves by its scheme and a ball that
  gets past it can score. A wall with **nothing** attached is *stationary*:
  the ball reflects off the wall's full face, as if it were a stationary
  paddle. Collision is driven by the registry: for each wall, either its
  paddles (`paddleCollision`) or a full-face `stationaryBounce`.
  `attachPaddlesToWalls()` re-binds paddles to their wall on every mode
  change; `setWalls(defs)` (dev hook) reconfigures the field on the fly.

Lives are **per wall** (task 103, replacing the old point system): the ball
passing an edge is a **miss** — the wall it got PAST loses one life
(`state.lives[wall]`; the wall id is the escape wall itself, no more
"opposite wall" indirection at the call site — `oppositeWall()` is still
used to pick the *serve* target). The match is won by the **last wall whose
lives are above zero** (`liveWalls()`): in a 2-paddle game that's the classic
first-to-0 game (human wins when the CPU wall's lives hit 0). In a
3/4-paddle game, a wall whose lives hit 0 is **solidified** (`solidifyWall()`:
its paddles are removed from the wall, its slots are marked `inactive`, and
the wall becomes `solid`) — the ball now bounces off its full face — and play
continues until exactly one wall is left. A solid wall keeps its scoreboard
block (showing 0 lives, label "Wall") for the rest of the match; `startGame`/
`resetGame` undo any solidification. The scoreboard is **dynamic**
(`buildScoreboard`, task 82): one block per wall that carries a paddle **or**
is solid — two in the rectangle (the side walls; top/bottom are stationary and
take no lives), three in the triangle, four in the square — with labels from
`sideLabel()` ("YOU"/"CPU n" in CPU modes, "PLAYER n" in VS, "Wall" for a
solidified wall). The **"Wall" difficulty** (task 104) makes the CPU side(s) a
solid boundary **by design** (`SCHEMES.wall`; `isDesignWall()`): the slot is
`kind: "wall"` + `inactive`, the wall is solid from the start and **never**
restored by `startGame`/`resetGame` (their restore loop skips design walls),
the wall shows 0 lives from the start (a boundary, not a player) and gets
**no** scoreboard block. Solo play — the player plays against themselves;
`pointScored` ends the match when `liveWalls()` drops to ≤ 1, and in the
wall mode the player can be the last to fall: then `winnerWall` is -1 and the
overlay reads "WALL WINS!". `window.__apong` exposes the live state/slots/walls +
`registerMode`/`setMode` + `setWalls` + `setLives` for the test harness (and
for future multiplayer/dev work).

## Before you work on a task

**Mark the task as *in progress* first** (in the task tracker) before starting on it, and leave it in progress until it's done or handed off. This prevents multiple agents from working on the same task at the same time.

## Version control (git)

The game lives inside the site repo `~/HandyGold75.github.io` (branch `main`; commit as `HandyGold75 <IZO@hg75.nl>` for the human or `HandyGold75-AI <AI@hg75.nl>` for the AI) — follow the site's git rules (see the root `SKILL.md` §4.5): commit after every task, one task = one commit, short imperative messages, local commits only (never push unless asked).

## 1. Gameplay

| Skill | Behavior | Where |
|---|---|---|
| Serve countdown | `prepareServe()` sets `state.serveTimer = 55` (~0.9 s); ball blinks in the center, then `launchBall()` fires it at a random angle in ±54° | `prepareServe`, `launchBall` |
| Lives (task 103) | A ball past an edge is a miss: that wall loses a life (it started with `START_LIVES`, the toolbar "Lives" selector). A wall at 0 lives in a 2-pad game ends the match (the other wall wins); in a 3/4-pad game the wall is **solidified** (paddle gone, ball bounces off its full face) and play continues until one wall is left | `pointScored`, `solidifyWall`, `liveWalls`, `setLives` |
| Paddle returns | Contact point on the paddle maps to a return angle of up to ±50°; ball speed gains `speedUp` (0.22) per hit, capped at `maxSpeed` (12.5) | `paddleHit` |
| Paddle momentum | A moving paddle adds up to `MOMENTUM.maxPunch` (2.6) to the ball's `vy` (`paddleDeltaAtHit` × `transfer` 0.22); total speed is re-clamped to `maxSpeed` so extreme/flicking velocities can't be abused. A small `ball.spin` (punch × `MOMENTUM.spinFactor` 0.06, decaying × `MOMENTUM.decay` 0.98 per frame — a bit stronger and ~2× longer-lasting than the original 0.05/0.96, task 87) makes the ball curve in flight, cleared on every hit and serve | `paddleHit`, `updateBall` |
| Wall bounces | Driven by the `walls` registry: an attached-paddle (active) wall is handled by its paddle; a wall with nothing attached reflects off its full face (top/bottom today) so the ball never escapes | `updateBall`, `paddleCollision`, `stationaryBounce` |
| Wall difficulty (task 104) | The "Wall" mode: the CPU side is a SOLID wall (no paddle, no block, 0 lives, the ball bounces off its full face) — solo play against yourself. In 3/4-pad form every non-player wall is solid. If the player's wall is the last to fall, the wall wins ("WALL WINS!") | `SCHEMES.wall`, `MODES.wall`, `cpu-3-wall`/`cpu-4-wall`, `isDesignWall`, `winTitle` |
| Game over | Overlay with "Final lives <line>" (one number per paddle/solid wall); Space or “Play again” starts a new match (restores any solidified wall) | `pointScored`, `startGame` |
| Pause/resume | Space toggles pause mid-rally or mid-serve; resume restores the correct state | `togglePauseOrStart`, `resumeGame` |
| Full restart | R returns to the ready screen at any time | `resetGame` |
| Save state (automatic, task 98) | One `localStorage` slot, no user controls — written on every pause, every ~15 s while a rally/serve is in flight, and when the tab is hidden/closed; cleared on game over and on a new match; on page load a saved game is restored straight into the paused state (mirrors ASnake task 64) | `saveState`, `clearSave`, `restoreState`, §1.5 |

## 1.5 Save state (automatic, task 98)

One `localStorage` slot (`hg75_apong_save`; the site `hg75_` prefix, like
ASnake's `hg75_asnake_save`), no user controls — the user never sees or
manages it. It mirrors the ASnake implementation (its task 64) exactly:

- **Saved:** on every pause (`togglePauseOrStart`), every ~15 s while
  `PLAYING` or `SERVE` (checked in `frame()` with a `lastAutosave` wall-clock
timestamp), and when the tab is hidden or closed (`visibilitychange` /
  `pagehide` / `beforeunload` handlers).
- **Cleared:** on game over (`pointScored`), on a new match (`startGame`),
  and by a mid-rally `applyMode` game-over refresh — a lost match is never
  resumed later.
- **The save payload:** `{ mode, lives, solid, serveWall, serveTimer, rally, ball:
  {x, y, vx, vy, speed, spin}, paddles: [off…] }` (`solid` = the wall ids that
  were solidified mid-match, task 103). Wall geometry is **not** saved — it is
  mode-derived, so the restore re-derives it from the current mode/field. The
  ball is clamped into the canvas and every paddle `off` into its wall's
  playable span on restore. Saves from before task 103 (a `scores` array
  instead of `lives`) are still accepted — they just start the restored match
  at full `START_LIVES` instead of losing the point tally.
- **The restore:** on page load, before the first frame
  (`if (!restoreState()) resetGame()`). A saved game **always** comes back
  **paused** (the PAUSED overlay), exactly like ASnake: a saved serve
  countdown resumes its countdown (`serveTimer > 0` → `SERVE`), a saved rally
  resumes the rally with the ball's exact position and velocity. A restore
  *consumes* the save (clears the slot; the next pause re-saves it).
- **Defensive restore:** mode must be `playing`/`serve`/`paused`, `lives` must
  be `walls.length` non-negative integers, `paddles` one finite number per
  slot, and the ball finite. A save from a different paddle count, or corrupt
  JSON, is dropped (the slot is cleared) and a fresh game starts — the save
  can never crash or break the page.
- **Dev hook:** `window.__apong.save` / `.clearSave` / `.restore` expose the
  three functions for the harness; `apong-test.js` §16 drives the full
  lifecycle (no-save states, pause → save → restore → paused, new game / game
  over → cleared, mid-serve countdown survival, resume, mismatched/corrupt
  fallback, and the tab-leave handlers).

## 2. Controls

- **Mouse / touch** — `mousemove` / `touchmove` set `mouseX` (canvas-scaled); the slot whose scheme has `mouse: true` eases toward it (`0.35` lerp per frame).
- **Keyboard** — keypresses are routed through `keyMap` (rebuilt per mode): each key drives only the paddle that owns its scheme, at 7.5 px/frame. Space = start / pause / resume; R = restart.
- **Coop ("VS" mode)** — left slot: wasd + mouse; right slot: arrows/numpad (Arrow Up/Down, Numpad 8/2). In CPU modes the arrows also drive the left (human) paddle (see §4).
- **Keyboard takes priority** — a keypress on the mouse paddle nulls `mouseX` so the two input schemes never fight.
- **Selects blur after change** — every toolbar `<select>` blurs on `change`, so arrow keys go to the paddles instead of re-cycling the dropdown.

## 3. CPU opponent

Every CPU paddle runs the same wall-aware brain (`updateCpuPaddle`) with its preset from `DIFFICULTIES`; it tracks the ball while it moves toward its own wall (`ball.vx > 0` for wall 1, `ball.vx < 0` for wall 0).

- **Delayed reaction** — after each human hit, every CPU paddle stays put for its preset's `reactFrames` (the main “difficulty lever”).
- **Conditional tracking** — follows the ball only while it's incoming to its wall.
- **Centering** — while the ball moves away, the CPU drifts back to center only on the `hard`/`expert` presets (`returnToCenter: true`). On `medium` (shown as Easy) it stays put; it starts moving only after the hit, once `reactFrames` has passed.
- **Per-rally aim error** — each CPU's `error` is a random offset in paddle-height fractions, re-rolled on every human hit.
- **Step motion** — proportional step (`diff × 0.15`) plus a minimum creep, capped at the paddle's `cpuSpeed` px/frame.
- **Rally ramp** — every 6th human hit, each CPU's speed grows by its preset's `ramp`, capped at `speedCap`, to keep long rallies tense.
- **Hard-mode strategies (task 84)** — the `expert` preset (shown as "Hard") additionally carries `strategyChance` (0.45): after *every* hit (in `paddleHit`), each CPU rolls its plan for the next incoming ball — usually a **plain return**, sometimes an **edge bounce** or a **flick**, each on a random edge side (`{ type, side }` stored on the paddle as `p.strategy`; presets without `strategyChance` never roll, so Easy/Medium/VS are unaffected). While the ball is incoming the brain projects where it will cross the wall (along-wall scalar), then: *edge* parks the paddle on the landing spot offset by ±PADDLE_H/2 so the ball hits the paddle's **edge** (a steep ~42–50° return); *flick* leads that edge point by up to 30px in the travel direction so the paddle is **still moving at contact** — the paddle-momentum punch then adds spin on top of the deflection. `apong-test.js` §14 exercises the re-roll, both aims and the steep edge return.

## 4. Mode selector (`#difficulty`) + paddle-count selector (`#paddles`) + lives selector (`#lives`)

Two selectors combine into one mode (task 82 / 52): **Mode** (`#difficulty`) picks the brain, **Paddles** (`#paddles`, 2/3/4) picks the field shape and paddle count. A third toolbar selector, **Lives** (`#lives`, 3/5/7/10, default 7, task 103), sets `START_LIVES` — how many lives each side starts with (it applies to the next match, never to one in progress; clamped 1–10, dev hook `setLives`). `computeModeKey(modeBase, count)` maps the pair onto a `MODES` key: count 2 → the classic key; count 3/4 + CPU mode → the generated `cpu-3-<base>` / `cpu-4-<base>` key (1 human on wall 0 with the base's human schemes, the rest CPU on walls 1..n-1 with the base's CPU brain — created once at load, not per selection); count 3/4 + VS → `tri3v` / `sq4v` (all paddles human). Both are applied live via `applyMode()` (safe mid-rally; on game over it refreshes the overlay).

Base (2-pad) modes:

| Mode (key) | Shown as | Slots (wall: schemes → control) | Serve speed |
|---|---|---|---|
| medium | Easy | 0: wasd+arrows+mouse (human) · 1: `easy` (CPU preset `medium`) | 5.5 |
| hard | Medium | 0: wasd+arrows+mouse (human) · 1: `medium` (CPU preset `hard`) | 6.5 |
| expert | Hard | 0: wasd+arrows+mouse (human) · 1: `hard` (CPU preset `expert`) | 7.5 |
| human | VS | 0: wasd+mouse (human) · 1: arrows (human) | 6.5 |
| wall | Wall (task 104) | 0: wasd+arrows+mouse (human) · 1: `wall` (solid, no paddle) | 6.5 |

3/4-pad modes (the paddle-count axis): `tri3`/`sq4` are the canonical 3/4-pad definitions (triangle/square field); `cpu-3-*`/`cpu-4-*` derive from them per difficulty (generated once at load from `computeModeKey`) — `cpu-3-wall`/`cpu-4-wall` (task 104) are the wall versions: 1 human on wall 0, every other wall a `wall` scheme (solid, no paddle); `tri3v`/`sq4v` are the all-human VS variants — wall 0: wasd+mouse, wall 1: arrows, wall 2: `ujk` (U up / O down), wall 3: `ij` (I up / J down — the extra human schemes added so no two paddles share a key), serve speed 6.5.

**`human`/`tri3v`/`sq4v` = local coop ("VS"): all slots are human.** `isCoopMode()` (all slots human) drives the labels and the coop-specific titles; the human paddles are plain key input (arrows on wall 1, `ujk`/`ij` on walls 2/3) with the same 7.5 px/frame feel. Consequences:

- **Input** — each key routes to the paddle that owns its scheme (`keyMap`); `keyup` clears per key, and `buildSlots()` resets input on a mode switch, so a key held across a mode switch can't stick.
- **Paddle momentum** — `paddleDeltaAtHit(p)` uses the human paddle's actual last-frame movement (`p.y - p.prevY`) in every mode, so a flicking paddle can punch/spin the ball too; a CPU paddle's own `vy` stands in.
- **CPU logic off** — with no CPU slot there's no reaction delay, aim error, or rally ramp; the `human` preset's only live field is `ballSpeed` (6.5, same as "Medium"), used as the mode's serve speed.
- **Wall difficulty (task 104)** — the `wall` scheme makes a slot's wall a solid boundary (no paddle — the ball bounces off the full face). The 2-pad "Wall" mode is solo play against yourself; the generated `cpu-3-wall`/`cpu-4-wall` modes make every non-player wall solid. A design wall (`isDesignWall`) gets 0 lives from `startGame`/`resetGame`, no scoreboard block (`buildScoreboard` skips it), and is never un-solidified on a new match — only mid-match solidifications (task 103) are restored. The player CAN lose: `pointScored` ends the match when `liveWalls()` ≤ 1, and `winTitle(-1)` reads "WALL WINS!". A mode switch away from a wall mode rebuilds the field (`applyModeShape`), which sheds the design walls cleanly.
- **Scoreboard/overlay** — labels swap to "Player 1" / "Player 2" and game-over titles become "PLAYER 1 WINS!" / "PLAYER 2 WINS!" (both `pointScored` and the `applyMode` game-over refresh).

## 5. Color scheme (fixed, former "gold" theme)

The theme selector and its four non-gold themes were removed (task 94): the game now has a single fixed color scheme, the old **gold** default (palette from handygold75.com, §4.7 of the root SKILL.md). The scheme is defined once as CSS custom properties on `#game` in `style.css` (`--bg`, `--surface`, `--border`, `--text`, `--muted`, `--accent`, `--btn-text`, `--overlay`) and is what used to be the gold theme's `THEMES` entry. The field, paddles and ball in `draw()` also use fixed colors that match it — field bg `#111`, net `#88b`, paddles `#bff`, ball/trail `#55f`.

## 6. Rendering (Canvas 2D)

- Dashed center net + faint center-circle accent (radius 60).
- Fading ball trail (last 14 positions, shrinking and alpha-faded).
- Blinking ball during the serve countdown; hidden while paused/ready except the blink.
- 800×800 (square) internal canvas scaled responsively by CSS (task 96); the 2-paddle rectangle field is an 800×500 band centered in it, and the 3/4-paddle fields use the full height. All mouse/touch input goes through `canvasX()`/`canvasY()` (`getBoundingClientRect` + scale factor) — keep that conversion if the layout changes.

## 7. Frame loop

- `requestAnimationFrame` with delta time normalized to 60 fps frame units (`dt`).
- `dt` clamped to 2.5 frames so a background-tab frame spike can't teleport the ball.
- State machine drives the loop: `READY → SERVE → PLAYING ↔ PAUSED → GAME_OVER`.

## 8. Tunables (change here, not in logic)

- Constants at the top of `game.js`: `PADDLE_W` (12), `PADDLE_H` (90), `PADDLE_MARGIN` (18), `BALL_R` (8), `PADDLE_SPEED` (7.5), `ball.speedUp` (0.22), `ball.maxSpeed` (12.5). (`START_LIVES` is a `let` set by the Lives selector — see below.)
- `MOMENTUM` table (paddle-momentum transfer, punch cap, spin factor/decay — the curve: task 87 set `spinFactor` 0.06 and `decay` 0.98).
- `START_LIVES` (default 7; the toolbar "Lives" selector, clamped 1–10, task 103).
- `SCHEMES` table (control schemes: key mappings + CPU brains) and `MODES` table (modes = lists of `{schemes, wall}` slots).
- `DIFFICULTIES` table (CPU brain + serve behavior per preset, incl. `returnToCenter` and `strategyChance` — the hard/expert strategy roll, task 84).

## 9. Run / verify

- Serve and play: serve the site root (`cd ~/HandyGold75.github.io && python3 -m http.server 8931`) and open `pages/Games/APong/APong.html`.
- Syntax check without a browser: `node --check game.js`.
- **Deterministic harness: `node apong-test.js`** (in this folder). Stubs the DOM, loads the real `game.js`, and drives it via the `window.__apong` dev hook: mode building, scheme key routing, **life-system misses** (the escaped wall loses a life), game over (last wall standing), the **wall registry** (dynamic wall count, attached → active, unattached → stationary bounce), and — crucially — **3-paddle and 4-paddle modes** registered on the fly (the dynamic-count proof), the **3/4-pad wall geometry** (triangle/square shapes, slanted-wall reflection, oriented hits, N-wall misses), plus the **hard-CPU strategies** (re-roll on hit, edge/flick aims, steep edge return, task 84), the **curve/spin effect** (stronger, longer-lasting decay, task 87), the **automatic save state** (pause → save → restore-as-paused, clear on new game / game over, mid-serve countdown survival, mismatched/corrupt fallback, tab-leave saves — task 98), and the **life system** (per-wall lives, solidified walls in 3-pad mode, game over when one wall is left, `setLives` clamping/mid-match immunity, legacy-score saves — task 103), and the **wall difficulty** (the "Wall" mode: design walls solid from the start with no paddle/block/lives, never restored on a new match, the player can lose with the wall winning — task 104). Keep it passing when changing game logic.
- **No time-sensitive verification:** do not verify by "do X, wait N s, check again" — processing power makes real time between actions unreliable (a 5 s sleep can take several minutes of wall time). Never assume N seconds passed just because you waited. For behavior checks, verify the fact (it did / did not pause) rather than the exact elapsed time; if a precise timing check is required, ask the user first.

