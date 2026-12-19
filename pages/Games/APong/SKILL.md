# APong — SKILLS.md

APong = "Another game of Pong" (same naming convention as ASnake = Another game
of Snake, task 69). The project was renamed from `Pong` to `APong` (folder,
entry and all docs); the user's pre-rename cosmetics/progress saved under
`localStorage["pong.cosmetics.v1"]` is migrated one-time to
`localStorage["apong.cosmetics.v1"]` on load (old key cleared).

Inventory of what this project does and where each skill lives (all in `game.js`
unless noted). Plain HTML/CSS/JS — no frameworks, no build step, no dependencies.

## Architecture: schemes, modes, slots, walls (tasks 66 & 67)

The game is built out of four tables so the **number of paddles and the
number of walls are both dynamic** — 2 (rectangle, the classic layout), 3
(triangle) and 4 (square) paddle modes all ship (tasks 52 & 82):

- **`SCHEMES`** — the available control schemes. Human schemes map keys to a
  direction (`wasd`, `arrows`, `mouse`, `ujk`, `ij` — a slot may combine
  several); CPU schemes attach a brain (`easy`/`medium`/`hard` → the
  `DIFFICULTIES` presets `medium`/`hard`/`expert`). Adding a scheme = one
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
  all sides equal — an equilateral triangle with side = `EQUAL_SIDE` =
  H − 2·PADDLE_MARGIN, apex-right) or a **square** (4 walls, all sides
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

Scoring is **per wall**: the ball passing an edge scores the opposite wall
(`state.scores[wall]`; the opposite wall is found via the wall normals —
`oppositeWall()`); paddles sharing a wall score together. The scoreboard is
**dynamic** (`buildScoreboard`, task 82): one block per wall that carries a
paddle — two in the rectangle (the side walls; top/bottom are stationary and
score nothing), three in the triangle, four in the square — with labels from
`sideLabel()` ("YOU"/"CPU n" in CPU modes, "PLAYER n" in VS).
`window.__apong` exposes the live state/slots/walls +
`registerMode`/`setMode` + `setWalls` for the test harness (and for future
multiplayer/dev work).

## Before you work on a task

**Mark the task as *in progress* first** (in the task tracker) before starting on it, and leave it in progress until it's done or handed off. This prevents multiple agents from working on the same task at the same time.

## Version control (git)

The game lives inside the site repo `~/HandyGold75.github.io` (branch `main`; commit as `HandyGold75 <IZO@hg75.nl>` for the human or `HandyGold75-AI <AI@hg75.nl>` for the AI) — follow the site's git rules (see the root `SKILL.md` §4.5): commit after every task, one task = one commit, short imperative messages, local commits only (never push unless asked).

## 1. Gameplay

| Skill | Behavior | Where |
|---|---|---|
| Serve countdown | `prepareServe()` sets `state.serveTimer = 55` (~0.9 s); ball blinks in the center, then `launchBall()` fires it at a random angle in ±54° | `prepareServe`, `launchBall` |
| Scoring | First to `WIN_SCORE` (7) wins; the loser serves the next point (`state.serveTo`) | `pointScored` |
| Paddle returns | Contact point on the paddle maps to a return angle of up to ±50°; ball speed gains `speedUp` (0.22) per hit, capped at `maxSpeed` (12.5) | `paddleHit` |
| Paddle momentum | A moving paddle adds up to `MOMENTUM.maxPunch` (2.6) to the ball's `vy` (`paddleDeltaAtHit` × `transfer` 0.22); total speed is re-clamped to `maxSpeed` so extreme/flicking velocities can't be abused. A small `ball.spin` (punch × `MOMENTUM.spinFactor` 0.06, decaying × `MOMENTUM.decay` 0.98 per frame — a bit stronger and ~2× longer-lasting than the original 0.05/0.96, task 87) makes the ball curve in flight, cleared on every hit and serve | `paddleHit`, `updateBall` |
| Wall bounces | Driven by the `walls` registry: an attached-paddle (active) wall is handled by its paddle; a wall with nothing attached reflects off its full face (top/bottom today) so the ball never escapes | `updateBall`, `paddleCollision`, `stationaryBounce` |
| Game over | Overlay with final score; Space or “Play again” starts a new match | `pointScored`, `startGame` |
| Pause/resume | Space toggles pause mid-rally or mid-serve; resume restores the correct state | `togglePauseOrStart`, `resumeGame` |
| Full restart | R returns to the ready screen at any time | `resetGame` |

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

## 4. Mode selector (`#difficulty`) + paddle-count selector (`#paddles`)

Two selectors combine into one mode (task 82 / 52): **Mode** (`#difficulty`) picks the brain, **Paddles** (`#paddles`, 2/3/4) picks the field shape and paddle count. `computeModeKey(modeBase, count)` maps the pair onto a `MODES` key: count 2 → the classic key; count 3/4 + CPU mode → the generated `cpu-3-<base>` / `cpu-4-<base>` key (1 human on wall 0 with the base's human schemes, the rest CPU on walls 1..n-1 with the base's CPU brain — created once at load, not per selection); count 3/4 + VS → `tri3v` / `sq4v` (all paddles human). Both are applied live via `applyMode()` (safe mid-rally; on game over it refreshes the overlay).

Base (2-pad) modes:

| Mode (key) | Shown as | Slots (wall: schemes → control) | Serve speed |
|---|---|---|---|
| medium | Easy | 0: wasd+arrows+mouse (human) · 1: `easy` (CPU preset `medium`) | 5.5 |
| hard | Medium | 0: wasd+arrows+mouse (human) · 1: `medium` (CPU preset `hard`) | 6.5 |
| expert | Hard | 0: wasd+arrows+mouse (human) · 1: `hard` (CPU preset `expert`) | 7.5 |
| human | VS | 0: wasd+mouse (human) · 1: arrows (human) | 6.5 |

3/4-pad modes (the paddle-count axis): `tri3`/`sq4` are the canonical 3/4-pad definitions (triangle/square field); `cpu-3-*`/`cpu-4-*` derive from them per difficulty (generated once at load from `computeModeKey`); `tri3v`/`sq4v` are the all-human VS variants — wall 0: wasd+mouse, wall 1: arrows, wall 2: `ujk` (U up / O down), wall 3: `ij` (I up / J down — the extra human schemes added so no two paddles share a key), serve speed 6.5.

**`human`/`tri3v`/`sq4v` = local coop ("VS"): all slots are human.** `isCoopMode()` (all slots human) drives the labels and cosmetics rules; the human paddles are plain key input (arrows on wall 1, `ujk`/`ij` on walls 2/3) with the same 7.5 px/frame feel. Consequences:

- **Input** — each key routes to the paddle that owns its scheme (`keyMap`); `keyup` clears per key, and `buildSlots()` resets input on a mode switch, so a key held across a mode switch can't stick.
- **Paddle momentum** — `paddleDeltaAtHit(p)` uses the human paddle's actual last-frame movement (`p.y - p.prevY`) in every mode, so a flicking paddle can punch/spin the ball too; a CPU paddle's own `vy` stands in.
- **CPU logic off** — with no CPU slot there's no reaction delay, aim error, or rally ramp; the `human` preset's only live field is `ballSpeed` (6.5, same as "Medium"), used as the mode's serve speed.
- **Scoreboard/overlay** — labels swap to "Player 1" / "Player 2" and game-over titles become "PLAYER 1 WINS!" / "PLAYER 2 WINS!" (both `pointScored` and the `applyMode` game-over refresh).
- **Cosmetics** — coop wins do not count toward `progress.wins` / `bestDifficulty` (`recordWin` skipped), so the right paddle's performance can't farm unlocks; time-played still accrues.

## 5. Theme selector (`#theme`)

`applyTheme()` writes CSS custom properties onto `<html>` — `--bg`, `--surface`, `--border`, `--text`, `--muted`, `--accent`, `--btn-text`, `--overlay` — and `style.css` consumes them.

| Theme | Accent |
|---|---|
| midnight | cyan `#4cc9f0` |
| classic | near-black on light gray |
| ember | orange `#ff7a3c` on dark brown |
| ocean | teal `#2dd4bf` on dark blue |
| gold | gold `#fbdf56` text / blue `#55f` accent on `#111` (**default**; palette from handygold75.com) |

Note: themes restyle the page/overlay only. Field background and paddles in `draw()`
use the selected **cosmetic skins** (next section) instead of fixed colors; the ball and
trail keep their fixed site-scheme blue (`#55f`).

## 6. Cosmetics (unlockable paddles & fields)

Progress is tracked in `progress` (`wins`, `bestDifficulty` = hardest difficulty index ever beaten, `playFrames` = in-point frames) and persisted with the unlocks in `localStorage["apong.cosmetics.v1"]` as `{cosmetics, progress, v}` (the pre-rename key `pong.cosmetics.v1` is adopted and cleared one-time, task 69).

- **Earning** — items unlock at thresholds on `wins`, `beat <difficulty>`, or time played (`playFrames / 60` minutes); checked on every win (`recordWin`) and every 600 ms while a point is in play (`frame` → `checkUnlocks`).
- **Catalog** — `COSMETICS.paddle` / `COSMETICS.field`, each entry `{id, kind, name, desc, unlock:{key, value}}`; colors live in `PADDLE_SKINS` / `FIELD_SKINS`. Classically unlocked; the rest unlock as you play.
- **Selection** — toolbar selects `#paddle-skin` / `#field-skin` (locked entries disabled); human paddles render with the selected skin (+ glow), the field with its bg/net colors, CPU paddles stay classic.
- **Overlay** — the `More` button opens the cosmetics overlay (`showCosmeticsOverlay`): progress readout + every item with its locked/unlocked state. It pauses the match while open and restores state on close; mid-rally unlocks show a toast (`showToast`) instead of interrupting, and match-winning unlocks are appended to the game-over overlay.
- `loadCosmetics()` validates restored data against the catalog (unknown ids dropped, empty lists fall back to `classic`).

## 7. Rendering (Canvas 2D)

- Field bg + net colors come from the selected field skin; human paddles use the selected skin color with a glow shadow (CPU paddles stay classic). The **classic** skins (the defaults) use the site's default color scheme — field `#111`, net `#88b`, paddle `#bff`, ball/trail `#55f` (the gold theme, see §5).
- Dashed center net + faint center-circle accent (radius 60).
- Fading ball trail (last 14 positions, shrinking and alpha-faded).
- Blinking ball during the serve countdown; hidden while paused/ready except the blink.
- 800×500 internal canvas scaled responsively by CSS; all mouse/touch input goes through `canvasY()` (`getBoundingClientRect` + scale factor) — keep that conversion if the layout changes.

## 8. Frame loop

- `requestAnimationFrame` with delta time normalized to 60 fps frame units (`dt`).
- `dt` clamped to 2.5 frames so a background-tab frame spike can't teleport the ball.
- State machine drives the loop: `READY → SERVE → PLAYING ↔ PAUSED → GAME_OVER`.
- While `PLAYING`, `progress.playFrames += dt` accumulates time-played and `checkUnlocks()` runs every 600 ms.

## 9. Tunables (change here, not in logic)

- Constants at the top of `game.js`: `PADDLE_W` (12), `PADDLE_H` (90), `PADDLE_MARGIN` (18), `BALL_R` (8), `WIN_SCORE` (7), `PADDLE_SPEED` (7.5), `ball.speedUp` (0.22), `ball.maxSpeed` (12.5).
- `MOMENTUM` table (paddle-momentum transfer, punch cap, spin factor/decay — the curve: task 87 set `spinFactor` 0.06 and `decay` 0.98).
- `SCHEMES` table (control schemes: key mappings + CPU brains) and `MODES` table (modes = lists of `{schemes, wall}` slots).
- `DIFFICULTIES` table (CPU brain + serve behavior per preset, incl. `returnToCenter` and `strategyChance` — the hard/expert strategy roll, task 84).
- `THEMES` table (palette colors).
- `PADDLE_SKINS` / `FIELD_SKINS` / `COSMETICS` tables (cosmetic colors + unlock thresholds).

## 10. Run / verify

- Serve and play: serve the site root (`cd ~/HandyGold75.github.io && python3 -m http.server 8931`) and open `pages/Games/APong/APong.html`.
- Syntax check without a browser: `node --check game.js`.
- **Deterministic harness: `node apong-test.js`** (in this folder). Stubs the DOM, loads the real `game.js`, and drives it via the `window.__apong` dev hook: the localStorage key migration, mode building, scheme key routing, wall scoring, game over, the **wall registry** (dynamic wall count, attached → active, unattached → stationary bounce), and — crucially — **3-paddle and 4-paddle modes** registered on the fly (the dynamic-count proof), plus the **hard-CPU strategies** (re-roll on hit, edge/flick aims, steep edge return, task 84) and the **curve/spin effect** (stronger, longer-lasting decay, task 87). Keep it passing when changing game logic.
- **No time-sensitive verification:** do not verify by "do X, wait N s, check again" — processing power makes real time between actions unreliable (a 5 s sleep can take several minutes of wall time). Never assume N seconds passed just because you waited. For behavior checks, verify the fact (it did / did not pause) rather than the exact elapsed time; if a precise timing check is required, ask the user first.

