# Pong — SKILLS.md

Inventory of what this project does and where each skill lives (all in `game.js`
unless noted). Plain HTML/CSS/JS — no frameworks, no build step, no dependencies.

## Before you work on a task

**Mark the task as *in progress* first** (in the task tracker) before starting on it, and leave it in progress until it's done or handed off. This prevents multiple agents from working on the same task at the same time.

## Version control (git)

The game lives inside the site repo `~/HandyGold75.github.io` (branch `main`, identity `HandyGold75 <IZO@hg75.nl>`) — follow the site's git rules (see the root `SKILL.md` §4.5): commit after every task, one task = one commit, short imperative messages, local commits only (never push unless asked).

## 1. Gameplay

| Skill | Behavior | Where |
|---|---|---|
| Serve countdown | `prepareServe()` sets `state.serveTimer = 55` (~0.9 s); ball blinks in the center, then `launchBall()` fires it at a random angle in ±54° | `prepareServe`, `launchBall` |
| Scoring | First to `WIN_SCORE` (7) wins; the loser serves the next point (`state.serveTo`) | `pointScored` |
| Paddle returns | Contact point on the paddle maps to a return angle of up to ±50°; ball speed gains `speedUp` (0.22) per hit, capped at `maxSpeed` (12.5) | `paddleHit` |
| Paddle momentum | A moving paddle adds up to `MOMENTUM.maxPunch` (2.6) to the ball's `vy` (`paddleDeltaAtHit` × `transfer` 0.22); total speed is re-clamped to `maxSpeed` so extreme/flicking velocities can't be abused. A small `ball.spin` (punch × 0.05, decaying `0.96`/frame) makes the ball curve slightly in flight, cleared on every hit and serve | `paddleHit`, `updateBall` |
| Wall bounces | Top/bottom reflect, position clamped so the ball never escapes | `updateBall` |
| Game over | Overlay with final score; Space or “Play again” starts a new match | `pointScored`, `startGame` |
| Pause/resume | Space toggles pause mid-rally or mid-serve; resume restores the correct state | `togglePauseOrStart`, `resumeGame` |
| Full restart | R returns to the ready screen at any time | `resetGame` |

## 2. Controls

- **Mouse / touch** — `mousemove` / `touchmove` set `mouseX` (canvas-scaled); the player paddle eases toward it (`0.35` lerp per frame).
- **Keyboard** — `W`/`S` + Arrow Up/Down move at 7.5 px/frame; Space = start / pause / resume; R = restart.
- **Coop ("VS" mode)** — right paddle is a second human: Arrow Up/Down or Numpad 8/2 (see §4). W/S keep driving the left paddle; mouse stays with P1.
- **Keyboard takes priority** — any movement keypress nulls `mouseX` so the two input schemes never fight.
- **Selects blur after change** — every toolbar `<select>` blurs on `change`, so arrow keys go to the paddles instead of re-cycling the dropdown.

## 3. CPU opponent

- **Delayed reaction** — after each player hit the CPU stays put for the preset's `reactFrames` (the main “difficulty lever”).
- **Conditional tracking** — follows the ball only while `ball.vx > 0`.
- **Centering** — while the ball moves away (`ball.vx <= 0`) the CPU drifts back to center only on the `hard`/`expert` presets (`returnToCenter: true`). On `medium` (shown as Easy) it stays put; it starts moving only after the player's hit, once `reactFrames` has passed.
- **Per-rally aim error** — `cpu.error` is a random offset in paddle-height fractions, re-rolled on every player hit.
- **Step motion** — proportional step (`diff × 0.15`) plus a minimum creep, capped at `cpu.speed` px/frame.
- **Rally ramp** — every 6th player hit, CPU speed grows by the preset's `ramp`, capped at `speedCap`, to keep long rallies tense.

## 4. Mode selector (`#difficulty`)

Selector labelled **Mode** in the UI (internal key `#difficulty`). `DIFFICULTIES` presets, applied live via `applyDifficulty()` (safe mid-rally; on game over it refreshes the overlay). Preset keys are unchanged; only the displayed names shifted — old Easy was removed, old Medium is now "Easy", old Hard is "Medium", old Expert is "Hard", and "Human" is now "VS":

| Preset (key) | Shown as | cpuSpeed | reactFrames | aimError | ballSpeed | ramp | speedCap | returnToCenter |
|---|---|---|---|---|---|---|---|---|
| medium | Easy | 3.4 | 24 | 0.25 | 5.5 | 0.1 | 4.2 | false |
| hard | Medium | 4.4 | 12 | 0.12 | 6.5 | 0.15 | 5.2 | true |
| expert | Hard | 7.5 | 3 | 0.03 | 7.5 | 0.2 | 7.5 | true |
| human | VS | — (unused) | — | — | 6.5 | — | — | false |

**`human` = local two-player coop ("VS").** `isCoop()` (`currentDifficulty.value === "human"`) routes the right paddle to `updateP2()` instead of the AI: it's driven by `p2keys` (Arrow Up/Down, Numpad 8/2) with the same 7.5 px/frame feel as the player. Consequences:

- **Input** — in coop, arrow/numpad keys set `p2keys` (right paddle) and W/S stay on the left; in solo everything drives the left paddle. `keyup` clears both sides so a key held across a mode switch can't stick.
- **Paddle momentum** — `paddleDeltaAtHit()` uses `cpu.y - cpu.prevY` for P2 (same as P1) in coop, so a flicking P2 paddle can punch/spin the ball too.
- **CPU logic off** — no reaction delay, aim error, or rally ramp (`paddleHit` skips it; `updateCpu` returns after `updateP2`). The `human` preset's only live field is `ballSpeed` (6.5, same as "Medium").
- **Scoreboard/overlay** — labels swap to "Player 1" / "Player 2" and game-over titles become "PLAYER 1 WINS!" / "PLAYER 2 WINS!" (both `pointScored` and the `applyDifficulty` game-over refresh).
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

Progress is tracked in `progress` (`wins`, `bestDifficulty` = hardest difficulty index ever beaten, `playFrames` = in-point frames) and persisted with the unlocks in `localStorage["pong.cosmetics.v1"]` as `{cosmetics, progress, v}`.

- **Earning** — items unlock at thresholds on `wins`, `beat <difficulty>`, or time played (`playFrames / 60` minutes); checked on every win (`recordWin`) and every 600 ms while a point is in play (`frame` → `checkUnlocks`).
- **Catalog** — `COSMETICS.paddle` / `COSMETICS.field`, each entry `{id, kind, name, desc, unlock:{key, value}}`; colors live in `PADDLE_SKINS` / `FIELD_SKINS`. Classically unlocked; the rest unlock as you play.
- **Selection** — toolbar selects `#paddle-skin` / `#field-skin` (locked entries disabled); the player paddle renders with the selected skin (+ glow), the field with its bg/net colors, the CPU paddle stays classic.
- **Overlay** — the `More` button opens the cosmetics overlay (`showCosmeticsOverlay`): progress readout + every item with its locked/unlocked state. It pauses the match while open and restores state on close; mid-rally unlocks show a toast (`showToast`) instead of interrupting, and match-winning unlocks are appended to the game-over overlay.
- `loadCosmetics()` validates restored data against the catalog (unknown ids dropped, empty lists fall back to `classic`).

## 7. Rendering (Canvas 2D)

- Field bg + net colors come from the selected field skin; player paddle uses its skin color with a glow shadow. The **classic** skins (the defaults) use the site's default color scheme — field `#111`, net `#88b`, paddle `#bff`, ball/trail `#55f` (the gold theme, see §5).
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

- Constants at the top of `game.js`: `PADDLE_W` (12), `PADDLE_H` (90), `PADDLE_MARGIN` (18), `BALL_R` (8), `WIN_SCORE` (7), `ball.speedUp` (0.22), `ball.maxSpeed` (12.5).
- `MOMENTUM` table (paddle-momentum transfer, punch cap, spin factor/decay).
- `DIFFICULTIES` table (CPU + serve behavior per mode, incl. `returnToCenter`).
- `THEMES` table (palette colors).
- `PADDLE_SKINS` / `FIELD_SKINS` / `COSMETICS` tables (cosmetic colors + unlock thresholds).

## 10. Run / verify

- Serve and play: serve the site root (`cd ~/HandyGold75.github.io && python3 -m http.server 8931`) and open `pages/Games/Pong/Pong.html`.
- Syntax check without a browser: `node --check game.js`.
- **No time-sensitive verification:** do not verify by "do X, wait N s, check again" — processing power makes real time between actions unreliable (a 5 s sleep can take several minutes of wall time). Never assume N seconds passed just because you waited. For behavior checks, verify the fact (it did / did not pause) rather than the exact elapsed time; if a precise timing check is required, ask the user first.

