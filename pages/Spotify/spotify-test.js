// Deterministic test harness for pages/Spotify/spotify.js (task 85).
// Stubs just enough DOM / browser API to load the real file (or a generated
// copy with a fake CLIENT_ID), then drives its real logic (auth flow, code
// exchange, token store, /me display, now-playing display (task 106),
// media controls (task 107), poll interval (task 111), refresh, disconnect) through the
// window.__spotify dev hook and the DOM the file builds.
//
// Run: node spotify-test.js
// (the two generated _test_spotify_*.js fixtures are git-ignored; this
// harness is part of the tree, like the games' *-test.js files.)
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ---------------------------------------------------------------- helpers
let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name); }
}
function tick() { return new Promise((r) => setImmediate(r)); }
async function ticks(n) { for (let i = 0; i < (n || 6); i++) await tick(); }

// base64url of a Buffer (for expected SHA-256 challenge values)
function b64u(buf) { return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }

// Build a git-ignored copy of the real spotify.js with a specific CLIENT_ID,
// so the suite tests both the real-id and the placeholder code paths without
// depending on whatever ID is currently committed.
function genFixture(clientIdValue) {
  const src = fs.readFileSync(path.join(__dirname, "spotify.js"), "utf8");
  const patched = src.replace(/var CLIENT_ID = "[^"]*";/, 'var CLIENT_ID = "' + clientIdValue + '";');
  const name = clientIdValue === "PASTE_YOUR_SPOTIFY_CLIENT_ID" ? "_test_spotify_placeholder.js" : "_test_spotify_real.js";
  fs.writeFileSync(path.join(__dirname, name), patched);
  return name;
}

// ---------------------------------------------------------------- element stub
function makeEl(tag) {
  const el = {
    tagName: tag || "div",
    _cls: "",
    textContent: "",
    title: "",
    alt: "",
    src: "",
    type: "",
    disabled: false,
    style: {},
    children: [],
    firstChild: null,
    _listeners: {},
    // form values (the poll-interval select reads .value on change)
    value: "",
    selected: false,
    // the control bars read this to map a click to a fraction of the bar
    getBoundingClientRect() { return { left: 0, width: 200, top: 0, height: 8 }; },
    appendChild(c) { this.children.push(c); if (!this.firstChild) this.firstChild = c; return c; },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      this.firstChild = this.children[0] || null;
      return c;
    },
    replaceChild(newC, oldC) {
      const i = this.children.indexOf(oldC);
      if (i >= 0) this.children[i] = newC;
      this.firstChild = this.children[0] || null;
      return oldC;
    },
    contains(other) {
      // real DOM contains(): true if other is this node or any descendant
      if (other === this) return true;
      return this.children.some((c) => c.contains ? c.contains(other) : c === other);
    },
    setAttribute() {},
    querySelectorAll(sel) {
      // the widget code only ever selects a single class (".spotify-user")
      const want = sel.replace(/^\./, "");
      return el.byClass(want);
    },
    byClass(name) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if ((" " + (c._cls || "") + " ").indexOf(" " + name + " ") >= 0) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
    // ev (e.g. {clientX}) is passed through so bar-click seek/volume can be
    // tested deterministically against getBoundingClientRect() above.
    click(ev) { (this._listeners["click"] || []).forEach((f) => f(ev || {})); },
    change(ev) { (this._listeners["change"] || []).forEach((f) => f(ev || {})); },
    mousedown(ev) { (this._listeners["mousedown"] || []).forEach((f) => f(ev || {})); },
    text() { // recursive text content (buttons can be nested in action rows)
      let s = this.textContent || "";
      for (const c of this.children) s += c.text ? c.text() : (c.textContent || "");
      return s;
    }
  };
  Object.defineProperty(el, "className", {
    get() { return el._cls || ""; },
    set(v) { el._cls = v; }
  });
  // a minimal classList, synced with the className getter/setter above
  el.classList = {
    add(c) { if ((" " + (el._cls || "") + " ").indexOf(" " + c + " ") < 0) el._cls = (el._cls ? el._cls + " " : "") + c; },
    remove(c) { el._cls = (" " + (el._cls || "") + " ").split(" " + c + " ").join(" ").replace(/^\s+|\s+$/g, ""); },
    contains(c) { return (" " + (el._cls || "") + " ").indexOf(" " + c + " ") >= 0; }
  };
  return el;
}
const widget = makeEl("div");
const els = { "spotify-widget": widget };
// the widget element is shared across tests: empty it before each one.
// Poll interval (task 111) persists in localStorage; a stale value must not
// leak between tests, so fresh() also clears the previous sandbox's storage.
function fresh() {
  while (widget.children.length) widget.removeChild(widget.children[0]);
  if (widget._storage) for (const k of Object.keys(widget._storage._d)) delete widget._storage._d[k];
  if (widget._wl) for (const k of Object.keys(widget._wl)) widget._wl[k] = [];
}
// deep button lookup (the Disconnect button is nested in .spotify-actions)
function findBtn(pred) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (c.type === "button" && pred(c)) out.push(c);
      walk(c);
    }
  };
  walk(widget);
  return out[0] || null;
}
// media-control buttons carry an aria-label/title (title = "Shuffle: off" etc.)
function findCtrlBtn(title) { return findBtn((c) => c.title === title); }

// ---------------------------------------------------------------- fetch mock
// Queue entries: {status, body, match?}. An entry with a match is only
// consumed by a call to exactly that URL (so /me and /me/player can be
// queued independently); an entry without match matches any URL (positional,
// as before) and is skipped over when a matched entry is still waiting.
function makeFetch() {
  const calls = [];
  let queue = [];
  const held = []; // "held" responses: resolved only when heldRelease() is called,
  // to simulate an in-flight request (the window in which queued presses land)
  return {
    calls,
    queue,
    heldCount: () => held.length,
    heldRelease: () => { held.splice(0).forEach((release) => release()); },
    fn: (url, opts) => {
      const u = String(url);
      calls.push({ url: u, opts: opts || {}, body: opts && opts.body });
      let idx = -1;
      for (let i = 0; i < queue.length; i++) {
        if (!queue[i].match || queue[i].match === u) { idx = i; break; }
      }
      if (idx < 0) return Promise.reject(new Error("no mock response queued for " + u));
      const next = queue.splice(idx, 1)[0];
      const res = {
        status: next.status,
        ok: next.status >= 200 && next.status < 300,
        json: () => Promise.resolve(next.body)
      };
      if (next.held) return new Promise((resolve) => held.push(() => resolve(res)));
      return Promise.resolve(res);
    }
  };
}

const TOKEN = "https://accounts.spotify.com/api/token";
const ME = "https://api.spotify.com/v1/me";
const PLAYER = "https://api.spotify.com/v1/me/player";
const QUE = "https://api.spotify.com/v1/me/player/queue";

// a queued track for the up-next tests (task 115)
function qitem(name, artist) {
  return {
    id: name, type: "track",
    name: name,
    artists: [{ name: artist }],
    album: { name: "album", images: [{ url: "https://i.s.example/q.jpg" }] }
  };
}
// a GET /me/player/queue body (QueueObject)
function queueResp(items) {
  return { currently_playing: trackState({}).item, queue: items };
}

// a realistic GET /me/player body (CurrentlyPlayingContextObject) for the
// display tests: the item lives at state.item, the position at the top level
function trackState(extra) {
  const base = {
    device: { id: "dev1", name: "Kitchen Sonos", is_active: true },
    is_playing: false,
    progress_ms: 60000,
    item: {
      id: "stairway",
      name: "Stairway To Heaven",
      artists: [{ name: "Led Zeppelin" }],
      album: {
        name: "Led Zeppelin IV",
        images: [
          { url: "https://i.s.example/l.jpg" },
          { url: "https://i.s.example/m.jpg" },
          { url: "https://i.s.example/s.jpg" }
        ]
      },
      duration_ms: 300000
    }
  };
  for (const k in (extra || {})) base[k] = extra[k];
  return base;
}

// ---------------------------------------------------------------- the sandbox
function sandbox(opts) {
  const { fetchMock, search, pathname, clientFile } = opts;

  const storage = {
    _d: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; }
  };
  let assigned = null;
  let curSearch = search || "";   // mirrors the browser: replaceState clears it
  const location = {
    pathname,
    hash: "",                                    // cleanUrl() reads pathname + hash
    get search() { return curSearch; },
    set search(v) { curSearch = v || ""; },
    get href() { return "http://localhost:8931" + pathname + curSearch; },
    assign(u) { assigned = u; },
    replace(u) { assigned = u; }
  };
  const history = {
    replaceState(_s, _t, url) {
      // emulate the browser: a relative url with no "?" clears the query
      if (typeof url === "string") curSearch = url.split("?").length > 1 ? "?" + url.split("?").pop() : "";
    }
  };
  const document = {
    _domReady: null,
    addEventListener(t, f) { if (t === "DOMContentLoaded") this._domReady = f; },
    getElementById(id) { return els[id] || makeEl("div"); },
    createElement(tag) { return makeEl(tag); }
  };
  // window-level listeners (the scrub uses window mousemove/mouseup, task
  // 110). Cleared by fresh() so a stale handler can't fire in the next test.
  const windowListeners = {};
  const window = {
    crypto: {
      getRandomValues(arr) {
        const b = crypto.randomBytes(arr.length);
        for (let i = 0; i < arr.length; i++) arr[i] = b[i];
        return arr;
      },
      subtle: {
        digest: async (_algo, data) => {
          const h = crypto.createHash("sha256").update(Buffer.from(data)).digest();
          return Uint8Array.from(h);
        }
      }
    },
    addEventListener(t, f) { (windowListeners[t] = windowListeners[t] || []).push(f); },
    removeEventListener(t, f) {
      const arr = windowListeners[t];
      if (!arr) return;
      const i = arr.indexOf(f);
      if (i >= 0) arr.splice(i, 1);
    },
    fireWindow(type, ev) { (windowListeners[type] || []).slice().forEach((f) => f(ev || {})); }
  };
  const TextEncoderStub = class {
    encode(s) { return Uint8Array.from(Buffer.from(String(s), "utf8")); }
  };
  const URLSearchParamsStub = URLSearchParams;

  const src = fs.readFileSync(path.join(__dirname, clientFile), "utf8");
  // deterministic fake timers: the widget's poll + 1 s progress ticker
  // register but never fire, so the suite stays deterministic and the node
  // process can exit. (Changing the poll interval re-arms the loop, which
  // triggers ONE immediate poll - the tests queue that extra response.)
  const timers = [];
  const fakeSetInterval = (fn, ms) => { timers.push({ fn, ms, dead: false }); return timers.length; };
  const fakeClearInterval = (id) => { if (id && timers[id - 1]) timers[id - 1].dead = true; };
  // one-shot fakes too (the proactive token refresh, task 108): a REAL Node
  // timer here would keep the process alive for its delay.
  const timeouts = [];
  const fakeSetTimeout = (fn, ms) => { timeouts.push({ fn, ms, dead: false }); return timeouts.length; };
  const fakeClearTimeout = (id) => { if (id && timeouts[id - 1]) timeouts[id - 1].dead = true; };
  const fn = new Function("window", "document", "location", "history", "fetch",
    "localStorage", "btoa", "URLSearchParams", "TextEncoder", "setInterval", "clearInterval",
    "setTimeout", "clearTimeout",
    src + "\n;return window.__spotify;");
  const api = fn(window, document, location, history, fetchMock.fn,
    storage, (s) => Buffer.from(String(s), "binary").toString("base64"),
    URLSearchParamsStub, TextEncoderStub, fakeSetInterval, fakeClearInterval,
    fakeSetTimeout, fakeClearTimeout);
  if (!api) throw new Error("dev hook missing");
  widget._wl = windowListeners; // fresh() clears the previous sandbox's listeners
  widget._storage = storage; // fresh() clears the previous sandbox's storage
  return { api, storage, document, location, history, fetchMock, timers, timeouts,
    fireWindow: (type, ev) => { (windowListeners[type] || []).slice().forEach((f) => f(ev || {})); },
    get assigned() { return assigned; } };
}

// ---------------------------------------------------------------- run
(async function main() {
  console.log("== Spotify auth deterministic tests (real spotify.js) ==");
  // generate the two fixtures from the real spotify.js (git-ignored)
  const realFixture = genFixture("test");
  const placeholderFixture = genFixture("PASTE_YOUR_SPOTIFY_CLIENT_ID");

  // ---- 1: placeholder CLIENT_ID -> "waiting" notice, no connect button ----
  {
    fresh();
    const s = sandbox({ fetchMock: makeFetch(), search: "", pathname: "/pages/Spotify/spotify.html", clientFile: placeholderFixture });
    s.document._domReady();
    await ticks();
    check("placeholder: widget shows waiting notice",
      widget.children.some((c) => c.text().indexOf("Waiting for the Spotify Client ID") >= 0));
    check("placeholder: no Connect button", !findBtn(() => true));
    check("placeholder: no fetch happened", s.fetchMock.calls.length === 0);
  }

  // ---- 2: fresh load with real client id -> Connect button ----
  {
    fresh();
    const s = sandbox({ fetchMock: makeFetch(), search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.document._domReady();
    await ticks();
    check("fresh: Connect Spotify button rendered", !!findBtn((c) => c.textContent === "Connect Spotify"));
    check("fresh: hint says not connected",
      widget.children.some((c) => c.text().indexOf("not connected") >= 0));
  }

  // ---- 3: startAuth builds the correct authorize URL + stores PKCE state ----
  {
    fresh();
    const s = sandbox({ fetchMock: makeFetch(), search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.document._domReady();
    await ticks();
    findBtn((c) => c.textContent === "Connect Spotify").click(); // -> startAuth()
    await ticks();
    const u = new URLSearchParams(s.assigned ? s.assigned.split("?")[1] : "");
    const pending = JSON.parse(s.storage.getItem("hg75_spotify_pkce") || "null");
    check("authorize: location.assign called", !!s.assigned && s.assigned.indexOf("https://accounts.spotify.com/authorize?") === 0);
    check("authorize: client_id = test", u.get("client_id") === "test");
    check("authorize: response_type=code", u.get("response_type") === "code");
    check("authorize: redirect_uri = page url", u.get("redirect_uri") === s.location.href);
    check("authorize: scopes correct", u.get("scope") === "user-read-playback-state user-modify-playback-state");
    check("authorize: code_challenge present + S256", !!u.get("code_challenge") && u.get("code_challenge_method") === "S256");
    check("authorize: state present + matches pending", !!u.get("state") && pending && pending.state === u.get("state"));
    check("authorize: verifier stored, 43..128 chars, url-safe", pending && pending.verifier.length >= 43 && pending.verifier.length <= 128 && /^[A-Za-z0-9\-_]+$/.test(pending.verifier));
    // challenge must equal base64url(sha256(verifier))
    const expect = b64u(crypto.createHash("sha256").update(pending.verifier, "ascii").digest());
    check("authorize: challenge == S256(verifier)", u.get("code_challenge") === expect);
  }

  // ---- 4: callback with valid code+state -> exchange -> stored + /me ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { access_token: "AT1", refresh_token: "RT1", expires_in: 3600 }, match: TOKEN },   // token exchange
      { status: 200, body: { display_name: "HandyGold75", product: "premium", id: "uid1" }, match: ME },     // /v1/me (exchange callback)
      { status: 200, body: { display_name: "HandyGold75", product: "premium", id: "uid1" }, match: ME },     // /v1/me (render confirm)
      { status: 200, body: trackState(), match: PLAYER }                                                            // /me/player (player poll)
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    // seed a pending PKCE state as startAuth would
    s.storage.setItem("hg75_spotify_pkce", JSON.stringify({ verifier: "VER1", state: "STATE1" }));
    s.location.search = "?code=CODE1&state=STATE1";
    s.document._domReady();
    await ticks();

    const tok = JSON.parse(s.storage.getItem("hg75_spotify_token") || "null");
    const prof = JSON.parse(s.storage.getItem("hg75_spotify_profile") || "null");
    check("callback: token exchange POSTed to /api/token", f.calls.length >= 1 && f.calls[0].url === "https://accounts.spotify.com/api/token");
    const body = new URLSearchParams(f.calls[0].body);
    check("callback: exchange body correct (code/verifier/redirect/grant)",
      body.get("grant_type") === "authorization_code" && body.get("code") === "CODE1" &&
      body.get("code_verifier") === "VER1" && body.get("redirect_uri") === s.location.href &&
      body.get("client_id") === "test");
    check("callback: tokens stored (access/refresh)", tok && tok.access === "AT1" && tok.refresh === "RT1");
    check("callback: pending PKCE state cleared", s.storage.getItem("hg75_spotify_pkce") === null);
    check("callback: query string cleaned from URL", s.location.search === "" && s.location.href === "http://localhost:8931/pages/Spotify/spotify.html");
    check("callback: /me called with Bearer AT1", f.calls.filter((c) => c.url === ME).length === 2 && f.calls[1].url === ME && f.calls[1].opts.headers.Authorization === "Bearer AT1");
    check("callback: profile cached", prof && prof.name === "HandyGold75" && prof.product === "premium");
    const userRows = widget.byClass("spotify-user");
    check("callback: exactly one user row on page", userRows.length === 1 && userRows[0].text().indexOf("HandyGold75") >= 0);
    check("callback: Disconnect button present", !!findBtn((c) => c.textContent === "Disconnect"));
  }

  // ---- 5: callback state mismatch -> rejected, no exchange ----
  {
    fresh();
    const s = sandbox({ fetchMock: makeFetch(), search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_pkce", JSON.stringify({ verifier: "VER1", state: "STATE1" }));
    s.location.search = "?code=CODE1&state=EVIL";
    s.document._domReady();
    await ticks();
    check("state mismatch: no token exchange attempted", s.fetchMock.calls.length === 0);
    check("state mismatch: no tokens stored", s.storage.getItem("hg75_spotify_token") === null);
    check("state mismatch: error shown", widget.children.some((c) => c.text().indexOf("did not complete safely") >= 0));
    check("state mismatch: pending cleared", s.storage.getItem("hg75_spotify_pkce") === null);
  }

  // ---- 6: callback error=access_denied -> idle notice + connect again ----
  {
    fresh();
    const s = sandbox({ fetchMock: makeFetch(), search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.location.search = "?error=access_denied";
    s.document._domReady();
    await ticks();
    check("access_denied: no exchange", s.fetchMock.calls.length === 0);
    check("access_denied: cancelled notice + Connect button",
      widget.children.some((c) => c.text().indexOf("cancelled") >= 0) &&
      !!findBtn((c) => c.textContent === "Connect Spotify"));
  }

  // ---- 7: reload with fresh stored token -> username shown, no exchange ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState(), match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.storage.setItem("hg75_spotify_profile", JSON.stringify({ name: "HandyGold75", product: "premium", avatar: null }));
    s.document._domReady();
    await ticks();
    check("reload: no token exchange on fresh load", !f.calls.some((c) => c.url === TOKEN));
    check("reload: /me re-confirmed with stored Bearer", f.calls.filter((c) => c.url === ME).length === 1 && f.calls[0].opts.headers.Authorization === "Bearer AT9");
    const userRows = widget.byClass("spotify-user");
    check("reload: username painted (cached + confirmed)", userRows.length === 1 && userRows[0].text().indexOf("HandyGold75") >= 0);
    // the player poll ran in parallel and rendered the now-playing card
    const np = widget.byClass("np-box")[0];
    const title = np && np.byClass("np-title")[0];
    const art = np && np.byClass("np-artwork")[0];
    check("reload: now-playing card rendered (title + middle artwork)",
      !!title && title.textContent === "Stairway To Heaven" && !!art && art.src === "https://i.s.example/m.jpg");
    const fill = np && np.byClass("np-fill")[0];
    check("reload: progress bar at 20% (60s of 300s)", !!fill && fill.style.width === "20.00%");
    const times = np && np.byClass("np-time");
    check("reload: elapsed/total labels 1:00 / 5:00", !!times && times.length === 2 && times[0].textContent === "1:00" && times[1].textContent === "5:00");
  }

  // ---- 8: reload with expired token + refresh token -> quiet refresh ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { access_token: "AT2", refresh_token: "RT2", expires_in: 3600 }, match: TOKEN }, // refresh
      { status: 200, body: { display_name: "HandyGold75", product: "free" }, match: ME },                  // /v1/me
      { status: 200, body: trackState(), match: PLAYER }                                                   // /me/player
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "OLD", refresh: "RT0", expires: Date.now() - 1000 }));
    s.document._domReady();
    await ticks();
    const body = new URLSearchParams(f.calls[0].body);
    check("refresh: token endpoint used grant_type=refresh_token", f.calls[0].url === "https://accounts.spotify.com/api/token" && body.get("grant_type") === "refresh_token" && body.get("refresh_token") === "RT0");
    const tok = JSON.parse(s.storage.getItem("hg75_spotify_token") || "null");
    check("refresh: new access token stored", tok && tok.access === "AT2" && tok.refresh === "RT2");
    check("refresh: profile loaded with the new token", f.calls.filter((c) => c.url === ME).length === 1 && f.calls[1].opts.headers.Authorization === "Bearer AT2");
  }

  // ---- 9: /me 401 -> refresh once -> retry succeeds (username shown) ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 401, body: {}, match: ME },                                                       // /v1/me first try
      { status: 200, body: { access_token: "AT3", refresh_token: "RT3", expires_in: 3600 }, match: TOKEN }, // refresh (shared)
      { status: 200, body: { display_name: "HandyGold75" }, match: ME },                          // /v1/me retry
      { status: 200, body: { display_name: "HandyGold75" }, match: ME },                          // /v1/me render confirm
      { status: 200, body: trackState(), match: PLAYER }                                          // /me/player poll
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATX", refresh: "RTX", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    check("401: /me retried exactly twice (401, then ok)", f.calls.filter((c) => c.url === ME).length === 2);
    check("401: refresh used stored refresh token", new URLSearchParams(f.calls.filter((c) => c.url === TOKEN)[0].body).get("refresh_token") === "RTX");
    const userRows = widget.byClass("spotify-user");
    check("401: username shown after retry", userRows.length === 1 && userRows[0].text().indexOf("HandyGold75") >= 0);
  }

  // ---- 10: dead refresh (400 invalid_grant) -> tokens cleared, connect again ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 401, body: {}, match: ME },                                                                                   // /v1/me first try
      { status: 400, body: { error: "invalid_grant", error_description: "Refresh token expired" }, match: TOKEN },            // refresh -> dead
      { status: 401, body: {}, match: PLAYER },                                                                                // /me/player first try
      { status: 401, body: { error: "unauthorized" }, match: ME }                                                              // /v1/me retry fails too
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATX", refresh: "RTX", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    check("dead refresh: stored tokens cleared", s.storage.getItem("hg75_spotify_token") === null);
    check("dead refresh: 'session expired' + Connect button shown",
      widget.children.some((c) => c.text().indexOf("session expired") >= 0) &&
      !!findBtn((c) => c.textContent === "Connect Spotify"));
  }

  // ---- 11: Disconnect button clears everything ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75" }, match: ME },
      { status: 200, body: trackState(), match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.storage.setItem("hg75_spotify_profile", JSON.stringify({ name: "HandyGold75" }));
    s.document._domReady();
    await ticks();
    const disc = findBtn((c) => c.textContent === "Disconnect");
    check("disconnect: button found", !!disc);
    if (disc) disc.click();
    check("disconnect: token cleared", s.storage.getItem("hg75_spotify_token") === null);
    check("disconnect: profile cleared", s.storage.getItem("hg75_spotify_profile") === null);
    check("disconnect: back to 'not connected' state",
      widget.children.some((c) => c.text().indexOf("not connected") >= 0));
  }

  // ---- 12: /me/player 404 (no device playing) -> idle line, not an error ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 404, body: {}, match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    const idle = np && np.byClass("np-idle")[0];
    check("404: idle 'Nothing playing' line rendered", !!idle && idle.textContent === "Nothing playing");
    check("404: no error shown, no token cleared",
      !widget.children.some((c) => c.text().indexOf("session expired") >= 0) &&
      s.storage.getItem("hg75_spotify_token") !== null);
    check("404: no card (title) rendered", !(np && np.byClass("np-title")[0]));
  }

  // ---- 13: player poll 401 -> refresh once -> retry with the NEW token ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 401, body: {}, match: PLAYER },                                                  // poll: stale access token
      { status: 200, body: { access_token: "AT4", refresh_token: "RT4", expires_in: 3600 }, match: TOKEN }, // refresh
      { status: 200, body: trackState(), match: PLAYER }                                         // poll: retry
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "OLD", refresh: "RT0", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const playerCalls = f.calls.filter((c) => c.url === PLAYER);
    check("player 401: poll retried exactly twice (401, then ok)", playerCalls.length === 2);
    check("player 401: retry used the refreshed Bearer token",
      playerCalls.length === 2 && playerCalls[1].opts.headers.Authorization === "Bearer AT4");
    const tok = JSON.parse(s.storage.getItem("hg75_spotify_token") || "null");
    check("player 401: new access token stored, no session expiry UI",
      tok && tok.access === "AT4" && !widget.children.some((c) => c.text().indexOf("session expired") >= 0));
  }

  // ---- 14: fmtTime / artwork picking / image sanitization (pure helpers) ----
  {
    const s = sandbox({ fetchMock: makeFetch(), search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    check("fmtTime: 0 -> 0:00", s.api.fmtTime(0) === "0:00");
    check("fmtTime: 65000 -> 1:05", s.api.fmtTime(65000) === "1:05");
    check("fmtTime: 3599000 -> 59:59", s.api.fmtTime(3599000) === "59:59");
    check("fmtTime: null/NaN/negative -> 0:00", s.api.fmtTime(null) === "0:00" && s.api.fmtTime(NaN) === "0:00" && s.api.fmtTime(-5) === "0:00");
    check("artwork: middle image picked (large->small, middle)",
      s.api.playerArtwork(trackState().item) === "https://i.s.example/m.jpg");
    check("artwork: single image falls back to it",
      s.api.playerArtwork({ album: { images: [{ url: "https://x/1.jpg" }] } }) === "https://x/1.jpg");
    check("artwork: no album -> null", s.api.playerArtwork({ name: "t" }) === null);
  }

  // ---- 15: non-https artwork url is dropped (no broken/unsafe img) ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ item: { name: "T", artists: [], album: { name: "A", images: [{ url: "javascript:alert(1)" }, { url: "file:///etc/passwd" }] } } }), match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    const art = np && np.byClass("np-artwork")[0];
    const title = np && np.byClass("np-title")[0];
    check("sanitize: no <img> rendered for non-https artwork", !art);
    check("sanitize: track still renders without artwork", !!title && title.textContent === "T");
  }

  // ---- 16: transport row rendered + play/pause toggles the right call ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ is_playing: true }), match: PLAYER },       // poll 1: playing
      { status: 204, body: null, match: PLAYER + "/pause" },                        // PUT /pause
      { status: 204, body: null, match: PLAYER },                                     // re-poll after pause -> idle
      { status: 204, body: null, match: PLAYER + "/play" },                           // PUT /play
      { status: 200, body: trackState({ is_playing: false }), match: PLAYER }         // re-poll after play -> paused
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    const pauseBtn = findCtrlBtn("Pause");
    check("controls: transport row present (shuffle/prev/pause/next/repeat)",
      !!pauseBtn && !!findCtrlBtn("Previous track") && !!findCtrlBtn("Next track") &&
      !!findCtrlBtn("Shuffle: off") &&
      !!findCtrlBtn("Repeat: off"));
    const volRow = np.byClass("np-row")[1];
    check("controls: volume row present ([-][bar][+])", !!volRow && volRow.children.length === 3 &&
      !!findCtrlBtn("Volume down") && !!findCtrlBtn("Volume up"));
    // playing -> the toggle must PUT /pause (not /play)
    if (pauseBtn) pauseBtn.click();
    await ticks();
    const pauseCall = f.calls.find((c) => c.url === PLAYER + "/pause");
    check("controls: play/pause PUTs /pause when playing", !!pauseCall && pauseCall.opts.method === "PUT");
    await ticks();
    check("controls: re-polled after control (204 rendered idle)",
      widget.byClass("np-idle")[0] && f.calls.filter((c) => c.url === PLAYER).length === 2);
    // now paused -> the button flipped to Play and the toggle PUTs /play
    const playBtn = findCtrlBtn("Play");
    check("controls: button icon flipped to Play when paused", !!playBtn);
    if (playBtn) playBtn.click();
    await ticks();
    const playCall = f.calls.find((c) => c.url === PLAYER + "/play");
    check("controls: play/pause PUTs /play when paused", !!playCall && playCall.opts.method === "PUT");
  }

  // ---- 17: next / previous + seek (buttons, bar click, clamping) ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // poll 1 (300000 ms track, at 60 s)
      { status: 204, body: null, match: PLAYER + "/next" },                                          // POST /next (Feb 2026 API change)
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // re-poll
      { status: 204, body: null, match: PLAYER + "/previous" },                                       // POST /previous
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // re-poll
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=65000" },                         // +5 s seek
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // re-poll
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=55000" },                         // -5 s seek
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // re-poll
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=75000" },                         // bar-click seek (25%)
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // re-poll
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=0" },                             // clamped actSeek(-999)
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER }                        // re-poll
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    findCtrlBtn("Next track").click();
    await ticks();
    // February 2026 Web API: skip next/previous is POST (PUT 405s)
    check("controls: next POSTs /next", f.calls.some((c) => c.url === PLAYER + "/next" && c.opts.method === "POST"));
    findCtrlBtn("Previous track").click();
    await ticks();
    check("controls: prev POSTs /previous", f.calls.some((c) => c.url === PLAYER + "/previous" && c.opts.method === "POST"));
    findCtrlBtn("Seek forward 5 seconds").click();
    await ticks();
    // February 2026 Web API: seek moved from /position to /seek (same param)
    const fwd = f.calls.find((c) => c.url.indexOf(PLAYER + "/seek?position_ms=") === 0 && c.url.indexOf("65000") >= 0);
    check("controls: +5 s seek PUTs /seek?position_ms=65000 (60 s + 5 s)", !!fwd);
    const back = findCtrlBtn("Seek back 5 seconds");
    back.click();
    await ticks();
    check("controls: -5 s seek PUTs position_ms=55000 (60 s - 5 s)", f.calls.some((c) => c.url === PLAYER + "/seek?position_ms=55000"));
    // bar scrub at 25% of a 300000 ms track -> 75000 ms (bar width 200,
    // press at clientX 50, release at the same point = a click-length scrub)
    const bar = np.byClass("np-prog")[0];
    bar.mousedown({ clientX: 50, button: 0 });
    s.fireWindow("mouseup", {});
    await ticks();
    check("controls: bar press-release PUTs /seek?position_ms=75000 (25% of 5:00)", f.calls.some((c) => c.url === PLAYER + "/seek?position_ms=75000"));
    // clamping: actSeek(-999) must be clamped to 0, not a negative ms
    s.api.actSeek(-999);
    await ticks();
    check("controls: actSeek clamps to [0, duration]", f.calls.some((c) => c.url === PLAYER + "/seek?position_ms=0"));
  }

  // ---- 18: volume (bar + steps), shuffle + repeat cycle ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                                      // poll 1
      { status: 204, body: null, match: PLAYER + "/volume?volume_percent=50" },                 // volume bar -> 50
      { status: 200, body: trackState({}), match: PLAYER },                                      // re-poll
      { status: 204, body: null, match: PLAYER + "/volume?volume_percent=60" },                 // volume up -> 60
      { status: 200, body: trackState({}), match: PLAYER },                                      // re-poll
      { status: 204, body: null, match: PLAYER + "/shuffle?state=true" },                        // shuffle on
      { status: 200, body: trackState({}), match: PLAYER },                                      // re-poll
      { status: 204, body: null, match: PLAYER + "/repeat?state=context" },                      // repeat -> context
      { status: 200, body: trackState({ repeat_state: "context" }), match: PLAYER },            // re-poll
      { status: 204, body: null, match: PLAYER + "/repeat?state=track" },                        // repeat -> track
      { status: 200, body: trackState({ repeat_state: "track" }), match: PLAYER },              // re-poll
      { status: 204, body: null, match: PLAYER + "/repeat?state=off" },                          // repeat -> off (cycle closed)
      { status: 200, body: trackState({ repeat_state: "off" }), match: PLAYER }                 // re-poll
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    // volume bar click at 50% -> 50 (the bar shows 50.0% on the next render)
    const volBar = np.byClass("np-prog")[1];
    volBar.click({ clientX: 100 });
    await ticks();
    check("controls: volume bar click PUTs /volume?volume_percent=50", f.calls.some((c) => c.url === PLAYER + "/volume?volume_percent=50"));
    const np2 = widget.byClass("np-box")[0];
    const volFill = np2.byClass("np-prog")[1].children[0];
    check("controls: volume bar now shows 50% (tracks the last value set)", volFill && volFill.style.width === "50.0%");
    findCtrlBtn("Volume up").click();
    await ticks();
    check("controls: volume up PUTs 60 (50 + 1 step)", f.calls.some((c) => c.url === PLAYER + "/volume?volume_percent=60"));
    // shuffle off -> on
    findCtrlBtn("Shuffle: off").click();
    await ticks();
    check("controls: shuffle PUTs /shuffle?state=true", f.calls.some((c) => c.url === PLAYER + "/shuffle?state=true"));
    // repeat cycles off -> context -> track -> off
    findCtrlBtn("Repeat: off").click();
    await ticks();
    check("controls: repeat PUTs state=context", f.calls.some((c) => c.url === PLAYER + "/repeat?state=context"));
    check("controls: repeat button highlighted when active",
      (() => { const b = findCtrlBtn("Repeat: context"); return b && b.className.indexOf("np-on") >= 0; })());
    check("controls: repeat context (all) has NO '1' badge",
      (() => { const b = findCtrlBtn("Repeat: context"); return !b || !b.children.some((c) => c.className === "np-repeat-one"); })());
    findCtrlBtn("Repeat: context").click();
    await ticks();
    check("controls: repeat PUTs state=track", f.calls.some((c) => c.url === PLAYER + "/repeat?state=track"));
    // repeat-one (track) must be visually distinct from repeat-all (context):
    // a "1" badge on the button (task 109)
    check("controls: repeat track shows the '1' badge",
      (() => { const b = findCtrlBtn("Repeat: track");
               return b && b.children.some((c) => c.className === "np-repeat-one" && c.textContent === "1"); })());
    findCtrlBtn("Repeat: track").click();
    await ticks();
    check("controls: repeat PUTs state=off (cycle closed)", f.calls.some((c) => c.url === PLAYER + "/repeat?state=off"));
    check("controls: repeat off shows no '1' badge",
      (() => { const b = findCtrlBtn("Repeat: off"); return !b || !b.children.some((c) => c.className === "np-repeat-one"); })());
  }

  // ---- 19: idle (204) -> controls rendered but disabled ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 204, body: null, match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    const buttons = [];
    (function walk(n) { for (const c of n.children) { if (c.type === "button") buttons.push(c); walk(c); } })(np);
    check("idle: control buttons rendered with the full set (seek + transport + volume)", buttons.length === 9 &&
      findCtrlBtn("Play") && findCtrlBtn("Next track") && findCtrlBtn("Volume down") &&
      findCtrlBtn("Seek back 5 seconds") && findCtrlBtn("Seek forward 5 seconds"));
    check("idle: all control buttons disabled (no active device)", buttons.length === 9 && buttons.every((b) => b.disabled));
    // a 204 poll = nothing playing: no card, idle box
    check("idle: 'Nothing playing' box, no now-playing card", !!np.byClass("np-idle")[0] && !np.byClass("np-title")[0]);
    // the idle state is a box element (div) like .np-card, so its CSS can
    // carry the card's exact dimensions and the controls never shift (task 112)
    const idle = np.byClass("np-idle")[0];
    check("idle: rendered as a box element (div) like the now-playing card", !!idle && idle.tagName === "div");
    // the seek row + times row stay rendered while idle, so nothing below the
    // box moves: an empty dimmed bar and 0:00 / 0:00 labels
    const idleBars = np.byClass("np-prog");
    check("idle: seek + volume bars still rendered (seek bar dimmed/inert)",
      idleBars.length === 2 && idleBars[0].className.indexOf("np-disabled") >= 0);
    const idleTimes = np.byClass("np-time");
    check("idle: times row rendered as 0:00 / 0:00", idleTimes.length === 2 &&
      idleTimes[0].textContent === "0:00" && idleTimes[1].textContent === "0:00");
  }

  // ---- 20: control PUT 401 -> refresh once -> retry (shares the /me 401 path) ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                                       // poll 1
      { status: 401, body: {}, match: PLAYER + "/next" },                                         // POST /next: stale token
      { status: 200, body: { access_token: "AT7", refresh_token: "RT7", expires_in: 3600 }, match: TOKEN },  // refresh
      { status: 204, body: null, match: PLAYER + "/next" },                                       // POST /next retry (new token)
      { status: 200, body: trackState({}), match: PLAYER }                                        // re-poll after control
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "OLD", refresh: "RT0", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    findCtrlBtn("Next track").click();
    await ticks();
    const nextCalls = f.calls.filter((c) => c.url === PLAYER + "/next");
    check("control 401: /next retried exactly twice (401, then ok)", nextCalls.length === 2);
    check("control 401: retry used the refreshed Bearer token",
      nextCalls.length === 2 && nextCalls[1].opts.headers.Authorization === "Bearer AT7");
    check("control 401: no session-expiry UI (refresh succeeded)",
      !widget.children.some((c) => c.text().indexOf("session expired") >= 0));
  }

  // ---- 21: poll interval (task 111) - selectable 1..10 s, persisted, re-arms loop ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                                      // poll 1
      { status: 200, body: trackState({}), match: PLAYER }                                       // immediate re-poll on interval change
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    // the settings row is the 3rd row in the controls block
    const settings = np.byClass("np-settings")[0];
    check("poll: settings row rendered (label + select + label)", !!settings && settings.children.length === 3);
    const sel = settings && settings.children[1];
    check("poll: select is a real <select> element", !!sel && sel.tagName === "select");
    // one option per second 1..10, default 5 s preselected
    check("poll: 10 options, 1 s .. 10 s", sel && sel.children.length === 10 &&
      sel.children.map((o) => o.value).join(",") === "1,2,3,4,5,6,7,8,9,10");
    const defaultOpt = sel && sel.children[4]; // value 5
    check("poll: default 5 s preselected", !!defaultOpt && defaultOpt.selected === true);
    // the first poll timer runs at the default 5000 ms
    const pollTimers = s.timers.filter((t) => !t.dead && t.ms === 5000);
    check("poll: loop initially armed at 5000 ms", pollTimers.length === 1);
    // user picks 2 s -> stored + the loop re-armed at 2000 ms (old timer cleared)
    sel.value = "2";
    sel.change();
    check("poll: 2 stored in localStorage", s.storage.getItem("hg75_spotify_poll") === "2");
    const newTimers = s.timers.filter((t) => !t.dead && t.ms === 2000);
    const oldTimers = s.timers.filter((t) => !t.dead && t.ms === 5000);
    check("poll: loop re-armed at 2000 ms after change", newTimers.length === 1 && oldTimers.length === 0);
    // next load reads the stored value: a fresh sandbox must poll at 2 s, not 5
    const f2 = makeFetch();
    f2.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER }                                       // poll 1
    );
    const s2 = sandbox({ fetchMock: f2, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s2.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s2.storage.setItem("hg75_spotify_poll", "2");
    s2.document._domReady();
    await ticks();
    check("poll: stored 2 s survives reload (loop at 2000 ms)", s2.timers.some((t) => !t.dead && t.ms === 2000));
    // corrupt/invalid stored values fall back to the default 5 s
    s2.storage.setItem("hg75_spotify_poll", "99");
    check("poll: out-of-range stored value clamps back to default 5 s", s2.api.loadPollInterval() === 5);
    s2.storage.setItem("hg75_spotify_poll", "not-a-number");
    check("poll: garbage stored value falls back to default 5 s", s2.api.loadPollInterval() === 5);
  }

  // ---- 22: proactive token refresh (task 108) - one-shot ahead of expiry ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState(), match: PLAYER },
      { status: 200, body: { access_token: "AT_FRESH", refresh_token: "RT_FRESH", expires_in: 3600 }, match: TOKEN }
    );
    // token expires in 30 min -> the proactive refresh is scheduled 20 min
    // out (expiry minus the 10 min margin)
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT_OLD", refresh: "RT_OLD", expires: Date.now() + 30 * 60 * 1000 }));
    s.document._domReady();
    await ticks();
    check("refresh: a one-shot proactive timer is scheduled ~20 min out (30 min - 10 min margin)",
      s.timeouts.length === 1 && Math.abs(s.timeouts[0].ms - 20 * 60 * 1000) < 5000);
    // fire the timer: the refresh endpoint is hit with the refresh token and the
    // new access token is stored - no "Connect again", just a quiet renewal
    s.timeouts[0].fn();
    await ticks();
    const tok = JSON.parse(s.storage.getItem("hg75_spotify_token") || "null");
    check("refresh: firing the timer renews the access token", tok && tok.access === "AT_FRESH" && tok.refresh === "RT_FRESH");
    check("refresh: the renewal used grant_type=refresh_token",
      f.calls.some((c) => c.url === TOKEN && new URLSearchParams(c.body).get("grant_type") === "refresh_token"));
    check("refresh: no session-expiry UI after a successful proactive refresh",
      !widget.children.some((c) => c.text().indexOf("session expired") >= 0));
  }

  // ---- 23: proactive refresh is NOT scheduled when it can't help ----
  {
    // already inside the 10 min margin: the reactive 401 path owns the renewal
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState(), match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT", refresh: "RT", expires: Date.now() + 5 * 60 * 1000 }));
    s.document._domReady();
    await ticks();
    check("refresh: inside the 10 min margin -> no proactive timer (401 path handles it)", s.timeouts.length === 0);
  }
  {
    // no refresh token at all: nothing to renew with
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState(), match: PLAYER }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT", refresh: null, expires: Date.now() + 30 * 60 * 1000 }));
    s.document._domReady();
    await ticks();
    check("refresh: no refresh token -> no proactive timer", s.timeouts.length === 0);
  }

  // ---- 24: scrubbing the timeline (task 110) - drag to seek ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // poll 1 (300000 ms track)
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=225000" },                    // release seek (75%)
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER }                        // re-poll
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const bar = widget.byClass("np-box")[0].byClass("np-prog")[0];
    const fill = bar.children[0];
    const seekCalls = () => f.calls.filter((c) => c.url.indexOf(PLAYER + "/seek?") === 0).length;
    // press at 25% (clientX 50 of a 200px bar): the fill jumps to the pressed
    // position, but NO seek is fired while the button is held
    bar.mousedown({ clientX: 50, button: 0 });
    check("scrub: press moves the fill to 25% immediately", fill.style.width === "25.00%");
    check("scrub: no seek fires while the button is held", seekCalls() === 0);
    // drag across to 75% (clientX 150): the fill follows the pointer, still no seek
    s.fireWindow("mousemove", { clientX: 150 });
    check("scrub: dragging tracks the pointer (fill now 75%)", fill.style.width === "75.00%");
    check("scrub: still no seek while dragging", seekCalls() === 0);
    // release: ONE seek to the release position (75% of 300000 = 225000 ms)
    s.fireWindow("mouseup", {});
    await ticks();
    check("scrub: release PUTs /seek?position_ms=225000 (75% of 5:00)",
      f.calls.some((c) => c.url === PLAYER + "/seek?position_ms=225000"));
    check("scrub: exactly one seek fired (release only)", seekCalls() === 1);
    // after release the listeners are gone: moving the mouse again does nothing
    s.fireWindow("mousemove", { clientX: 10 });
    s.fireWindow("mouseup", {});
    await ticks();
    check("scrub: pointer events are ignored after release", seekCalls() === 1);
  }

  // ---- 25: +/-5 s queue (task 114) - repeated presses all apply, cap 5 ----
  // Without the queue, rapid presses all read the SAME stale progress_ms and
  // target the same absolute position (only the first is audible). The queue
  // applies EVERY press: the first fires immediately, the rest wait while that
  // seek is in flight, and once it resolves the queued presses are batched
  // into ONE more seek. At most seekQueueMax (5) presses wait in the queue,
  // so a 7th rapid press is dropped (6 of 7 apply = 65000, then one 90000).
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ progress_ms: 60000 }), match: PLAYER },                       // poll 1 (300000 ms track)
      { status: 204, body: null, held: true, match: PLAYER + "/seek?position_ms=65000" },             // press 1 (+5 s), HELD = in flight
      { status: 200, body: trackState({ progress_ms: 65000 }), match: PLAYER },                        // re-poll (reflects only the 1st seek)
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=90000" },                          // batch of the 5 queued presses (+25 s)
      { status: 200, body: trackState({ progress_ms: 90000 }), match: PLAYER },                        // re-poll (90 s)
      { status: 204, body: null, match: PLAYER + "/seek?position_ms=85000" },                          // single back press (-5 s)
      { status: 200, body: trackState({ progress_ms: 85000 }), match: PLAYER }                         // re-poll (85 s)
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT11", refresh: "RT11", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const fwd = findCtrlBtn("Seek forward 5 seconds");
    const fwdCalls = () => f.calls.filter((c) => c.url.indexOf(PLAYER + "/seek?position_ms=") === 0);
    // 7 rapid presses: press 1 fires (held), presses 2-6 fill the queue (cap 5), press 7 dropped
    fwd.click(); fwd.click(); fwd.click(); fwd.click(); fwd.click(); fwd.click(); fwd.click();
    // nothing has resolved yet: 1 seek in flight (held), 5 waiting in the queue (at cap)
    check("queue: 7 presses -> 1st seek in flight (held), 5 waiting", fwdCalls().length === 1 && f.heldCount() === 1);
    check("queue: queue capped at 5 pending", s.api.seekQueue.length === 5);
    // the in-flight seek resolves -> re-poll -> the 5 queued presses batch out
    f.heldRelease();
    await ticks();
    check("queue: 6 of 7 presses applied (65000, then batched 90000 = 60 s + 30 s)",
      fwdCalls().map((c) => c.url).join(",") ===
      (PLAYER + "/seek?position_ms=65000") + "," + (PLAYER + "/seek?position_ms=90000"));
    check("queue: 7th press dropped (capped, no 95000)", !f.calls.some((c) => c.url === PLAYER + "/seek?position_ms=95000"));
    check("queue: queue drains to empty", s.api.seekQueue.length === 0);
    // a single press on the backward button still works (one -5 s seek)
    findCtrlBtn("Seek back 5 seconds").click();
    await ticks();
    check("queue: single back press -> /seek?position_ms=85000 (90 s - 5 s)", f.calls.some((c) => c.url === PLAYER + "/seek?position_ms=85000"));
    check("queue: single press still drains to empty", s.api.seekQueue.length === 0);
  }

  // ---- 26: up-next queue + history (task 115/116/117) - display ----
  // GET /me/player/queue -> { currently_playing, queue: [] }; the current
  // track is highlighted between the up-next list and the history (task 116),
  // and the history (up to 3 previous tracks, tracked LOCALLY - no Web API
  // endpoint) is faded + collapsible, hidden by default (task 117).
  {
    fresh();
    const f = makeFetch();
    const A = qitem("Track A", "Artist A"), B = qitem("Track B", "Artist B");
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                                          // poll 1 (initial)
      { status: 200, body: queueResp([A, B]), match: QUE },                                           // queue after poll 1
      { status: 200, body: trackState({}), match: PLAYER },                                           // poll 2 (driven below)
      { status: 200, body: queueResp([A, B]), match: QUE }                                            // queue after poll 2
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const qbox = widget.byClass("np-queuebox")[0];
    check("qdisp: queue box exists and was fetched from /me/player/queue", !!qbox && f.calls.some((c) => c.url === QUE));
    // no history yet (first song of the session): 2 upcoming + the now row,
    // and the History toggle is closed by default (task 117)
    const rows = qbox.byClass("np-q-row");
    check("qdisp: 2 upcoming + 1 now row, history closed by default", rows.length === 3 &&
      qbox.byClass("np-q-hist").length === 0 && qbox.byClass("np-q-hh").length === 1 &&
      qbox.byClass("np-q-hh")[0].text().indexOf("\u25BC") >= 0);
    // the upcoming rows follow the now row (history closed): rows[1] = A, rows[2] = B
    check("qdisp: upcoming titles in order (A then B)", rows[1] && rows[2] &&
      rows[1].text().indexOf("Track A") >= 0 && rows[2].text().indexOf("Track B") >= 0);
    check("qdisp: artist rendered under the title", rows[1].byClass("np-q-artist").length === 1 &&
      rows[1].byClass("np-q-artist")[0].textContent === "Artist A");
    check("qdisp: thumbnail loaded from the album images", rows[1].byClass("np-q-thumb").length === 1 &&
      rows[1].byClass("np-q-thumb")[0].src === "https://i.s.example/q.jpg");
    // the current track: highlighted "Now:" row between the history and
    // the up-next list (task 116); history is closed here, so it is the
    // first row (the upcoming rows follow it)
    const nowRow = qbox.byClass("np-q-now")[0];
    check("qdisp: current row highlighted with a Now: label", !!nowRow &&
      nowRow.byClass("np-q-label").length === 1 && nowRow.byClass("np-q-label")[0].textContent === "Now:");
    check("qdisp: now row shows the current song and sits before the upcoming rows",
      nowRow.text().indexOf("Stairway To Heaven") >= 0 && rows[0] === nowRow);
    // the first poll already triggered the first queue fetch
    check("qdisp: queue fetched once after the first successful poll", f.calls.filter((c) => c.url === QUE).length === 1);
    // drive a second poll: it re-fetches the queue (skip/next support)
    s.api.fetchPlayerState();
    await ticks();
    check("qdisp: queue re-fetched after the next successful poll (2 total)", f.calls.filter((c) => c.url === QUE).length === 2);
    // history appears once the tracker has saved an older song and the user
    // opens the section (task 117)
    s.storage.setItem(s.api.keys.HIST, JSON.stringify([{ id: "Track A", name: "Track A", artists: [{ name: "Artist A" }], album: { name: "a", images: [] } }]));
    s.storage.setItem(s.api.keys.HIST_OPEN, "1");
    s.api.renderQueue();
    const hist = qbox.byClass("np-q-hist");
    check("qdisp: history row shows the previous item when opened", hist.length === 1 && hist[0].text().indexOf("Track A") >= 0);
    // section children: [histBtn, hist, now, Up next, A, B] - history on top
    // renderQueue rebuilt the section above, so re-fetch the now row fresh
    check("qdisp: history on top, current in the middle, upcoming at the bottom",
      qbox.byClass("np-queue")[0].children[0] === qbox.byClass("np-q-hh")[0] &&
      qbox.byClass("np-queue")[0].children[1] === hist[0] &&
      qbox.byClass("np-queue")[0].children[2] === qbox.byClass("np-q-now")[0] &&
      qbox.byClass("np-queue")[0].children[3].textContent === "Up next");
    check("qdisp: 4 rows total (1 history + now + 2 upcoming)", qbox.byClass("np-q-row").length === 4);
  }

  // ---- 27: history tracking (task 117) - track change across polls ----
  // The poll loop notices the item changed: the old song is pushed into the
  // history list (persisted in localStorage, capped at 3, survives reloads).
  {
    fresh();
    const f = makeFetch();
    const newSong = Object.assign({}, trackState({}).item, { id: "NEW", name: "New Song", artists: [{ name: "New Band" }] });
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                                             // poll 1: Stairway
      { status: 200, body: queueResp([]), match: QUE },                                                  // queue 1 (empty)
      { status: 200, body: trackState({ item: newSong }), match: PLAYER },                                // poll 2: New Song
      { status: 200, body: queueResp([]), match: QUE }                                                   // queue 2
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    // after poll 1: current is saved, no history yet
    check("histtrack: first song saved as current", s.storage.getItem(s.api.keys.CUR) &&
      JSON.parse(s.storage.getItem(s.api.keys.CUR)).id === "stairway" && !s.storage.getItem(s.api.keys.HIST));
    // drive poll 2 (the next song): the old song is pushed into the history
    s.api.fetchPlayerState();
    await ticks();
    const hist = s.storage.getItem(s.api.keys.HIST);
    check("histtrack: track change pushes the old song into the history",
      hist && JSON.parse(hist).length === 1 && JSON.parse(hist)[0].name === "Stairway To Heaven");
    check("histtrack: current updated to the new song", JSON.parse(s.storage.getItem(s.api.keys.CUR)).name === "New Song");
    // the queue display shows the old song when the history section is open
    const qbox = widget.byClass("np-queuebox")[0];
    s.storage.setItem(s.api.keys.HIST_OPEN, "1");
    s.api.renderQueue();
    const hrow = qbox.byClass("np-q-hist");
    check("histtrack: display shows the previous track when history is open",
      hrow.length === 1 && hrow[0].text().indexOf("Stairway To Heaven") >= 0);
    check("histtrack: the new (current) song is not repeated in the history", hrow[0].text().indexOf("New Song") < 0);
    // the same song polled again does NOT change the history (no change)
    const before = s.storage.getItem(s.api.keys.HIST);
    s.api.renderPlayer(trackState({ item: newSong }));
    check("histtrack: same-song poll keeps the history unchanged", s.storage.getItem(s.api.keys.HIST) === before);
  }

  // ---- 28: queue edge states (task 115) - empty queue + idle + cap ----
  {
    fresh();
    const f = makeFetch();
    const items = [];
    for (let i = 1; i <= 12; i++) items.push(qitem("T" + i, "Art")); // 12 -> cap 10 + "+2 more"
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                 // poll 1
      { status: 200, body: queueResp(items), match: QUE }                   // 12 upcoming
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const qbox = widget.byClass("np-queuebox")[0];
    // 10 upcoming (capped) + the highlighted now row = 11 rows
    check("qedge: long queue capped at 10 upcoming rows (+ now row)", qbox.byClass("np-q-row").length === 11 &&
      qbox.byClass("np-q-now").length === 1);
    check("qedge: overflow noted as +2 more", qbox.byClass("np-queue-empty").some((n) => n.textContent === "+2 more"));
  }
  {
    // empty queue (no explicit next songs): the section still renders, muted
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },
      { status: 200, body: queueResp([]), match: QUE }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const qbox = widget.byClass("np-queuebox")[0];
    check("qedge: empty queue shows a muted 'Nothing queued' (only the now row)",
      qbox.byClass("np-q-row").length === 1 && qbox.byClass("np-q-now").length === 1 &&
      qbox.byClass("np-queue-empty").some((n) => n.textContent === "Nothing queued"));
  }
  {
    // idle (204, no device playing): no queue fetch, no section at all -
    // and a previously rendered section is cleared by the idle poll
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                  // poll 1: playing
      { status: 200, body: queueResp([qitem("Q1", "A1")]), match: QUE },    // queue 1
      { status: 204, body: null, match: PLAYER }                             // poll 2: stopped
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const qbox = widget.byClass("np-queuebox")[0];
    // while playing: the queue section IS rendered (the fetch happened on poll 1)
    check("qedge: playing -> queue section rendered", qbox.children.length === 1 &&
      qbox.byClass("np-q-title").some((n) => n.textContent === "Q1"));
    // the player stops (204): the section is cleared by the idle poll
    s.api.fetchPlayerState();
    await ticks();
    check("qedge: idle -> section cleared by the 204 poll", qbox.children.length === 0);
    check("qedge: idle -> exactly one queue fetch in total (playing only)", f.calls.filter((c) => c.url === QUE).length === 1);
  }

  // ---- 31: history (task 117) - cap of 3, toggle persistence, skip current ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },
      { status: 200, body: queueResp([]), match: QUE }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const qbox = widget.byClass("np-queuebox")[0];
    // cap: four track changes -> the history keeps at most 3, newest first
    s.api.noteTrackChange({ id: "S2", name: "S2", artists: [] });
    s.api.noteTrackChange({ id: "S3", name: "S3", artists: [] });
    s.api.noteTrackChange({ id: "S4", name: "S4", artists: [] });
    s.api.noteTrackChange({ id: "S5", name: "S5", artists: [] });
    const hist = JSON.parse(s.storage.getItem(s.api.keys.HIST));
    check("hist: capped at 3 entries", hist.length === 3);
    check("hist: newest first (S4, S3, S2)", hist[0].name === "S4" && hist[1].name === "S3" && hist[2].name === "S2");
    // toggle: closed by default; a click opens it and the choice persists
    const hh = qbox.byClass("np-q-hh");
    check("hist: toggle present, closed by default (down arrow)", hh.length === 1 &&
      hh[0].text().indexOf("\u25BC") >= 0 && qbox.byClass("np-q-hist").length === 0);
    hh[0].click();
    check("hist: click opens the section, state persisted as 1", s.storage.getItem(s.api.keys.HIST_OPEN) === "1" &&
      qbox.byClass("np-q-hist").length === 3);
    // rows sit directly below the toggle button (history is on top now)
    check("hist: rows below the toggle, on top of the section", qbox.byClass("np-queue")[0].children[0] === qbox.byClass("np-q-hh")[0] &&
      qbox.byClass("np-queue")[0].children[1] === qbox.byClass("np-q-hist")[0]);
    // display is bottom-to-top: oldest (S2) on top, newest (S4) on the bottom
    check("hist: displayed bottom-to-top (S2 top, S4 bottom)",
      qbox.byClass("np-queue")[0].children[1].text().indexOf("S2") >= 0 &&
      qbox.byClass("np-queue")[0].children[3].text().indexOf("S4") >= 0);
    // a second click closes it again
    qbox.byClass("np-q-hh")[0].click();
    check("hist: second click closes it again, state persisted as 0", s.storage.getItem(s.api.keys.HIST_OPEN) === "0" &&
      qbox.byClass("np-q-hist").length === 0);
    // an entry identical to the current song is skipped (it is the now row)
    s.storage.setItem(s.api.keys.HIST, JSON.stringify([{ id: "stairway", name: "Stairway To Heaven", artists: [] }, { id: "S9", name: "S9", artists: [] }]));
    s.storage.setItem(s.api.keys.HIST_OPEN, "1");
    s.api.renderQueue();
    const hs = qbox.byClass("np-q-hist");
    check("hist: current song is not repeated in the history", hs.length === 1 &&
      hs[0].text().indexOf("S9") >= 0 && hs[0].text().indexOf("Stairway") < 0);
  }

  // ---- 32: previous-song detection (task 119) - rewind moves a history
  // track back to the now-playing section and re-queues the tracks in
  // between (a best-effort display fix; the Web API has no re-queue
  // endpoint). Detected from the poll diff, so it works whether the
  // previous was pressed here or the song was selected outside the page.
  // Scenario: history a/b/c (a oldest), d playing -> next poll b is playing
  // (sanity: c is up next) -> b leaves the history (only a remains), b is
  // the now row, c + d are up next.
  {
    fresh();
    const f = makeFetch();
    const A = qitem("TrackA", "Art"), B = qitem("TrackB", "Art"), C = qitem("TrackC", "Art"), D = qitem("TrackD", "Art");
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },            // poll 1: default track (evicted later)
      { status: 200, body: queueResp([]), match: QUE }                 // empty queue
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATQ", refresh: "RTQ", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    // play A -> B -> C -> D so the tracker holds history c,b,a (newest
    // first) with D as the current track; the default initial track is
    // evicted by the cap of 3.
    s.api.noteTrackChange(A);
    s.api.noteTrackChange(B);
    s.api.noteTrackChange(C);
    s.api.noteTrackChange(D);
    let hist = JSON.parse(s.storage.getItem(s.api.keys.HIST));
    check("rewind: setup - history is c,b,a (newest first)", hist.length === 3 &&
      hist[0].id === "TrackC" && hist[1].id === "TrackB" && hist[2].id === "TrackA");
    // the user presses PREVIOUS (or picks B outside the page): next poll = B
    f.queue.push({ status: 200, body: trackState({ item: B }), match: PLAYER });
    f.queue.push({ status: 200, body: queueResp([]), match: QUE });
    s.api.fetchPlayerState();
    await ticks();
    hist = JSON.parse(s.storage.getItem(s.api.keys.HIST));
    check("rewind: B leaves the history, only A remains", hist.length === 1 && hist[0].id === "TrackA");
    check("rewind: the in-between tracks + the replaced one go to the re-queue (c then d)",
      s.api.rewindQueue().length === 2 && s.api.rewindQueue()[0].id === "TrackC" && s.api.rewindQueue()[1].id === "TrackD");
    const qbox = widget.byClass("np-queuebox")[0];
    const nowRow = qbox.byClass("np-q-now")[0];
    check("rewind: B is the highlighted now row", !!nowRow && nowRow.text().indexOf("TrackB") >= 0);
    const rows = qbox.byClass("np-q-row");
    check("rewind: up next shows C then D (the re-queued tracks first)",
      rows.length === 3 && rows[1].text().indexOf("TrackC") >= 0 && rows[2].text().indexOf("TrackD") >= 0);
    // sanity display: history open -> A sits in the history, B in now
    s.storage.setItem(s.api.keys.HIST_OPEN, "1");
    s.api.renderQueue();
    const histRows = qbox.byClass("np-q-hist");
    check("rewind: only A in the history, B shown as now", histRows.length === 1 &&
      histRows[0].text().indexOf("TrackA") >= 0 && qbox.byClass("np-q-now")[0].text().indexOf("TrackB") >= 0);
    // dedup: the real queue now holds C and D (Spotify re-queued them
    // itself) -> the re-queued [C, D] is dropped, so nothing shows twice.
    f.queue.push({ status: 200, body: trackState({ item: B }), match: PLAYER });
    f.queue.push({ status: 200, body: queueResp([C, D]), match: QUE });
    s.api.fetchPlayerState();
    await ticks();
    const rows2 = qbox.byClass("np-q-row");
    // A (history, open) + B (now) + C, D (real queue) = 4 rows; C and D each
    // appear exactly once - the rewind's [C, D] was deduped against the real
    // queue (without the filter it would show C, D twice -> 6 rows).
    check("rewind: dedup - tracks already queued are not shown twice",
      rows2.length === 4 &&
      rows2.filter((r) => r.text().indexOf("TrackC") >= 0).length === 1 &&
      rows2.filter((r) => r.text().indexOf("TrackD") >= 0).length === 1);
    // a forward change (B -> C) clears the re-queue
    f.queue.push({ status: 200, body: trackState({ item: C }), match: PLAYER });
    f.queue.push({ status: 200, body: queueResp([D]), match: QUE });
    s.api.fetchPlayerState();
    await ticks();
    check("rewind: forward change clears the re-queue", s.api.rewindQueue().length === 0);
  }

  // ---- 29: queue 401 retry (task 115) - same refresh-once path as the poll ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({}), match: PLAYER },                                   // poll 1
      { status: 401, body: {}, match: QUE },                                                  // queue: stale token
      { status: 200, body: { access_token: "ATQ7", refresh_token: "RTQ7", expires_in: 3600 }, match: TOKEN },
      { status: 200, body: queueResp([qitem("Q1", "A1")]), match: QUE }                       // queue retry (new token)
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "OLD", refresh: "RTQ0", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const qCalls = f.calls.filter((c) => c.url === QUE);
    check("q401: queue retried after a 401 (2 calls)", qCalls.length === 2);
    check("q401: retry used the refreshed Bearer token", qCalls.length === 2 && qCalls[1].opts.headers.Authorization === "Bearer ATQ7");
    check("q401: queue rendered after the retry",
      widget.byClass("np-queuebox")[0].byClass("np-q-title").some((n) => n.textContent === "Q1"));
    check("q401: no session-expiry UI (refresh succeeded)",
      !widget.children.some((c) => c.text().indexOf("session expired") >= 0));
  }

  // ---- 30: volume row - hidden when unsupported, synced to the device (task 118) ----
  // /me/player's device object carries supports_volume + volume_percent:
  // supports_volume:false -> the whole volume row is HIDDEN (setting the
  // volume on such a device has no effect); a numeric volume_percent -> the
  // bar syncs to the REAL device level (so +/- steps start from it).
  {
    // (a) device says supports_volume: false -> no volume row at all, but the
    // rest of the controls (and the seek bar) stay
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ device: { id: "d2", name: "Kitchen Sonos", is_active: true, supports_volume: false, volume_percent: 42 } }), match: PLAYER },
      { status: 200, body: queueResp([]), match: QUE }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATV", refresh: "RTV", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    check("volhide: device supports_volume:false -> Volume down/up buttons gone",
      !findCtrlBtn("Volume down") && !findCtrlBtn("Volume up"));
    check("volhide: only the seek bar remains (no volume bar)", np.byClass("np-prog").length === 1);
    check("volhide: transport row is untouched (play/next/shuffle still there)",
      !!findCtrlBtn("Next track") && !!findCtrlBtn("Play") && !!findCtrlBtn("Shuffle: off"));
  }
  {
    // (b) device reports volume_percent: 42 -> the bar syncs to 42.0% and the
    // next step starts FROM the device value (up -> 52), not from a stale 100
    fresh();
    const f = makeFetch();
    const dev = { id: "d3", name: "Living room TV", is_active: true, supports_volume: true, volume_percent: 42 };
    f.queue.push(
      { status: 200, body: { display_name: "HandyGold75", product: "premium" }, match: ME },
      { status: 200, body: trackState({ device: dev }), match: PLAYER },
      { status: 200, body: queueResp([]), match: QUE },
      { status: 204, body: null, match: PLAYER + "/volume?volume_percent=52" },
      { status: 200, body: trackState({ device: dev }), match: PLAYER },
      { status: 200, body: queueResp([]), match: QUE }
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATV", refresh: "RTV", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    const np = widget.byClass("np-box")[0];
    const volFill = np.byClass("np-prog")[1].children[0];
    check("volsync: bar syncs to the device's volume_percent (42.0%, not 100.0%)",
      volFill.style.width === "42.0%");
    findCtrlBtn("Volume up").click();
    await ticks();
    check("volsync: volume up steps from the device value (42 -> 52)",
      f.calls.some((c) => c.url === PLAYER + "/volume?volume_percent=52"));
  }

  // ---------------------------------------------------------------- summary
  console.log("\n" + pass + " passed, " + fail + " failed");
  if (fail > 0) process.exit(1);
})().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(1); });
