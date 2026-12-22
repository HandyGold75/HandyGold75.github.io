// Deterministic test harness for pages/Spotify/spotify.js (task 85).
// Stubs just enough DOM / browser API to load the real file (or a generated
// copy with a fake CLIENT_ID), then drives its real logic (auth flow, code
// exchange, token store, /me display, refresh, disconnect) through the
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
    alt: "",
    src: "",
    type: "",
    children: [],
    firstChild: null,
    _listeners: {},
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
    click() { (this._listeners["click"] || []).forEach((f) => f({})); },
    text() { // recursive text content (buttons can be nested in action rows)
      let s = this.textContent || "";
      for (const c of this.children) s += c.text ? c.text() : (c.textContent || "");
      return s;
    }
  };
  Object.defineProperty(el, "className", {
    get() { return this._cls || ""; },
    set(v) { this._cls = v; }
  });
  return el;
}
const widget = makeEl("div");
const els = { "spotify-widget": widget };
// the widget element is shared across tests: empty it before each one
function fresh() {
  while (widget.children.length) widget.removeChild(widget.children[0]);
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

// ---------------------------------------------------------------- fetch mock
function makeFetch() {
  const calls = [];
  let queue = []; // [{status, body}]
  return {
    calls,
    queue,
    fn: (url, opts) => {
      calls.push({ url: String(url), opts: opts || {}, body: opts && opts.body });
      const next = queue.shift();
      if (!next) {
        return Promise.reject(new Error("no mock response queued for " + url));
      }
      return Promise.resolve({
        status: next.status,
        ok: next.status >= 200 && next.status < 300,
        json: () => Promise.resolve(next.body)
      });
    }
  };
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
    }
  };
  const TextEncoderStub = class {
    encode(s) { return Uint8Array.from(Buffer.from(String(s), "utf8")); }
  };
  const URLSearchParamsStub = URLSearchParams;

  const src = fs.readFileSync(path.join(__dirname, clientFile), "utf8");
  const fn = new Function("window", "document", "location", "history", "fetch",
    "localStorage", "btoa", "URLSearchParams", "TextEncoder",
    src + "\n;return window.__spotify;");
  const api = fn(window, document, location, history, fetchMock.fn,
    storage, (s) => Buffer.from(String(s), "binary").toString("base64"),
    URLSearchParamsStub, TextEncoderStub);
  if (!api) throw new Error("dev hook missing");
  return { api, storage, document, location, history, fetchMock,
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
      { status: 200, body: { access_token: "AT1", refresh_token: "RT1", expires_in: 3600 } },   // token exchange
      { status: 200, body: { display_name: "HandyGold75", product: "premium", id: "uid1" } },   // /v1/me (exchange callback)
      { status: 200, body: { display_name: "HandyGold75", product: "premium", id: "uid1" } }    // /v1/me (render confirm)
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
    check("callback: /me called with Bearer AT1", f.calls.length === 3 && f.calls[1].url === "https://api.spotify.com/v1/me" && f.calls[1].opts.headers.Authorization === "Bearer AT1");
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
    f.queue.push({ status: 200, body: { display_name: "HandyGold75", product: "premium" } });
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "AT9", refresh: "RT9", expires: Date.now() + 3600000 }));
    s.storage.setItem("hg75_spotify_profile", JSON.stringify({ name: "HandyGold75", product: "premium", avatar: null }));
    s.document._domReady();
    await ticks();
    check("reload: no token exchange on fresh load", !f.calls.some((c) => c.url === "https://accounts.spotify.com/api/token"));
    check("reload: /me re-confirmed with stored Bearer", f.calls.length === 1 && f.calls[0].opts.headers.Authorization === "Bearer AT9");
    const userRows = widget.byClass("spotify-user");
    check("reload: username painted (cached + confirmed)", userRows.length === 1 && userRows[0].text().indexOf("HandyGold75") >= 0);
  }

  // ---- 8: reload with expired token + refresh token -> quiet refresh ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 200, body: { access_token: "AT2", refresh_token: "RT2", expires_in: 3600 } }, // refresh
      { status: 200, body: { display_name: "HandyGold75", product: "free" } }                 // /v1/me
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "OLD", refresh: "RT0", expires: Date.now() - 1000 }));
    s.document._domReady();
    await ticks();
    const body = new URLSearchParams(f.calls[0].body);
    check("refresh: token endpoint used grant_type=refresh_token", f.calls[0].url === "https://accounts.spotify.com/api/token" && body.get("grant_type") === "refresh_token" && body.get("refresh_token") === "RT0");
    const tok = JSON.parse(s.storage.getItem("hg75_spotify_token") || "null");
    check("refresh: new access token stored", tok && tok.access === "AT2" && tok.refresh === "RT2");
    check("refresh: profile loaded with the new token", f.calls[1] && f.calls[1].opts.headers.Authorization === "Bearer AT2");
  }

  // ---- 9: /me 401 -> refresh once -> retry succeeds (username shown) ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 401, body: {} },                                                                 // /v1/me first try
      { status: 200, body: { access_token: "AT3", refresh_token: "RT3", expires_in: 3600 } },    // refresh
      { status: 200, body: { display_name: "HandyGold75" } },                                    // /v1/me retry
      { status: 200, body: { display_name: "HandyGold75" } }                                      // /v1/me render confirm
    );
    const s = sandbox({ fetchMock: f, search: "", pathname: "/pages/Spotify/spotify.html", clientFile: realFixture });
    s.storage.setItem("hg75_spotify_token", JSON.stringify({ access: "ATX", refresh: "RTX", expires: Date.now() + 3600000 }));
    s.document._domReady();
    await ticks();
    check("401: /me retried exactly twice (401, then ok)", f.calls.filter((c) => c.url === "https://api.spotify.com/v1/me").length === 2);
    check("401: refresh used stored refresh token", new URLSearchParams(f.calls[1].body).get("refresh_token") === "RTX");
    const userRows = widget.byClass("spotify-user");
    check("401: username shown after retry", userRows.length === 1 && userRows[0].text().indexOf("HandyGold75") >= 0);
  }

  // ---- 10: dead refresh (400 invalid_grant) -> tokens cleared, connect again ----
  {
    fresh();
    const f = makeFetch();
    f.queue.push(
      { status: 401, body: {} },
      { status: 400, body: { error: "invalid_grant", error_description: "Refresh token expired" } },
      { status: 401, body: {} } // second /v1/me attempt (retry loop)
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
    f.queue.push({ status: 200, body: { display_name: "HandyGold75" } });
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

  // ---------------------------------------------------------------- summary
  console.log("\n" + pass + " passed, " + fail + " failed");
  if (fail > 0) process.exit(1);
})().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(1); });
