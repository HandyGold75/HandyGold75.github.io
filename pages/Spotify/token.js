// HandyGold75 - Spotify token viewer/editor (pages/Spotify/token.html).
//
// One text input holding the raw hg75_spotify_token value (the JSON
// spotify.js stores after connecting), prefilled from localStorage.
// Every edit is written straight back to localStorage, so the value can be
// read/copied on one browser and pasted on another to carry a session over.
// "Refresh" reissues the access token via the Spotify API (grant_type=
// refresh_token) and updates the input with the new value.
//
// Dev/test seam: window.__spotifyToken (see the bottom of this file).

(function () {
  var TOKEN_KEY = "hg75_spotify_token"; // same key spotify.js uses
  var CLIENT_ID = "5f3d31d94a8c4526a0c9c656235c4385"; // same client as spotify.js
  var TOKEN_URL = "https://accounts.spotify.com/api/token";

  var input = null, refreshBtn = null, copyBtn = null;

  function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function lsSet(key, value) { try { localStorage.setItem(key, value); return true; } catch (e) { return false; } }

  function setInput(value) {
    input.value = value;
    if (!lsSet(TOKEN_KEY, value)) {
      flash(refreshBtn, "localStorage unavailable");
    }
  }

  function flash(btn, text) {
    var old = btn.textContent;
    btn.textContent = text;
    btn.disabled = true;
    setTimeout(function () { btn.textContent = old; btn.disabled = false; }, 1200);
  }

  // Reissue the access token with the stored refresh token (spotify.js does
  // the same in refreshAccessToken()). The input must hold a valid token
  // object - a stale/expired access token is fine, only the refresh token
  // and the saved shape matter.
  function doRefresh() {
    var raw = input.value;
    var t;
    try { t = JSON.parse(raw); }
    catch (e) { flash(refreshBtn, "Not valid JSON"); return; }
    if (!t || !t.refresh) { flash(refreshBtn, "No refresh token"); return; }

    var params = { client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: t.refresh };
    var body = "";
    for (var k in params) {
      body += (body ? "&" : "") + encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
    }
    refreshBtn.disabled = true;
    fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body,
      redirect: "manual"
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!data || !data.access_token) {
          var msg = (data && (data.error_description || data.error)) ||
            "refresh failed (" + res.status + ")";
          throw new Error(msg);
        }
        var next = {
          access: data.access_token,
          refresh: data.refresh_token || t.refresh, // Spotify may reissue
          expires: Date.now() + (data.expires_in || 3600) * 1000
        };
        setInput(JSON.stringify(next));
        flash(refreshBtn, "Refreshed");
      });
    }).catch(function (err) {
      flash(refreshBtn, err.message || "Refresh failed");
    });
  }

  function doCopy() {
    var ok = false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value).then(function () {
        flash(copyBtn, "Copied!");
      }, function () { fallbackCopy(); });
    } else {
      fallbackCopy();
    }
    function fallbackCopy() {
      try {
        input.focus();
        input.select();
        ok = document.execCommand("copy");
      } catch (e) { ok = false; }
      flash(copyBtn, ok ? "Copied!" : "Copy failed");
    }
  }

  function init() {
    input = document.getElementById("tok-in");
    refreshBtn = document.getElementById("tok-refresh");
    copyBtn = document.getElementById("tok-copy");
    if (!input) return;

    // prefill with the stored value (empty string when none is stored)
    var raw = lsGet(TOKEN_KEY);
    input.value = raw === null ? "" : raw;

    // every edit is the new cached value
    input.addEventListener("input", function () { setInput(input.value); });

    refreshBtn.addEventListener("click", doRefresh);
    copyBtn.addEventListener("click", doCopy);
  }

  // dev/test seam (harness-friendly)
  window.__spotifyToken = {
    key: TOKEN_KEY,
    read: function () { return lsGet(TOKEN_KEY); },
    set: function (value) { return lsSet(TOKEN_KEY, value); }
  };

  if (document.body && document.getElementById("tok-in")) init();
  else if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
