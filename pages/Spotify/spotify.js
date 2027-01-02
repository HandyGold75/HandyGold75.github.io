// HandyGold75 - Spotify page: Spotify account authentication (task 85).
//
// Flow: Spotify "Authorization Code with PKCE" (OAuth 2.1 for public clients).
// Implicit grant (response_type=token) was retired by Spotify for new apps on
// 2025-11-27, so the older plan in SKILL.md 4.4 no longer works.
//
//   1. "Connect"  -> redirect to accounts.spotify.com/authorize with a PKCE
//      code_challenge + a random state; the verifier/state go to localStorage.
//   2. Spotify redirects back to THIS page URL with ?code=...&state=...
//      (code exchange happens in the browser: accounts.spotify.com/api/token
//      answers CORS from our origin, so no server is needed).
//   3. access_token + refresh_token are stored in localStorage
//      (hg75_spotify_token) -> survive page reloads without re-auth.
//   4. On load: if a stored token is valid, we call GET /v1/me to read the
//      user's display name (shown here) and cache it (hg75_spotify_profile).
//      A 401 refreshes the token once (hg75_spotify_token holds a refresh
//      token too, so an expired access token is transparently renewed);
//      if refresh fails (revoked/expired refresh token), the user must
//      connect again.
//   5. "Disconnect" clears everything stored.
//
// No access token ever leaves this page except to api.spotify.com /
// accounts.spotify.com (both HTTPS). The page never logs it anywhere.
//
// The Client ID below is the real one for this site (owner-provided, task 85
//). It is public and safe in a static page. The redirect URIs are registered
// in the Spotify developer dashboard (see SKILL.md 4.4): this page's URL plus
// the local testing ones.

(function () {
  // ---- config ----
  // Spotify app Client ID (from https://developer.spotify.com/dashboard).
  // It is public and safe to ship in a static page (no secret is involved in
  // the PKCE flow). The page renders a "waiting for client id" notice while
  // this is still a placeholder, so the site never shows a broken login link.
  var CLIENT_ID = "5f3d31d94a8c4526a0c9c656235c4385";
  // Scopes for the whole widget (display + controls, SKILL.md 4.4). Auth
  // only needs the first two; keep the rest so the next tasks don't
  // re-authorize the user.
  var SCOPES = [
    "user-read-playback-state",    // read current track / device (display)
    "user-modify-playback-state",  // play / pause / next / previous (controls)
    "user-read-recently-played"    // recently-played history (task 117 rework)
  ];
  var AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
  var TOKEN_URL = "https://accounts.spotify.com/api/token";
  var ME_URL = "https://api.spotify.com/v1/me";
  // Playback: the state is read via GET /me/player (display + controls, tasks
  // 106/107); transport / seek / volume / shuffle / repeat are the matching
  // PUTs on the same path (SKILL.md 4.4). A 404 here just means no device is
  // playing - handled as an idle state, never an error.
  var PLAYER_URL = "https://api.spotify.com/v1/me/player";
  // The up-next queue comes from the matching endpoint (same read scope as
  // the player state). The "history" (previous tracks) is the real recently
  // played feed (see RECENT_URL) - the same data the desktop app shows -
  // rather than something tracked locally (task 117 rework, task 119).
  var QUEUE_URL = "https://api.spotify.com/v1/me/player/queue";
  // Recently played tracks (task 117 rework): the authoritative previous-track
  // history, the same feed the desktop app shows. Needs user-read-recently-
  // played. Items are PlayHistoryObject { track, played_at, context }; we use
  // only the latest few (HIST_MAX) that aren't the current track.
  var RECENT_URL = "https://api.spotify.com/v1/me/player/recently-played";

  // localStorage keys (hg75_ prefix, try/catch wrapped like everywhere else)
  var TOKEN_KEY = "hg75_spotify_token";       // JSON {access, refresh, expires}
  var PROFILE_KEY = "hg75_spotify_profile";   // JSON {name, avatar, product}
  var PENDING_KEY = "hg75_spotify_pkce";      // JSON {verifier, state} while authorizing
  var POLL_KEY = "hg75_spotify_poll";         // the user's poll interval, "1".."10" (s)
  // The previous-track history now comes from the recently-played API, so the
  // local CUR_KEY/HIST_KEY storage is gone. Only the section open/closed choice
  // is still persisted (task 117 rework).
  var HIST_OPEN_KEY = "hg75_spotify_hist_open"; // history section shown? "0"/"1" - task 117

  var api = null; // dev/test seam, assigned at the bottom (window.__spotify)

  // ---- tiny storage helpers (private-mode safe) ----
  function storeGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function storeSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function storeDel(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }
  function loadJson(key) {
    var raw = storeGet(key);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  // ---- randomness (crypto where available, plain fallback otherwise) ----
  function randomBytes(n) {
    var bytes = new Uint8Array(n);
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        window.crypto.getRandomValues(bytes);
      } else {
        for (var i = 0; i < n; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
    } catch (e) {
      for (var j = 0; j < n; j++) bytes[j] = Math.floor(Math.random() * 256);
    }
    return bytes;
  }
  function toBase64Url(bytes) {
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function randomToken(n) {
    return toBase64Url(randomBytes(n));
  }

  // PKCE: code_verifier = 43..128 chars; we use 64 random bytes -> 86 chars.
  function pkceVerifier() {
    return randomToken(64);
  }
  // code_challenge = BASE64URL(SHA256(code_verifier)), method S256.
  function pkceChallenge(verifier) {
    if (window.crypto && window.crypto.subtle) {
      var data = new TextEncoder().encode(verifier);
      return window.crypto.subtle.digest("SHA-256", data).then(function (buf) {
        return toBase64Url(new Uint8Array(buf));
      });
    }
    // Non-secure contexts (not expected: the site is https / localhost).
    return Promise.reject(new Error("WebCrypto unavailable"));
  }

  // ---- token store (the thing that survives page reloads) ----
  // { access: string, refresh: string|null, expires: epoch ms (access token) }
  function loadToken() {
    var t = loadJson(TOKEN_KEY);
    if (!t || !t.access) return null;
    return t;
  }
  function saveToken(t) {
    storeSet(TOKEN_KEY, JSON.stringify(t));
  }
  function clearToken() {
    storeDel(TOKEN_KEY);
    storeDel(PROFILE_KEY);
  }

  function tokenIsFresh(t) {
    // 60 s of slack so an access token that is about to expire counts as
    // expired already (Spotify rejects tokens in their last few seconds).
    return t.expires - 60000 > Date.now();
  }

  // ---- Spotify API calls ----
  function tokenRequest(form) {
    // application/x-www-form-urlencoded body, as the token endpoint expects.
    var body = "";
    for (var k in form) {
      if (!form.hasOwnProperty(k)) continue;
      if (body) body += "&";
      body += encodeURIComponent(k) + "=" + encodeURIComponent(form[k]);
    }
    return fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body,
      redirect: "manual"
    }).then(function (res) {
      // 200 -> token JSON; 4xx -> error JSON; anything else -> opaque
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!data || (data.error && data.error !== "invalid_request" && !data.access_token)) {
          var err = new Error((data && (data.error_description || data.error)) ||
            "Spotify token request failed (" + res.status + ")");
          err.status = res.status;
          throw err;
        }
        if (!data.access_token) {
          var e2 = new Error("Spotify returned no access token");
          e2.status = res.status;
          throw e2;
        }
        return data;
      });
    });
  }

  // POST /api/token with grant_type=refresh_token. Returns the saved shape.
  function refreshAccessToken() {
    var t = loadToken();
    if (!t || !t.refresh) return Promise.reject(new Error("no refresh token"));
    return tokenRequest({
      client_id: CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: t.refresh
    }).then(function (data) {
      var next = {
        access: data.access_token,
        refresh: data.refresh_token || t.refresh, // Spotify may reissue
        expires: Date.now() + (data.expires_in || 3600) * 1000
      };
      saveToken(next);
      return next;
    });
  }

  // ---- authenticated API helper (shared by /me + /me/player) ----
  // Runs an authorized request; on a 401 it refreshes the access token once
  // and retries with the new token. A 401 that survives the refresh means the
  // stored refresh token is dead (revoked / expired) -> the error carries
  // e.dead = true so the UI can offer "connect again".
  function authedFetch(url, opts, retryOn401) {
    var t = loadToken();
    if (!t) return Promise.reject(new Error("not connected"));
    var o = opts || {};
    var h = {};
    for (var k in o.headers) { if (o.headers.hasOwnProperty(k)) h[k] = o.headers[k]; }
    h.Authorization = "Bearer " + t.access;
    return fetch(url, { method: o.method || "GET", headers: h, body: o.body })
      .then(function (res) {
        if (res.status === 401) {
          var e = new Error("unauthorized"); e.status = 401;
          throw e;
        }
        return res;
      })
      .catch(function (e) {
        if (e && e.status === 401 && retryOn401) {
          return refreshOnce()
            .then(function () { return authedFetch(url, opts, false); })
            .catch(function (re) { re.dead = true; throw re; });
        }
        throw e;
      });
  }

  // ---- player state: display + controls (tasks 106 + 107) ----
  // Poll GET /me/player on a user-configurable interval (default 5 s,
  // 1..10 s selectable, task 111): renders the now-playing card. A 404
  // means no device is playing -> idle state, not an error.
  var DEFAULT_POLL = 5;           // seconds, used while nothing is stored
  var playerTimer = null;         // poll interval (setInterval id)
  var progressTimer = null;       // 1 s elapsed-time ticker while playing
  var playerState = null;         // last /me/player body (null = none known)
  var playerBox = null;           // .np-box div (re-rendered in place)
  var refreshTimer = null;        // one-shot proactive token refresh (task 108)
  var REFRESH_MARGIN_MS = 10 * 60 * 1000; // refresh this long BEFORE expiry

  // read + clamp the stored interval: anything that is not an integer in
  // 1..10 seconds falls back to the default
  function loadPollInterval() {
    var v = parseInt(storeGet(POLL_KEY), 10);
    if (!isFinite(v) || v < 1 || v > 10) return DEFAULT_POLL;
    return v;
  }
  function setPollInterval(sec) {
    if (!isFinite(sec) || sec < 1 || sec > 10) return;
    storeSet(POLL_KEY, String(sec));
    if (playerTimer) startPlayer(); // re-arm the loop with the new cadence
  }

  function playerArtwork(track) {
    // tracks carry the album's images; podcast episodes carry their own
    var imgs = track && ((track.album && track.album.images) || track.images);
    if (!imgs || !imgs.length) return null;
    // middle-ish size: the array is large -> small; fall back to the smallest
    return imgs[imgs.length - 2] ? imgs[imgs.length - 2].url : imgs[0].url;
  }

  function fmtTime(ms) {
    if (ms == null || !isFinite(ms) || ms < 0) return "0:00";
    var s = Math.round(ms / 1000);
    return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2);
  }

  function pickImage(url) {
    // Spotify serves the artwork on its own CDN - never trust it blindly.
    return url && /^https:\/\//i.test(url) ? url : "";
  }

  function renderPlayer(state) {
    playerState = state;
    if (!playerBox) return;
    while (playerBox.firstChild) playerBox.removeChild(playerBox.firstChild);
    // /me/player shape (Web API "Get Playback State", CurrentlyPlayingContext
    // Object): the playing item is state.item (track or episode, with
    // name/artists/album/duration_ms inside it); the position is top-level
    // state.progress_ms.
    var t = state && state.item;
    var progMs = (state && typeof state.progress_ms === "number") ? state.progress_ms : 0;
    // an active device means the controls can be used (a 204 poll = none)
    var active = !!(state && state.device && state.device.is_active);
    var idle = !t || !t.name;

    // Top box: the now-playing card, or the idle box. Both states render the
    // SAME full set of rows (box, seek row, times row, controls) and the idle
    // box is sized exactly like the card (task 112), so the buttons never
    // move when the state changes.
    if (idle) {
      // nothing playing (204/404 / no item): a quiet idle state, not an error
      playerBox.appendChild(el("div", "np-idle", "Nothing playing" +
        (state && state.device && state.device.name ? " on " + state.device.name : "")));
    } else {
      var card = el("div", "np-card");
      var art = el("div", "np-art");
      var url = pickImage(playerArtwork(t));
      if (url) {
        var img = document.createElement("img");
        img.src = url;
        img.alt = (t.album && t.album.name ? t.album.name : t.name) + " artwork";
        img.className = "np-artwork";
        art.appendChild(img);
      }
      card.appendChild(art);
      var info = el("div", "np-info");
      var artists = (t.artists || []).map(function (a) { return a.name; }).join(", ");
      info.appendChild(el("p", "np-title", t.name));
      if (artists) info.appendChild(el("p", "np-artist", artists));
      if (t.album && t.album.name) info.appendChild(el("p", "np-album", t.album.name));
      card.appendChild(info);
      playerBox.appendChild(card);
    }

    // timeline row: [-5 s] [bar] [+5 s]. Always rendered (an empty, dimmed
    // bar while idle, no seek handler - same as the volume bar when idle).
    var seekRow = el("div", "np-seekrow");
    seekRow.appendChild(npBtn("SeekBackward", "Seek back 5 seconds", !active, function () {
      actSeekOffset(-5000);
    }));
    var prog = el("div", "np-prog" + (active ? "" : " np-disabled"));
    var fill = el("div", "np-fill");
    prog.appendChild(fill);
    if (active) {
      prog.title = "Seek";
      wireSeekBar(prog); // a press (or hold + drag) scrubs the track (task 110)
    }
    seekRow.appendChild(prog);
    seekRow.appendChild(npBtn("SeekForward", "Seek forward 5 seconds", !active, function () {
      actSeekOffset(5000);
    }));
    playerBox.appendChild(seekRow);
    // times row: always rendered (0:00 / 0:00 while idle)
    var times = el("div", "np-times");
    times.appendChild(el("span", "np-time", fmtTime(idle ? 0 : progMs)));
    times.appendChild(el("span", "np-time", fmtTime(idle ? 0 : (t.duration_ms || 0))));
    playerBox.appendChild(times);
    if (!idle) setBar(fill, progMs, t.duration_ms);
    buildControls(state, active);
    if (state.is_playing) {
      // ticker: advance the elapsed label once per second while playing, so
      // the display is smooth between 5 s polls. Each ticker is bound to the
      // exact state object that spawned it - the next render stores a new
      // state, which kills the old ticker (track change or pause alike).
      if (progressTimer) clearInterval(progressTimer);
      var startAt = Date.now() - progMs;
      progressTimer = setInterval(function () {
        if (playerState !== state) return; // superseded by a newer poll
        var lbls = playerBox.querySelectorAll(".np-time");
        if (lbls[0]) lbls[0].textContent = fmtTime(Date.now() - startAt);
      }, 1000);
    }
  }

  function setBar(fill, progMs, durMs) {
    if (!fill || !durMs) return;
    var pct = Math.max(0, Math.min(1, (progMs || 0) / durMs));
    fill.style.width = (pct * 100).toFixed(2) + "%";
  }

  // Wire the timeline bar for scrubbing (task 110): a press seeks on release;
  // a hold + drag tracks the pointer (local fill feedback only - no network
  // per pixel) and commits ONE seek to the release position. The bar's rect
  // and the track duration are captured at press time, so a mid-drag re-render
  // can't invalidate the computation, and the drag keeps working even if a
  // poll re-renders the bar underneath it.
  function wireSeekBar(prog) {
    var dragging = false, rect = null, dur = 0, lastFrac = 0;
    function onMove(ev) {
      if (!dragging || !rect || !rect.width || !dur) return;
      var frac = (ev.clientX - rect.left) / rect.width;
      lastFrac = Math.max(0, Math.min(1, frac));
      var fill = prog.firstChild; // the .np-fill inside the bar
      if (fill) fill.style.width = (lastFrac * 100).toFixed(2) + "%";
    }
    function onUp() {
      if (!dragging) return;
      dragging = false;
      prog.classList.remove("np-dragging");
      prog.title = "Seek";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      actSeek(lastFrac * dur); // the single seek: release position + re-poll
    }
    prog.addEventListener("mousedown", function (ev) {
      var it = playerState && playerState.item;
      if (!it || !it.duration_ms) return;
      if (ev.button != null && ev.button !== 0) return; // left button only
      if (ev.preventDefault) ev.preventDefault(); // no text select while scrubbing
      rect = prog.getBoundingClientRect();
      if (!rect || !rect.width) return;
      dur = it.duration_ms;
      dragging = true;
      prog.classList.add("np-dragging");
      prog.title = "";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      onMove(ev); // reflect the pressed position immediately
    });
  }

  // One poll: get the state and render it. A 204 ("Playback not available
  // or active" - the API's no-device answer; 404 treated the same, as some
  // older responses used it) renders the idle state; the interval keeps
  // running so playback is picked up automatically when a device plays.
  // Returns the re-poll promise so a control call's .then(fetchPlayerState)
  // waits for the state to refresh before it resolves (e.g. the +/-5 s queue
  // re-flush reads a FRESH progress_ms for the next batch, not a stale one).
  function fetchPlayerState() {
    return authedFetch(PLAYER_URL, {}, true).then(function (res) {
      if (res.status === 204 || res.status === 404) {
        renderPlayer({});
        renderQueue(); // no active device: clear any stale queue rows (task 115)
        return null;
      }
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok || !data) {
          var e = new Error("Spotify playback state failed (" + res.status + ")");
          e.status = res.status;
          throw e;
        }
        renderPlayer(data);
        triggerQueue(); // a skip/next/new track should refresh the queue now (task 115)
        return data;
      });
    }).catch(function (e) {
      onPlayerError(e);
    });
  }

  function onPlayerError(e) {
    if (e && (e.dead || e.status === 401 || /unauthorized/i.test(e.message))) {
      // the refresh token was rejected/expired: the session is over
      clearToken();
      stopPlayer();
      show("error", "Your Spotify session expired. Connect again.", "connect");
      return;
    }
    // network / 5xx: transient - keep the last display, no alarm
    if (typeof console !== "undefined" && console.warn) console.warn("player poll failed:", e && (e.message || e));
  }

  function stopPlayer() {
    if (playerTimer) { clearInterval(playerTimer); playerTimer = null; }
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    if (queueTimer) queueTimer = null; // an in-flight queue fetch won't re-render
    queueBox = null;
  }

  // Start the poll loop (idempotent - called from render() once connected).
  // Guards: needs a #spotify-widget container and a stored token.
  function startPlayer() {
    if (!playerBox || !loadToken()) return;
    if (playerTimer) clearInterval(playerTimer);
    playerTimer = setInterval(fetchPlayerState, loadPollInterval() * 1000);
    fetchPlayerState();
    scheduleRefresh(); // proactively renew the token before it dies (task 108)
  }

  // Proactively refresh the access token while the tab is open (task 108), so
  // it never lapses into "Connect again". It is a one-shot set for the moment
  // the stored token expires (minus a 10 min margin); it fires at most once
  // per expiry. refreshOnce() is single-flight, so this never double-refreshes
  // against the reactive 401 path. On failure nothing is cleared - the poll /
  // control 401 retry (refreshOnce there) is the fallback, and a genuinely
  // dead refresh token is what finally shows "Connect again".
  function scheduleRefresh() {
    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
    var t = loadToken();
    if (!t || !t.refresh || !isFinite(t.expires)) return;
    var delay = (t.expires - REFRESH_MARGIN_MS) - Date.now();
    if (delay < 1000) return; // already inside the margin: let the 401 path do it
    refreshTimer = setTimeout(function () {
      refreshTimer = null;
      // the profile cache is kept: it belongs to the account, not the token
      refreshOnce().catch(function () {
        // silent here - the 401 retry handles the real decision
      });
    }, delay);
  }

  // ---- up-next queue + previous track (task 115, rework 117) ----
  // Upcoming songs: GET /me/player/queue -> { currently_playing, queue: [] }.
  // The "previous tracks" (history) are the REAL recently-played feed -
  // GET /me/player/recently-played, the same data the desktop app shows - so
  // nothing is tracked locally and nothing is ever re-queued by the page:
  // when "previous" is pressed anywhere, Spotify itself re-queues the
  // skipped tracks, and the display just mirrors the real queue. Both are
  // refetched after every successful player poll, so a skip/next updates the
  // display without waiting for the next interval tick.
  var QUEUE_STEP = 10;          // rows per "page" of the display (task 122
                                // follow-up): the first load shows rows 1..10,
                                // each "+N more" click reveals the next 10
                                // (11..20, 21..30, ...). The paging is purely
                                // in the display - the API call is a single
                                // plain GET /me/player/queue (its spec takes
                                // NO query parameters: no limit, no offset),
                                // so the whole queue is fetched at once and
                                // only the window into it grows per click.
  var HIST_MAX = 3;             // how many previously played tracks to keep
  var queueBox = null;          // the .np-queuebox div (renderQueue paints it)
  var queueCache = null;        // last queue array (stale until the next fetch)
  var queueTimer = null;        // in-flight fetchQueue promise (null = idle)
  var recCache = null;          // last recently-played track array (or null)
  var recTimer = null;          // in-flight fetchRecent promise (null = idle)
  var queueShown = 0;           // upcoming rows currently displayed (task 122
                                 // follow-up): the display is the queue's first
                                 // queueShown rows; a fresh read sets it to the
                                 // first page (1..10), each "+N more" click
                                 // grows it by one page (11..20, 21..30, ...)

  // wire the queue section into the widget (called from render() when connected).
  // The queue is NOT fetched here: the first SUCCESSFUL player poll triggers
  // the first fetch (a 204 / idle poll clears the section instead), so we
  // never hit /queue when nothing is playing.
  function setupQueue(q) {
    queueBox = q;
  }

  // Refetch the queue and the recently-played history together (task 117
  // rework): both are re-read after every successful player poll. One at a
  // time. Errors are swallowed here on purpose: the player poll owns the
  // session decision (401 -> refresh -> "Connect again"), and a failed
  // sub-fetch just keeps the last display - the next poll retries.
  function triggerQueue() {
    if (!playerBox || !loadToken() || queueTimer) return;
    queueTimer = fetchQueue().then(function () {
      queueTimer = null;
      if (!queueBox) return null;
      return fetchRecent().then(function () {
        if (queueBox) renderQueue(); // both fresh -> render once
      }).catch(function () {
        if (queueBox) renderQueue(); // history failed: keep the last, still show the queue
      });
    }).catch(function () {
      queueTimer = null; // transient: keep the display, next poll retries
    });
  }

  function fetchQueue() {
    // A FRESH read (every player poll): the whole up-next queue in ONE plain
    // GET /me/player/queue (task 122 follow-up - the endpoint's spec takes
    // no query parameters), then the display window resets to the first page
    // (rows 1..10). The queue is re-read from the top each poll - it is the
    // authoritative "what's up next" list - so an expanded view resets to
    // page 1; the "+N more" button re-extends it.
    return queueFetch().then(function () {
      queueShown = Math.min(QUEUE_STEP, items_length());
      return queueShown;
    });
  }

  // One /queue read: the QueueObject { currently_playing, queue } - the
  // queue is a plain array with no paging/total fields, so the fetch simply
  // replaces the cache; the display window (queueShown) is owned by its
  // caller (fetchQueue sets the first page, the "+N more" click extends it).
  // 204/404 (no active device) is a normal empty queue, not an error.
  function queueFetch() {
    return authedFetch(QUEUE_URL, {}, true).then(function (res) {
      if (res.status === 204 || res.status === 404) {
        queueCache = [];
        queueShown = 0;
        return null;
      }
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok || !data) {
          var e = new Error("Spotify queue failed (" + res.status + ")");
          e.status = res.status;
          throw e;
        }
        queueCache = data.queue && data.queue.length ? data.queue : [];
        // the window may never exceed the queue (a track finished / the
        // queue shrank since the previous read)
        if (queueShown > queueCache.length) queueShown = queueCache.length;
        return queueCache;
      });
    });
  }

  // Recently played: the previous-track history (task 117 rework). Items are
  // newest first; only track entries are kept, so the latest HIST_MAX non-
  // current tracks are enough for the display. Errors (401 -> refresh once
  // like the player poll, 403 missing scope, 429 rate limit, network) are
  // swallowed on purpose: a failed fetch keeps the last display and the next
  // poll retries - the player poll owns the session decision.
  function fetchRecent() {
    return authedFetch(RECENT_URL + "?limit=" + HIST_MAX, {}, true).then(function (res) {
      if (res.status === 204 || res.status === 404) {
        recCache = []; // no active device -> nothing played yet
        return null;
      }
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok || !data) {
          var e = new Error("Spotify recently-played failed (" + res.status + ")");
          e.status = res.status;
          throw e;
        }
        var out = [];
        var items = data.items || [];
        for (var i = 0; i < items.length; i++) {
          var tr = items[i] && items[i].track;
          if (tr && tr.id && tr.name) out.push(tr);
        }
        recCache = out;
        return recCache;
      });
    });
  }

  // Refetch the recently-played history, one at a time (same single-flight
  // pattern as the queue); errors are swallowed, the next poll retries.
  function triggerRecent() {
    if (!playerBox || !loadToken() || recTimer) return;
    recTimer = fetchRecent().then(function () {
      recTimer = null;
      if (queueBox) renderQueue();
    }).catch(function () {
      recTimer = null; // transient / missing scope: keep the display
    });
  }

  function renderQueue() {
    if (!queueBox) return;
    while (queueBox.firstChild) queueBox.removeChild(queueBox.firstChild);
    var t = playerState && playerState.item;
    if (!t || !t.name) return; // no current track -> no section at all
    var items = queueCache || [];

    var sec = el("div", "np-queue");
    // Layout (top to bottom, owner's order): history, current, upcoming.
    // History (task 117 rework): the 3 most recently played tracks from the
    // recently-played API (recCache, newest first) - the same feed the desktop
    // app shows. Faded + collapsible, hidden by default; the user's choice
    // persists. Entries identical to the current song are skipped (it is the
    // highlighted row below). Displayed BOTTOM TO TOP: the 3rd-last track on
    // top, the last played on the bottom (closest to the now row).
    var hist = recCache;
    if (!Array.isArray(hist)) hist = [];
    var histRows = [];
    for (var j = 0; j < hist.length && histRows.length < HIST_MAX; j++) {
      var h = hist[j];
      if (h && h.name && String(h.id) !== String(t.id)) histRows.push(h);
    }
    var histOpen = storeGet(HIST_OPEN_KEY) === "1";
    var histBtn = el("button", "np-q-hh", (histOpen ? "\u25B2 " : "\u25BC ") + "History");
    histBtn.type = "button";
    histBtn.title = "Show/hide previously played tracks";
    histBtn.setAttribute("aria-expanded", String(histOpen));
    histBtn.addEventListener("click", function () {
      storeSet(HIST_OPEN_KEY, histOpen ? "0" : "1");
      renderQueue();
    });
    sec.appendChild(histBtn);
    if (histOpen) {
      if (histRows.length) {
        // bottom-to-top: oldest on top, newest (last played) on the bottom
        for (var k = histRows.length - 1; k >= 0; k--) {
          sec.appendChild(queueRow(histRows[k], "hist"));
        }
      } else {
        sec.appendChild(el("div", "np-queue-empty", "No previous tracks yet"));
      }
    }
    // the current track, highlighted (task 116) - between the history and
    // the up-next list, so it sits in the queue display, not just the card.
    sec.appendChild(queueRow(t, "now"));
    // upcoming songs: the REAL queue, rendered as-is (task 117 rework). The
    // page never adds tracks to it - when "previous" is pressed anywhere,
    // Spotify re-queues the skipped tracks itself, so the raw queue already
    // reflects that and nothing can appear twice. No section header: the
    // highlighted now row and the rows after it read as the queue on their
    // own (task 121).
    if (items.length) {
      // task 122 follow-up: windowed paging. The display shows rows 1..n with
      // n = queueShown: a fresh load shows the first QUEUE_STEP rows (1..10),
      // and each "+N more" click grows the window by one page (11..20, 21..30,
      // ...). The whole queue is already in the cache (one plain /queue read),
      // so paging is a local window into it. The "+N more" button is offered
      // while MORE rows sit beyond the window; once the window covers the
      // whole queue (a short queue, or the last page) it is gone.
      var n = Math.min(queueShown, items.length);
      for (var i = 0; i < n; i++) sec.appendChild(queueRow(items[i], ""));
      if (items.length > n) {
        sec.appendChild(queueMore());
      }
    } else {
      sec.appendChild(el("div", "np-queue-empty", "Nothing queued"));
    }
    queueBox.appendChild(sec);
  }

  // the "+N more" button under the up-next list (task 122 follow-up):
  // rendered while MORE rows sit beyond the current display window. N = the
  // rows the next click reveals (one page, QUEUE_STEP rows, or fewer for the
  // last page). The whole queue is already fetched (one plain /queue read),
  // so the click is local - it widens the window by one page and re-renders;
  // the button disappears once the window covers the whole queue.
  function queueMore() {
    var extra = Math.min(QUEUE_STEP, items_length() - queueShown);
    var more = el("button", "np-queue-empty np-queue-more",
      "+" + extra + " more");
    more.type = "button";
    more.title = "Load more queued tracks";
    more.addEventListener("click", function () {
      queueShown = Math.min(items_length(), queueShown + QUEUE_STEP);
      renderQueue(); // the next page / the smaller "+N" / nothing left
    });
    return more;
  }
  // the rows in the last /queue read (the whole up-next queue)
  function items_length() { return queueCache ? queueCache.length : 0; }

  // one row: [thumbnail] title / artist. kind: "" upcoming, "now" the
  // highlighted current track (task 116), "hist" a previous one (faded).
  function queueRow(item, kind) {
    var cls = kind === "now" ? " np-q-now" : (kind === "hist" ? " np-q-hist" : "");
    var row = el("div", "np-q-row" + cls);
    if (kind === "now") row.appendChild(el("span", "np-q-label", "Now:"));
    var url = pickImage(playerArtwork(item));
    if (url) {
      var img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.title = item.name;
      img.className = "np-q-thumb";
      row.appendChild(img);
    } else {
      row.appendChild(el("div", "np-q-thumb np-q-ph"));
    }
    var info = el("div", "np-q-info");
    info.appendChild(el("p", "np-q-title", item.name || ""));
    var artists = (item.artists || []).map(function (a) { return a.name; }).join(", ");
    if (artists) info.appendChild(el("p", "np-q-artist", artists));
    row.appendChild(info);
    return row;
  }

  // ---- media controls (task 107) ----
  // The Web API control calls are PUTs with QUERY PARAMETERS (no bodies):
  //   /play  /pause  /next  /previous
  //   /position?position_ms=N     /volume?volume_percent=N (0..100)
  //   /shuffle?state=true|false   /repeat?state=off|context|track
  // The volume bar's truth is the DEVICE (task 118): /me/player reports
  // device.volume_percent + device.supports_volume, so the bar syncs to the
  // real device level when one is reported, and the whole volume row is
  // hidden when the device explicitly cannot be volume-controlled (setting
  // it there has no effect). Buttons use the local icon set shipped in
  // docs/assets/Spotify/; everything is rebuilt on each poll so the
  // icons/states always match the freshest state.
  var ICON_DIR = "../../docs/assets/Spotify/";
  var playerVolume = 1;         // 0..1; follows device.volume_percent when reported

  // a small icon button for the control rows (disabled = not clickable)
  function npBtn(icon, label, disabled, onClick) {
    var b = el("button", "np-btn" + (disabled ? " np-disabled" : ""));
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    if (disabled) b.disabled = true;
    var img = document.createElement("img");
    img.src = ICON_DIR + icon + ".svg";
    img.alt = "";
    b.appendChild(img);
    b.addEventListener("click", onClick);
    return b;
  }

  // transport row (shuffle | prev | play-pause | next | repeat) + volume row
  function buildControls(state, active) {
    var ctrl = el("div", "np-ctrls");
    var shuffleOn = !!(state && state.shuffle_state);
    var repeatMode = (state && state.repeat_state) || "off";
    var playing = !!(state && state.is_playing);

    var r1 = el("div", "np-row");
    var sh = npBtn("Shuffle", "Shuffle: " + (shuffleOn ? "on" : "off") +
      (state && state.smart_shuffle ? " (smart shuffle)" : ""), !active, function () {
      actShuffle(!shuffleOn);
    });
    if (shuffleOn) sh.className += " np-on";
    r1.appendChild(sh);
    r1.appendChild(npBtn("Back", "Previous track", !active, actPrev));
    r1.appendChild(npBtn(playing ? "Pause" : "Play", playing ? "Pause" : "Play", !active, actPlayPause));
    r1.appendChild(npBtn("Next", "Next track", !active, actNext));
    var rp = npBtn("Repeat", "Repeat: " + repeatMode, !active, actRepeatCycle);
    if (repeatMode !== "off") rp.className += " np-on";
    // repeat-one (track) vs repeat-all (context): the API has three states
    // (off/context/track) but only one icon, so repeat-one gets a small "1"
    // badge (like the reference player) - the two on-states must look
    // different or the cycle is not visible (task 109).
    if (repeatMode === "track") {
      var b = document.createElement("span");
      b.className = "np-repeat-one";
      b.textContent = "1";
      rp.appendChild(b);
    }
    r1.appendChild(rp);
    ctrl.appendChild(r1);

    // volume row: [-] [click the bar to set] [+]. HIDDEN when the device
    // says supports_volume: false (the row would be dead there, task 118);
    // when the device reports a volume, the bar is synced to it, so the +/-
    // steps and bar clicks start from the REAL level, not a stale local one.
    var dev = state && state.device;
    var volPct = (dev && typeof dev.volume_percent === "number" &&
      dev.volume_percent >= 0 && dev.volume_percent <= 100) ? dev.volume_percent : null;
    if (!(dev && dev.supports_volume === false)) {
      if (volPct !== null) playerVolume = volPct / 100; // sync to the device
      var r2 = el("div", "np-row");
      r2.appendChild(npBtn("VolumeDown", "Volume down", !active, function () {
        actVolume(playerVolume - 0.1);
      }));
      var vbar = el("div", "np-prog" + (active ? "" : " np-disabled"));
      var vfill = el("div", "np-fill");
      vfill.style.width = (playerVolume * 100).toFixed(1) + "%";
      vbar.appendChild(vfill);
      if (active) {
        vbar.title = "Set volume";
        vbar.addEventListener("click", function (ev) {
          var rect = vbar.getBoundingClientRect();
          if (!rect || !rect.width) return;
          actVolume(((ev.clientX || 0) - rect.left) / rect.width);
        });
      }
      r2.appendChild(vbar);
      r2.appendChild(npBtn("VolumeUp", "Volume up", !active, function () {
        actVolume(playerVolume + 0.1);
      }));
      ctrl.appendChild(r2);
    }

    playerBox.appendChild(ctrl);
  }

  // poll-interval row: a fixed set of small 1..10 s options (task 111). It
  // lives in the bottom bar's left column, just above the Disconnect button
  // (NOT inside the player controls), so it survives the per-poll re-render
  // of the now-playing area and the user can change the cadence at any time
  // while playing.
  function buildPollSettingsRow(host) {
    var r3 = el("div", "np-row np-settings");
    r3.appendChild(el("span", "np-set-label", "Poll every"));
    var sel = el("select", "np-select");
    sel.title = "Polling interval";
    sel.setAttribute("aria-label", "Polling interval");
    var cur = loadPollInterval();
    for (var i = 1; i <= 10; i++) {
      var op = el("option", "", i + " s");
      op.value = String(i);
      if (i === cur) op.selected = true;
      sel.appendChild(op);
    }
    sel.addEventListener("change", function () {
      setPollInterval(parseInt(sel.value, 10) || DEFAULT_POLL);
    });
    r3.appendChild(sel);
    r3.appendChild(el("span", "np-set-label", "seconds"));
    host.appendChild(r3);
  }

  // one control call; a 401 refreshes once and retries (same rule as the
  // reads), a dead refresh token carries e.dead. method: PUT for the state
  // setters (play/pause/volume/shuffle/repeat/seek), POST for next/previous.
  function playerCmd(method, path, params) {
    var q = "";
    for (var k in (params || {})) {
      if (!params.hasOwnProperty(k)) continue;
      q += (q ? "&" : "") + encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
    }
    return authedFetch(PLAYER_URL + path + (q ? "?" + q : ""), { method: method }, true);
  }

  // toggle on the freshest known state, then re-poll to pick up the new icon
  function actPlayPause() {
    var playing = !!(playerState && playerState.is_playing);
    return playerCmd("PUT", playing ? "/pause" : "/play", {}).then(fetchPlayerState).catch(onPlayerError);
  }
  // February 2026 Web API change: skip to next/previous moved from PUT to
  // POST (PUT now 405s).
  function actNext() { return playerCmd("POST", "/next").then(fetchPlayerState).catch(onPlayerError); }
  function actPrev() { return playerCmd("POST", "/previous").then(fetchPlayerState).catch(onPlayerError); }
  function actSeek(ms) {
    var it = playerState && playerState.item;
    if (it && it.duration_ms) ms = Math.max(0, Math.min(ms, it.duration_ms));
    // February 2026 Web API change: the seek endpoint was renamed from
    // /position to /seek (same position_ms query param; /position now 404s).
    return playerCmd("PUT", "/seek", { position_ms: Math.round(ms) }).then(fetchPlayerState).catch(onPlayerError);
  }
  // +/-5 s as a queue (task 114): each press is one +5 s / -5 s. Without a
  // queue, rapid presses all read the SAME stale progress_ms and target the
  // same absolute position, so only the first one is audible. Instead each
  // press adds its delta to seekQueue, and a SINGLE seek is in flight at a
  // time: the first press fires immediately, the next presses wait in the
  // queue, and when the in-flight seek's re-poll refreshes the state the
  // queued presses are batched into ONE more seek (current + sum). Cap: at
  // most seekQueueMax pending presses (5), so a burst of >=6 presses moves at
  // most 5 * 5 s = 25 s (a press dropped to keep the cap is a no-op).
  var seekQueue = [];
  var seekQueueMax = 5;
  var seekInFlight = false;
  function flushSeekQueue() {
    if (seekQueue.length === 0) return Promise.resolve();
    if (seekInFlight) return Promise.resolve(); // this seek will batch them on completion
    seekInFlight = true;
    var total = 0;
    for (var i = 0; i < seekQueue.length; i++) total += seekQueue[i];
    seekQueue.length = 0;
    var cur = playerState && typeof playerState.progress_ms === "number" ? playerState.progress_ms : 0;
    return actSeek(cur + total).then(function () {
      seekInFlight = false;
      // any presses that landed while the request was in flight -> next batch
      if (seekQueue.length > 0) return flushSeekQueue();
    });
  }
  function actSeekOffset(deltaMs) {
    if (seekQueue.length < seekQueueMax) seekQueue.push(deltaMs); // at the cap, drop
    return flushSeekQueue();
  }
  function actVolume(v01) {
    var v = Math.max(0, Math.min(1, v01));
    playerVolume = v; // the bar reflects the last value we asked for
    return playerCmd("PUT", "/volume", { volume_percent: Math.round(v * 100) }).then(fetchPlayerState).catch(onPlayerError);
  }
  function actShuffle(on) {
    return playerCmd("PUT", "/shuffle", { state: !!on }).then(fetchPlayerState).catch(onPlayerError);
  }
  // repeat cycles off -> context -> track -> off (the API's three states)
  function actRepeatCycle() {
    var mode = (playerState && playerState.repeat_state) || "off";
    var next = mode === "off" ? "context" : (mode === "context" ? "track" : "off");
    return playerCmd("PUT", "/repeat", { state: next }).then(fetchPlayerState).catch(onPlayerError);
  }

  // single-flight refresh: a /me 401 and a /me/player 401 can land at the
  // same moment; they must share ONE refresh call, because Spotify may rotate
  // the refresh token and a second concurrent refresh would fail.
  var refreshInFlight = null;
  function refreshOnce() {
    if (!refreshInFlight) {
      refreshInFlight = refreshAccessToken().then(function (t) {
        refreshInFlight = null;
        return t;
      }, function (e) {
        refreshInFlight = null;
        throw e;
      });
    }
    return refreshInFlight;
  }

  // GET /v1/me with the (possibly just refreshed) access token.
  // On 401 it refreshes once and retries; a second 401 means the account
  // link is dead (revoked / refresh token expired) -> clear + tell the user.
  function fetchProfile() {
    function once() {
      var t = loadToken();
      if (!t) return Promise.reject(new Error("not connected"));
      return fetch(ME_URL, { headers: { Authorization: "Bearer " + t.access } })
        .then(function (res) {
          if (res.status === 401) {
            var e = new Error("unauthorized");
            e.status = 401;
            throw e;
          }
          return res.json().then(function (me) {
            if (!res.ok || !me) {
              var e2 = new Error("Spotify /me failed (" + res.status + ")");
              e2.status = res.status;
              throw e2;
            }
            var profile = {
              name: me.display_name || me.id || "Spotify user",
              avatar: me.images && me.images[0] ? me.images[0].url : null,
              product: me.product || ""
            };
            storeSet(PROFILE_KEY, JSON.stringify(profile));
            return profile;
          });
        });
    }
    return once().catch(function (e) {
      if (e.status === 401) {
        return refreshOnce().then(once).catch(function (re) {
          re.dead = true; // the refresh token was rejected / expired
          throw re;
        });
      }
      throw e;
    });
  }

  // ---- the OAuth dance ----
  // Redirects the tab to Spotify's consent screen. The verifier/state go to
  // localStorage; when Spotify sends us back, handleCallback() finishes it.
  function startAuth() {
    if (!CLIENT_ID || CLIENT_ID.indexOf("PASTE_YOUR") === 0) {
      show("error", "No Spotify Client ID configured yet.", "connect");
      return;
    }
    var verifier = pkceVerifier();
    var state = randomToken(16);
    pkceChallenge(verifier).then(function (challenge) {
      storeSet(PENDING_KEY, JSON.stringify({ verifier: verifier, state: state }));
      var params = [
        "client_id=" + encodeURIComponent(CLIENT_ID),
        "response_type=code",
        // always redirect back to wherever this page currently is, so the
        // same code works on https://www.handygold75.com and on localhost
        "redirect_uri=" + encodeURIComponent(location.href),
        "scope=" + encodeURIComponent(SCOPES.join(" ")),
        "code_challenge=" + encodeURIComponent(challenge),
        "code_challenge_method=S256",
        "state=" + encodeURIComponent(state),
        "non_interactive=false"
      ];
      location.assign(AUTHORIZE_URL + "?" + params.join("&"));
    }).catch(function () {
      storeDel(PENDING_KEY);
      show("error", "Could not start the Spotify login (secure context required).", "connect");
    });
  }

  // Called when the page loads with ?code= / ?error= in the query string:
  // the user came back from the Spotify consent screen.
  function handleCallback() {
    var params = new URLSearchParams(location.search);
    var error = params.get("error");
    var code = params.get("code");
    var returnedState = params.get("state");
    var pending = loadJson(PENDING_KEY);

    // drop the query string no matter what - tokens/codes must never sit
    // in the URL (history, bookmarks, the Referer header...).
    function cleanUrl() {
      try {
        history.replaceState(null, "", location.pathname + location.hash);
      } catch (e) {
        try { location.replace(location.pathname); } catch (e2) {}
      }
    }

    if (error) {
      storeDel(PENDING_KEY);
      cleanUrl();
      if (error === "access_denied") {
        show("idle", "Spotify login was cancelled. Nothing was connected.", "connect");
      } else {
        show("error", "Spotify returned an error: " + error, "connect");
      }
      return;
    }
    if (!code) return; // nothing to do (normal page load)

    if (!pending || (returnedState && pending.state !== returnedState)) {
      // state mismatch / stale callback: a CSRF-style rejection. Never
      // exchange the code in that case (Spotify docs, "Security best
      // practices" / "Authorization errors").
      storeDel(PENDING_KEY);
      cleanUrl();
      show("error", "The Spotify login did not complete safely. Try again.", "connect");
      return;
    }
    storeDel(PENDING_KEY);
    cleanUrl();

    // exchange code -> tokens (redirect_uri must match what we sent)
    tokenRequest({
      client_id: CLIENT_ID,
      grant_type: "authorization_code",
      code: code,
      code_verifier: pending.verifier,
      redirect_uri: location.href
    }).then(function (data) {
      saveToken({
        access: data.access_token,
        refresh: data.refresh_token || null,
        expires: Date.now() + (data.expires_in || 3600) * 1000
      });
      return fetchProfile().catch(function () {
        // token is stored even if /me failed; the UI will retry on the
        // next load. The user IS authenticated - never throw here.
        return null;
      });
    }).then(function () {
      render();
    }).catch(function (e) {
      clearToken();
      show("error", "Spotify login failed: " + (e.message || e), "connect");
    });
  }

  // ---- UI ----
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function connectButton(label) {
    var b = el("button", "btn", label || "Connect Spotify");
    b.type = "button";
    b.addEventListener("click", startAuth);
    return b;
  }

  function render() {
    var box = document.getElementById("spotify-widget");
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    stopPlayer(); // any previous state's timers are gone with the DOM

    var t = loadToken();
    if (!t) {
      if (CLIENT_ID && CLIENT_ID.indexOf("PASTE_YOUR") !== 0) {
        box.appendChild(el("p", "spotify-hint", "You are not connected to Spotify."));
        box.appendChild(connectButton("Connect Spotify"));
      } else {
        box.appendChild(el("p", "spotify-hint",
          "Waiting for the Spotify Client ID to be added - authentication " +
          "will be available shortly."));
      }
      return;
    }

    // token present: cached profile (fast) + live /me (authoritative)
    var cached = loadJson(PROFILE_KEY);
    var profilePlaceholder;
    if (cached && cached.name) {
      profilePlaceholder = userRow(cached);
    } else {
      profilePlaceholder = el("p", "spotify-hint", "Connected - loading your Spotify profile\u2026");
    }
    // now-playing area (task 106) + controls (task 107): its own box, so the
    // /me profile swap below never touches it.
    var npBox = el("div", "np-box");
    box.appendChild(npBox);
    setupPlayer(npBox);
    // up-next queue + previous track (task 115): its own box under the
    // now-playing area, so the profile swap / player re-renders never touch it
    var qBox = el("div", "np-queuebox");
    box.appendChild(qBox);
    setupQueue(qBox);

    // Bottom bar (task 121): settings left, profile right - both sit under
    // the queue, at the same height. The settings column stacks the
    // poll-interval picker just above the Disconnect button (the picker was
    // pulled out of the player controls, where it sat between the volume row
    // and the queue).
    var bottom = el("div", "spotify-bottom");
    var actions = el("div", "spotify-actions");
    buildPollSettingsRow(actions);
    var disconnect = el("button", "btn", "Disconnect");
    disconnect.type = "button";
    disconnect.addEventListener("click", function () {
      clearToken();
      render();
    });
    actions.appendChild(disconnect);
    bottom.appendChild(actions);
    // profile side: cached profile (fast) + live /me (authoritative) swap it
    // in place below. Identified by node identity, never by position, so the
    // player box above it is never clobbered. (box.children is an
    // HTMLCollection in a real browser: no indexOf on it.)
    var profilePlaceholder;
    var cached = loadJson(PROFILE_KEY);
    if (cached && cached.name) {
      profilePlaceholder = userRow(cached);
    } else {
      profilePlaceholder = el("p", "spotify-hint spotify-user-load",
        "Loading your Spotify profile\u2026");
    }
    bottom.appendChild(profilePlaceholder);
    box.appendChild(bottom);

    fetchProfile().then(function (profile) {
      var fresh = userRow(profile);
      if (bottom.contains(profilePlaceholder)) {
        bottom.replaceChild(fresh, profilePlaceholder);
      } else {
        bottom.appendChild(fresh); // placeholder was replaced by an error UI
      }
    }).catch(function (e) {
      // 401 already retried with the refresh token; failing now means the
      // link is dead. Clear the dead credentials so the next click is clean.
      if (e && (e.dead || e.status === 401 || /unauthorized/i.test(e.message))) {
        clearToken();
        show("error", "Your Spotify session expired. Connect again.", "connect");
      } else {
        show("error", "Could not reach Spotify: " + (e.message || e), "connect");
      }
    });
  }

  function userRow(profile) {
    // Avatar on top, the bare username below it - like the Links page icons
    // (icon + centered label), no card, no "connected as ..." wrapper
    // (task 121).
    var row = el("div", "spotify-user");
    row.setAttribute("aria-live", "polite");
    if (profile.avatar) {
      var img = document.createElement("img");
      img.src = profile.avatar;
      img.alt = "Spotify profile picture";
      img.className = "spotify-avatar";
      row.appendChild(img);
    }
    row.appendChild(el("p", "spotify-username", profile.name));
    return row;
  }

  // wire the player into a widget box (task 106 display, 107 controls)
  function setupPlayer(np) {
    playerBox = np;
    startPlayer();
  }

  // error / idle / "not connected yet" states
  function show(kind, message, withButton) {
    var box = document.getElementById("spotify-widget");
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    stopPlayer();
    box.appendChild(el("p", "spotify-hint " + (kind === "error" ? "spotify-error" : ""), message));
    if (withButton === "connect") box.appendChild(connectButton("Connect Spotify"));
  }

  function init() {
    // Spotify redirected us back with ?code=...?
    if (location.search) {
      handleCallback();
      return;
    }
    var t = loadToken();
    if (t) {
      if (tokenIsFresh(t)) {
        render(); // shows cached profile immediately, confirms with /me
      } else if (t.refresh) {
        // access token expired but we have a refresh token: renew quietly
        refreshOnce().then(function () {
          render();
        }).catch(function (e) {
          clearToken();
          show("error", "Your Spotify session expired. Connect again.", "connect");
        });
      } else {
        // no refresh token (shouldn't happen with PKCE): start over
        clearToken();
        show("idle", "Your Spotify session expired. Connect again.", "connect");
      }
    } else {
      render();
    }
  }

  document.addEventListener("DOMContentLoaded", init);

  // dev/test seam (same pattern as the games' __asnake / __apong hooks):
  // a deterministic node harness can load this file with stubs and drive it.
  if (typeof window !== "undefined") {
    api = {
      startAuth: startAuth,
      handleCallback: handleCallback,
      render: render,
      init: init,
      loadToken: loadToken,
      saveToken: saveToken,
      clearToken: clearToken,
      fetchProfile: fetchProfile,
      refreshAccessToken: refreshAccessToken,
      tokenRequest: tokenRequest,
      tokenIsFresh: tokenIsFresh,
      pkceVerifier: pkceVerifier,
      pkceChallenge: pkceChallenge,
      // player: task 106 display + task 107 controls
      authedFetch: authedFetch,
      fetchPlayerState: fetchPlayerState,
      renderPlayer: renderPlayer,
      startPlayer: startPlayer,
      stopPlayer: stopPlayer,
      playerArtwork: playerArtwork,
      fmtTime: fmtTime,
      playerCmd: playerCmd,
      actPlayPause: actPlayPause,
      actNext: actNext,
      actPrev: actPrev,
      actSeek: actSeek,
      actSeekOffset: actSeekOffset,
      seekQueue: seekQueue,
      seekQueueMax: seekQueueMax,
      actVolume: actVolume,
      actShuffle: actShuffle,
      actRepeatCycle: actRepeatCycle,
      // poll interval: task 111 (1..10 s, user-selectable)
      setPollInterval: setPollInterval,
      loadPollInterval: loadPollInterval,
      // proactive token refresh: task 108
      scheduleRefresh: scheduleRefresh,
      // up-next queue + previous track: task 115 / rework 117
      fetchQueue: fetchQueue,
      queueFetch: queueFetch,
      triggerQueue: triggerQueue,
      fetchRecent: fetchRecent,
      renderQueue: renderQueue,
      queueCache: function () { return queueCache; },
      queueShown: function () { return queueShown; },
      items_length: items_length,
      recCache: function () { return recCache; },
      keys: { TOKEN: TOKEN_KEY, PROFILE: PROFILE_KEY, PENDING: PENDING_KEY, POLL: POLL_KEY,
        HIST_OPEN: HIST_OPEN_KEY },
      config: { CLIENT_ID: CLIENT_ID, SCOPES: SCOPES, PLAYER_URL: PLAYER_URL,
        QUEUE_URL: QUEUE_URL, RECENT_URL: RECENT_URL, DEFAULT_POLL: DEFAULT_POLL }
    };
    window.__spotify = api;
  }
})();
