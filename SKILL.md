# SKILL.md — how to work on this project

Handoff skills/cheatsheet for anyone (human or agent) touching **handygold75.com**.
If this file and the code disagree, the code wins — then fix this file.

## 0. Non-negotiables (read first)

- **Plain static HTML/CSS/JS only.** No frameworks, no build step, no package.json, no WASM, no server, no proxy. Everything here must deploy by `git push` to GitHub Pages.
- Priorities: **simplicity and maintainability**. The rewrite exists specifically to replace a Go→WASM SPA; do not re-import its architecture, hand-rolled DOM framework, or structure.
- Site must stay self-contained: relative paths only, no CDN dependencies, no external scripts.
- Local working copy: `~/HandyGold75.github.io` — a fork of the original, with `origin` = `HandyGold75-AI/HandyGold75.github.io` (where pushes go) and `upstream` = `HandyGold75/HandyGold75.github.io` (reference only). Old sandbox copies (e.g. `/tmp`, `~/handygold75`, the old `~/Website`) are stale — ignore them.
- Original repo (`upstream`; assets/strings for reference only): https://github.com/HandyGold75/HandyGold75.github.io — do **not** copy structure from it.
- **Task claiming: mark a task `in_progress` before starting work on it.** This is the lock that prevents multiple agents from working on the same task at once — never start an unmarked task, and never touch a task someone else has marked `in_progress` (check it first; if it's stale/abandoned, confirm before taking it over).
- **Commit after every task.** When a task is done, make exactly one git commit for it (see §4.5). **Never bundle multiple tasks in the same commit** — one task = one commit, so each task can be reverted in isolation. A dirty working tree is how changes are lost; never finish a task without committing (except when the task itself produces no file changes).
- **Never force, never push, by default.** Work with **local commits only** — do not push to any remote unless specifically asked to. Never force-push or rewrite shared history unless explicitly approved by the user (state what would be lost and ask first).
- **Every game page has its own skill file.** Each game folder `pages/Games/<Name>/` carries a nested `SKILL.md` that documents how to work on *that game* (its own conventions, controls, state). **Read that game's `SKILL.md` before starting any work on the game page** — do not start coding from the root file alone. (Details in §4.6.)

## 1. Project layout

```
~/HandyGold75.github.io/
├── index.html          # Home (root; paths like docs/style.css, pages/Links/links.html)
├── 404.html            # Redirects to /index.html (meta refresh)
├── CNAME               # www.handygold75.com — do not touch
├── favicon.ico
├── .gitignore
├── docs/               # Shared, non-page files
│   ├── style.css       # THE stylesheet — one shared file for all pages
│   ├── nav.js          # Shared: sidebar toggle, active-page highlight, back-to-top
│   ├── transition.js   # Shared: page in/out max-height animation (all pages include it after nav.js)
│   ├── assets/         # Images, in subfolders named after the page that uses them
│   │   ├── Contact/    # PNG icons: GitHub, Steam, Snapchat, Spotify, KSuite (mail), Signal
│   │   ├── Links/      # PNG icons per link (see LINKS array in pages/Links/links.js)
│   │   └── General/    # Nav.svg sidebar chevron (one icon, flipped in CSS)
│   └── fonts/
│       ├── OpenDyslexic/  # R/B/I/BI .otf — body font
│       └── Hack/          # regular/bold/italic/bolditalic .woff2 — monospace accent
└── pages/              # All pages except index: one folder per page, named after the page
    ├── Links/          # links.html + links.js (data-driven grid, category fold state)
    ├── Contact/        # contact.html (static staggered rows)
    ├── Spotify/        # spotify.html + spotify.js (§4.4 auth done, task 85; widget next)
    └── Games/          # games.html + games.js (hub, data-driven) + games.css
        ├── APong/      # each game = one subfolder: <Name>.html (+ .css, .js)
        └── …           #   plus a nested SKILL.md (game-dev skill, see §4.6)
```

The site itself (excluding the games) is ~1,200 lines; the APong game adds ~1,250 more. Every page follows the same skeleton (copy from any existing page; paths shown for a page in `pages/<Name>/` — root pages use the same names without the `../../` prefix):

```html
<body>
  <script>
    // restore the stored sidebar state BEFORE the sidebar markup below is
    // parsed, so the first paint never flashes the menu open. docs/nav.js
    // finishes the job (it is an external file and cannot run before the
    // first paint, which is exactly what the bright-blue flash was).
    try {
      if (localStorage.getItem("hg75_sidebar_hidden") === "1") {
        document.body.classList.add("sidebar-hidden");
        var _sb = document.getElementById("showhide");
        if (_sb) _sb.setAttribute("aria-label", "Show menu");
      }
    } catch (e) {}
  </script>
  <button id="showhide" class="dark" aria-label="Hide menu"><img src="../../docs/assets/General/Nav.svg" alt=""></button>
  <nav id="sidebar">
    <a class="nav dark" data-page="index.html" href="../../index.html">Home</a>
    <a class="nav dark" data-page="links.html" href="../Links/links.html">Links</a>
    <a class="nav dark" data-page="contact.html" href="../Contact/contact.html">Contact</a>
    <a class="nav dark" data-page="spotify.html" href="../Spotify/spotify.html">Spotify</a>
    <a class="nav dark" data-page="games.html" href="../Games/games.html">Games</a>
  </nav>
  <main id="mainpage">
    <div class="content">
      <h1>Title</h1>
      ...
    </div>
  </main>
  <footer id="footer">
    <span>HandyGold75 - 2022 / 2026</span>
    <button id="backtotop" class="small" type="button">Back to top</button>
  </footer>
  <script src="../../docs/nav.js"></script>
  <!-- page-specific script(s) after nav.js, from the page's own folder -->
  <script src="../../docs/transition.js"></script>  <!-- shared page in/out animation; always last -->
</body>
```

## 2. Design system (keep it)

**Palette** (lifted verbatim from the original, in `docs/style.css` header comment):

| Role | Color |
|---|---|
| page background | `#111` |
| panels | `#222`, `#191919`, `#202020`, `#1F1F1F` |
| accent (buttons, footer bar, default text on dark) | `#55f` |
| light text (links) | `#bff` |
| muted | `#88b` |
| yellow — h1 headings, `#showhide` border, hover | `#fbdf56` (darker variant `#dbbf36`) |
| button hover / pressed | `#66f` / `#bbf` |

**Fonts:** OpenDyslexic for body (registered `@font-face` in style.css, weights R/B/I/BI), Hack as monospace fallback/accents. Font files live in `docs/fonts/`, referenced from `docs/style.css` as `fonts/...` (relative to the CSS file); never swap to web fonts or CDNs.

**Per-page layout contract:**
- Fixed top-left `#showhide` button (46×46, yellow `#dbbf36` border) → toggles `body.sidebar-hidden`.
- Fixed left `#sidebar` (178px, slides out via `translateX(-130%)` when hidden).
- Centered `#mainpage > .content` panel (`max-width: calc(70% + 200px)`, bg `#222`).
- Fixed bottom `#footer` bar, solid blue `#55f`, with back-to-top `.small` button.
- Headings: `h1` = yellow on `#191919`, centered, `border: 4px solid #111`. `h2` = blue on `#202020` (used as clickable category headers on the links page).
- Buttons have the signature "expand" hover (margin/padding shift) — new buttons should use `button`/`.btn` classes, not custom styles.
- ≤600px: sidebar shrinks to 150px, content goes full width. Match the existing media query; don't build new breakpoints casually.

**Existing localStorage keys** (prefix convention `hg75_`):
- `hg75_sidebar_hidden` = `"1"`/`"0"` (nav.js)
- `hg75_folded_cats` = JSON `{ "cat_slug": true }` (links.js)
- New keys: continue the `hg75_` prefix.

## 3. Coding conventions

Match the existing style — it's deliberately plain:

- IIFE per script file: `(function () { ... })();`
- `var`, `function` declarations (ES5-ish); no modules, no arrow-only style, no classes needed.
- All init inside `document.addEventListener("DOMContentLoaded", ...)`; scripts are loaded at end of `<body>`.
- All `localStorage` access wrapped in `try/catch` (private-mode safe).
- External links: `target="_blank" rel="noopener"` always.
- Images: `loading="lazy"` where a list of many is rendered; `alt` text required; icons referenced by relative path from the asset subfolder.
- No inline styles except per-row CSS custom properties where animation order is needed (e.g. `style="--flyout-order:N"` in contact.html).
- All shared styling goes in `docs/style.css` (page-scoped sections already live there: links, contact). New page styles: add a clearly commented section in the same file, or a page-scoped CSS file in the page's own `pages/<Name>/` folder.
- **No time-sensitive verification:** do not verify by "do X, wait N s, check again" — processing power makes real time between actions unreliable (a 5 s sleep can take several minutes of wall time). Never assume N seconds passed just because you waited. For behavior checks, verify the fact (it did / did not pause) rather than the exact elapsed time; if a precise timing check is required, ask the user first.

## 4. Common tasks

### 4.1 Add / edit / reorder a link
Edit the `LINKS` array at the top of `pages/Links/links.js` — that is the single source of truth:

```js
{ cat: "Tools", img: "MyIcon.png", text: "My Tool", url: "https://example.com/" }
```

- `cat` is free text; **a new category appears automatically** in first-use order. No other file changes needed.
- Icon must exist in `docs/assets/Links/` (it is referenced as `../../docs/assets/Links/<img>` from the page). Reuse an existing icon if a suitable one exists.
- Reorder array entries to reorder within a category; categories follow array order.
- Fold state is per-category-slug in localStorage, so renamed categories "reset" fold state (expected).

### 4.2 Add a contact row
`pages/Contact/contact.html` is static. Copy a `.contact_divs left|right` row, increment its `--flyout-order`, and add the PNG icon to `docs/assets/Contact/` if new (referenced as `../../docs/assets/Contact/<icon>`). Left rows: icon left / text right. Right rows: text left / icon right.

### 4.3 Add a new page
1. Create `pages/<Name>/` and put the page files in it: `<name>.html` plus `<name>.css` / `<name>.js` when the page has them (copy `pages/Spotify/spotify.html` as the minimal skeleton).
2. Fix the path prefixes: from a page folder `../../` = site root, `../../docs/` = shared css/js/assets, `../<Other>/` = sibling page. (`index.html` and `404.html` stay at root and use `docs/...` / `pages/...`.)
3. Change `<title>` if desired and the `<h1>`.
4. Add `<a class="nav dark" data-page="<name>.html" href="<relative href>">Label</a>` to **the sidebar of every page** (the sidebar block is duplicated per page — there is no shared include, by design). `data-page` is the bare lowercase filename; `nav.js` matches it against the last segment of the URL automatically. The `dark` class and the inline `sidebar-hidden` restore script in the skeleton are required: they apply the nav's resting state before the first paint, so a page switch/reload never flashes the menu open with raw blue buttons (task 73).
5. Page-specific JS: load after `../../docs/nav.js`, and keep it in the page's own folder. `docs/transition.js` stays the **last** script on every page (page in/out animation; the links page relies on its `hg75-page-in-done` event).

### 4.4 Spotify page (Stage 2, target: `spotify.html`)

Fully client-side plan (owner-approved scope — Spotify only, no Sonos API, no proxy, no server):

1. **Auth: Spotify Authorization Code + PKCE** (OAuth 2.1 for public clients; task 85 implemented this). ⚠️ The original plan here said *implicit grant* — that flow was **retired by Spotify on 2025-11-27** (new apps can't use it), so the page uses the current standard flow instead:
   - `client_id` is public and safe in a static site (it lives in `pages/Spotify/spotify.js` as `CLIENT_ID` — a 32-char hex string from the developer dashboard).
   - Flow: redirect to `https://accounts.spotify.com/authorize?client_id=...&response_type=code&redirect_uri=<this page URL>&scope=...&code_challenge=<S256>&state=<random>`; the PKCE verifier + state go to `localStorage` (`hg75_spotify_pkce`).
   - Spotify redirects back to the same URL with `?code=...&state=...`; the JS verifies `state` (rejects the exchange on mismatch — CSRF protection), then exchanges the code at `POST https://accounts.spotify.com/api/token` **from the browser** — that endpoint answers CORS from our origin (verified), so no server is needed.
   - The URL is cleaned immediately (`history.replaceState`) so codes/tokens never sit in the address bar.
   - **Redirect URIs to register in the Spotify dashboard** (exact list, one per line):
     - `https://www.handygold75.com/pages/Spotify/spotify.html`
     - `http://127.0.0.1:8931/pages/Spotify/spotify.html`
     - `http://localhost:8931/pages/Spotify/spotify.html`
     (The code always redirects back to the page's *current* URL, so whichever is registered is the one used.)
   - ⚠️ **Current state (2026-12-23, owner-confirmed):** only the `https://www.handygold75.com/...` URI is registered — the `127.0.0.1`/`localhost` ones are **not**, and the AI sandbox can't be used for the login anyway (next note), so don't bother adding them.
   - ⚠️ **Sandbox limitation (for AI agents):** the AI sandbox/browser environment **cannot complete the Spotify login** — `accounts.spotify.com` (the consent screen) is unreachable/blocked from it, so any test that needs the real consent screen must be done **live by the owner in a normal browser**. `api.spotify.com` *is* reachable from the sandbox, so once an access token is present the display/controls part can be verified there. To seed a session: complete the login in the owner's own browser, then open **`pages/Spotify/token.html`** (same page works on production and in the sandbox) — it shows the `hg75_spotify_token` value in a plain input, so **copy** it there, open the page on the other browser and **paste** it — edits are saved to localStorage automatically (dev console not needed). The seeded session is valid only until the access token expires (~1 h): the automatic refresh also calls `accounts.spotify.com` (blocked in the sandbox), so a fresh token is needed per testing session. In the owner's own browser no seeding is needed at all — that is where the real login is tested.
   - Scopes requested: `user-read-playback-state` (display) + `user-modify-playback-state` (controls) — auth itself only needs the read scope, but requesting both now avoids a second authorization for the widget tasks.
2. **Store** the tokens in `localStorage` (`hg75_spotify_token` = JSON `{access, refresh, expires}`); on page load, if present, go straight to displaying the profile — the login survives page reloads (task 85). The display name/avatar/product are cached in `hg75_spotify_profile` so the username paints immediately, then `GET /v1/me` confirms.
3. **Poll** `GET https://api.spotify.com/v1/me/player` every 1-10 s with `Authorization: Bearer <token>` (interval is user-selectable, stored in `hg75_spotify_poll`, default 5 s - task 111). Read:
   - `track.name`, `track.artists[].name` (join with ", "), `track.album.name`
   - `track.album.images` (pick an intermediate size; `images` array is large→small)
   - `device.name` (this is how the Sonos device shows up — it is the active device), `device.is_active`
   - `progress_ms`, `duration_ms` → progress bar; `is_playing` → state.
4. **Controls:** `PUT https://api.spotify.com/v1/me/player/play | pause | next | previous` (optional later: volume via `PUT /v1/me/player/volume`, seek via `PUT /v1/me/player/position`).
5. **401 handling (critical):** access tokens expire after ~1 h — but PKCE gives a **refresh token**, so on 401 refresh it (`grant_type=refresh_token`) and retry once. Only if the refresh also fails (revoked, or the app's refresh-token lifetime ran out) clear the stored tokens and show a "Connect again" button that re-runs the authorize flow.
6. **No device connected:** Spotify returns `404` for `/me/player` when nothing is playing → show an idle state ("Nothing playing / Connect a device"), not an error.
7. Keep the **entire widget in one self-contained JS file** (`pages/Spotify/spotify.js` + a `#spotify-widget` container in `pages/Spotify/spotify.html`) so it can be swapped/removed without touching anything else. Auth-widget styles live in `docs/style.css` under the "spotify page" section. Widget icons: a full set of the old site's icon SVGs (play/pause/next/back, seek, volume, shuffle/repeat, power, info, enabled/disabled, yes/no, trash, power/0..9, etc.) is staged locally in `docs/icons_old/` (git-ignored) — copy only the icons the widget actually uses into `docs/assets/Spotify/` when implementing the controls (referenced as `../../docs/assets/Spotify/<icon>.svg` from the page), and drop the rest. Dev/test seam: `window.__spotify` (drivable by a node harness like the games' `__asnake`/`__apong`).
8. Spotify Web API is HTTPS + CORS-enabled → fetch directly from the page origin; GitHub Pages (https) is fine. PKCE (WebCrypto SHA-256 + random bytes) needs a **secure context** — both `https://www.handygold75.com` and `http://localhost` qualify.

### 4.5 Git & deploy

The project is a git repository (branch `main`) with identity `HandyGold75 <IZO@hg75.nl>` (set in `.git/config`, repo-local). `.gitignore` excludes local scratch files (e.g. `_measure.html`) — keep dev-only files out of the tree by ignoring them.

**Commit rule (mandatory):**
1. After **every task is done**, commit: `git add -A && git commit -m "<what the task was>"`.
2. **One task = one commit.** Never combine changes from multiple tasks in a single commit — this keeps every task independently revertible.
3. Commit messages: short, imperative, describe the task (e.g. `Fix homepage text`, not `fix stuff`).
4. Before committing, check `git status` so you don't commit stray scratch files; untracked junk belongs in `.gitignore`, not in history.

**Reverting (the whole point of the commits):**
- See what changed: `git status` (uncommitted), `git diff` (uncommitted diff), `git log --oneline` (history).
- Undo uncommitted changes to a file: `git restore <file>` (or `git checkout -- <file>`).
- Undo a whole task (already committed): `git revert <commit-sha>` — creates a new commit that undoes it; safe, keeps history honest.
- Nuke an uncommitted mistake only: `git restore .` (reverts **all** uncommitted changes — confirm with `git status` first; does not touch history).
- Do **not** use `git reset --hard` on a task's changes — it silently destroys history. `revert` is the default answer.

**Deploy:** both remotes are configured: `origin` = the fork `HandyGold75-AI/HandyGold75.github.io` (push here), `upstream` = the original (reference only — pull from it explicitly, never push to it). `git push` → GitHub Pages picks it up. `CNAME` = `www.handygold75.com` (already correct — don't edit).

- **Local preview:** `cd ~/HandyGold75.github.io && python3 -m http.server 8931` (a server may already be running on 8931 — reuse it; check `curl -sI http://localhost:8931` first, kill with the process's PID if stale).
- Verify in a real browser after changes (pages were browser-verified at build time; keep that bar).

### 4.6 Import a game into the Games hub

Games are developed **elsewhere** (their own project), then imported into the site. Each game lives in its own folder under `pages/Games/`, named after the game:

```
pages/Games/
├── games.html / games.js / games.css   # the hub page itself
├── APong/
│   ├── APong.html    # the game entry — capitalised, matches the folder name
│   ├── style.css     # (or any css/js the game uses — game files keep their own names)
│   ├── game.js
│   └── SKILL.md      # nested skill: how to work on *this game*
```

Import checklist:

1. Copy the game files into `pages/Games/<Name>/` (the folder is the unit of import — move the game in whole, never split its files across the site).
2. The game's entry file is `<Name>.html` inside its own folder (e.g. `APong.html`, not `apong.html` — the site's convention is lowercase filenames; games are the exception because the folder and entry share the game's name).
3. **Fix the path prefixes inside the game files:** from `pages/Games/<Name>/` use `../../../` = site root, `../../../docs/` = shared css/js/assets, `../` = the Games hub, `../<OtherGame>/` = a sibling game. Game-specific css/js stay in the game's own folder.
4. **Add a nav sidebar to the game page** (every page has one — copy the block from the hub `games.html`; the Games entry uses `data-page="games.html"`).
5. **List it on the hub:** add a line to the `GAMES` array at the top of `pages/Games/games.js`:

   ```js
   { name: "APong", folder: "APong", entry: "APong.html", text: "Another game of Pong.", cat: "Arcade" }
   ```

   - `cat` is free text; a new category appears automatically in first-use order (same as the links page). No other hub changes needed.
   - APong ("Another game of Pong", like ASnake = "Another game of Snake") is integrated following exactly this shape (imported from its standalone project; its files keep their original names, and its styles are scoped to `#game`/`.game-wrap` so the shared CSS stays untouched).
6. **Nested SKILL.md rule:** every game folder carries its own `SKILL.md` that documents how to develop *that game* (its own conventions, controls, state). **Before starting any work on a game page, read that game's `SKILL.md` first** — the root file only tells you how the *site* works, not how *that game* works. The nested file is **only** relevant when working on the game itself; site-wide work (the hub, nav, shared css, deploy) uses the root `SKILL.md` and does not need the nested one. If a game's nested SKILL.md and the root disagree, the root wins for anything outside the game folder.
7. Games are self-contained static HTML/CSS/JS like everything else: relative paths only, no build step, no CDN.

### 4.7 Theming a new game

New games — when importing or building them — are themed with the site's **default color scheme** (the §2 palette), not their own palette:

| Role | Color |
|---|---|
| background (page / field) | `#111` |
| surfaces / panels | `#222`, `#191919`, `#202020`, `#1F1F1F` |
| accent (buttons, highlights) | `#55f` |
| light text | `#bff` |
| muted text | `#88b` |
| yellow — headings, glows, highlights | `#fbdf56` (darker `#dbbf36`) |

The game's own elements take their default colors from the same scheme too: field/background, ball or marker, paddles or player, net or grid — all drawn from the colors above (APong's classic paddle/field skins and ball/trail colors are the reference). If a game has a theme selector, its default theme must render this scheme — APong's **gold** theme is the reference (its palette is lifted straight from the site) — and its default field/paddle/ball colors must match it. Do not introduce new palettes; web fonts and CDNs remain out (§2).

## 5. Gotchas / history

- The original site had URL bugs (e.g. `https:discordapp.com` missing slash); this rewrite uses corrected URLs — don't "restore" them.
- The original was a Go/WASM SPA + self-hosted Go backend (Sonos, Tapo plugs, admin). **All of that is intentionally gone**: no Tapo, no admin, no user management, no Sonos-native API. Sonos state will surface only via the Spotify API (the Sonos box appears as the active Spotify device).
- Identity convention: the human is **`HandyGold75 <IZO@hg75.nl>`**; the AI (agent) commits as **`HandyGold75-AI <AI@hg75.nl>`** (no spaces in the username) — never the old identities (`OC@HandyGold75.com`, `HandyGold75-OC`, `anmazo@gmail.com`, `IZO@HandyGold75.com`). Owner's contact for any external references: handle **HandyGold75** everywhere; **current contact email: IZO@hg75.nl** (changed 2026). `contact.html` already uses it.
- Do not add a build tool, task runner, or `node_modules`. "I need npm for X" is a stop signal: find the no-dependency equivalent.
