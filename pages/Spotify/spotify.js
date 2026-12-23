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
    "user-modify-playback-state"   // play / pause / next / previous (controls)
  ];
  var AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
  var TOKEN_URL = "https://accounts.spotify.com/api/token";
  var ME_URL = "https://api.spotify.com/v1/me";

  // localStorage keys (hg75_ prefix, try/catch wrapped like everywhere else)
  var TOKEN_KEY = "hg75_spotify_token";       // JSON {access, refresh, expires}
  var PROFILE_KEY = "hg75_spotify_profile";   // JSON {name, avatar, product}
  var PENDING_KEY = "hg75_spotify_pkce";      // JSON {verifier, state} while authorizing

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
        return refreshAccessToken().then(once).catch(function (re) {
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
    if (cached && cached.name) {
      box.appendChild(userRow(cached));
    } else {
      box.appendChild(el("p", "spotify-hint", "Connected - loading your Spotify profile\u2026"));
    }
    var actions = el("div", "spotify-actions");
    var disconnect = el("button", "btn", "Disconnect");
    disconnect.type = "button";
    disconnect.addEventListener("click", function () {
      clearToken();
      render();
    });
    actions.appendChild(disconnect);
    box.appendChild(actions);

    fetchProfile().then(function (profile) {
      // The first child is either the cached user row or a "loading" hint;
      // either way the fresh /me result replaces it (covers both the
      // instant-cache path and the cold "loading" path).
      var fresh = userRow(profile);
      if (box.firstChild) box.replaceChild(fresh, box.firstChild);
      else box.appendChild(fresh);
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
    var row = el("div", "spotify-user");
    row.setAttribute("aria-live", "polite");
    if (profile.avatar) {
      var img = document.createElement("img");
      img.src = profile.avatar;
      img.alt = "Spotify profile picture";
      img.className = "spotify-avatar";
      row.appendChild(img);
    }
    row.appendChild(el("p", "spotify-username",
      "Connected as \u201c" + profile.name + "\u201d" +
      (profile.product ? " (" + profile.product + ")" : "") + "."));
    return row;
  }

  // error / idle / "not connected yet" states
  function show(kind, message, withButton) {
    var box = document.getElementById("spotify-widget");
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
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
        refreshAccessToken().then(function () {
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
      keys: { TOKEN: TOKEN_KEY, PROFILE: PROFILE_KEY, PENDING: PENDING_KEY },
      config: { CLIENT_ID: CLIENT_ID, SCOPES: SCOPES }
    };
    window.__spotify = api;
  }
})();
