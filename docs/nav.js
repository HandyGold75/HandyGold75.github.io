// HandyGold75 - shared navigation: sidebar show/hide (staggered slide in/out),
// active page, back-to-top.
//
// The resting state (dark button styling, the stored hidden preference, the
// active link) is applied SYNCHRONOUSLY when this script runs - not on
// DOMContentLoaded. This script sits at the end of <body>, after the sidebar
// markup, so all its elements already exist. Applying the state synchronously
// is what kills the flash on page transitions: without it, a page reached via
// a transition first painted the menu open with raw bright-blue (#44f)
// buttons, then snapped to the hidden/dark state after DOMContentLoaded.

(function () {
  var KEY = "hg75_sidebar_hidden";
  var busy = false;

  function navEls() {
    var btn = document.getElementById("showhide");
    var links = Array.prototype.slice.call(document.querySelectorAll("#sidebar .nav"));
    return btn ? [btn].concat(links) : links;
  }

  // tag the buttons: "dark" styling + --stagger index (showhide = 0, links 1..n)
  function tagButtons() {
    var els = navEls();
    document.body.style.setProperty("--stagger-total", Math.max(0, els.length - 1));
    els.forEach(function (el, i) {
      el.classList.add("dark");
      el.style.setProperty("--stagger", i);
    });
  }

  function setSidebar(hidden) {
    document.body.classList.toggle("sidebar-hidden", hidden);
    // the chevron icon flips via CSS (see body.sidebar-hidden #showhide img)
    var btn = document.getElementById("showhide");
    if (btn) {
      btn.setAttribute("aria-label", hidden ? "Show menu" : "Hide menu");
    }
    try { localStorage.setItem(KEY, hidden ? "1" : "0"); } catch (e) {}
  }

  // total stagger time: last delay (total * 100ms) + one animation (180ms) + buffer
  function staggerTotal() {
    var total = 0;
    try { total = parseInt(document.body.style.getPropertyValue("--stagger-total"), 10) || 0; } catch (e) {}
    return 180 + total * 100 + 60;
  }

  // buttons slide out one by one, then the pane hides
  function closeWithAnimation() {
    if (busy) return;
    busy = true;
    var body = document.body;
    body.classList.remove("anim-open");
    body.classList.add("anim-close");
    setTimeout(function () {
      // animations hold their (hidden) end state; freeze, then hide the pane
      body.classList.add("nav-hidden");
      setSidebar(true);
      setTimeout(function () {
        body.classList.remove("anim-close");
        body.classList.remove("nav-hidden");
        busy = false;
      }, 300);
    }, staggerTotal());
  }

  // pane becomes visible, then buttons slide in one by one
  function openWithAnimation() {
    if (busy) return;
    busy = true;
    var body = document.body;
    body.classList.remove("anim-close", "nav-hidden");
    setSidebar(false);
    body.classList.add("anim-open");
    setTimeout(function () {
      body.classList.remove("anim-open");
      busy = false;
    }, staggerTotal());
  }

  function init() {
    tagButtons();

    // restore preference (default: visible) - synchronously, so the first
    // paint of this page already shows the right state (no flash, see above)
    var hidden = false;
    try { hidden = localStorage.getItem(KEY) === "1"; } catch (e) {}
    setSidebar(hidden);

    // mark the active nav link
    var page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
    if (page === "") page = "index.html";
    document.querySelectorAll(".nav[data-page]").forEach(function (el) {
      if (el.getAttribute("data-page") === page) el.classList.add("active");
    });

    // auto-hide the menu when the user picks a page: any nav link other than
    // the active one (the active link already has pointer-events: none, so it
    // can't be the click source) triggers a page switch -> hide the menu.
    // setSidebar(true) runs immediately - not closeWithAnimation(), whose
    // staggered close (~0.7s) would outlast the page switch and would only
    // persist the hidden state at its end: the new page would otherwise load
    // with the menu open again (the visible state restored from
    // localStorage). The pane slides out with its own 0.25s transition.
    Array.prototype.slice.call(document.querySelectorAll("#sidebar .nav")).forEach(function (el) {
      if (el.classList.contains("active")) return;
      el.addEventListener("click", function () {
        setSidebar(true);
      });
    });

    // toggle button
    var btn = document.getElementById("showhide");
    if (btn) {
      btn.addEventListener("click", function () {
        if (busy) return;
        if (document.body.classList.contains("sidebar-hidden")) {
          openWithAnimation();
        } else {
          closeWithAnimation();
        }
      });
    }

    // back to top
    var top = document.getElementById("backtotop");
    if (top) {
      top.addEventListener("click", function () {
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    }
  }

  // The sidebar markup precedes this script in every page, so the elements
  // already exist - init() runs NOW, synchronously (readyState is still
  // "loading" at end of <body>, so a DOMContentLoaded wait would be too late:
  // the page's first paint happens before it fires, and that first paint is
  // exactly what the transition flash was).
  // The fallback only covers the hypothetical head-loaded script (no markup
  // yet): in that case wait for the document, which still lands before paint.
  if (document.body && document.getElementById("sidebar")) {
    init();
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
