// HandyGold75 - page in/out animation (same technique as the live site):
// the page element itself (#mainpage .content) grows/shrinks via max-height.
//
//  In  (first load + after every page switch): the element starts at
//      max-height 0 (overflow hidden) and grows to its measured height, so
//      the page grows top to bottom (~250ms).
//  Out  (when an in-site link is clicked): the page element shrinks to
//      max-height 0 (bottom to top, ~250ms), hiding the content before the
//      page switches; then the new page plays its in-animation.
//
//  The measured height can be smaller than the final one (lazy-loaded
//  icons, or categories that unfold afterwards on the links page) - that
//  is fine: the max-height (and overflow) are removed right as the
//  animation finishes, so the page can keep growing.
//
//  Dev hook: put data-anim-scale="8" on <html> to slow everything down ~8x
//  for visual inspection (used by the local _anim_test.html page).

(function () {
  // base timings in ms (250ms for the whole in, 250ms for the whole out)
  var T = {
    pageGrow: 250,
    pageShrink: 250
  };
  var busy = false;
  var reduced = false;

  function contentEl() {
    return document.querySelector("#mainpage .content") || document.getElementById("mainpage");
  }

  // dev hook: data-anim-scale on <html> scales every timing
  function scale() {
    try {
      var s = parseFloat(document.documentElement.getAttribute("data-anim-scale"));
      if (isFinite(s) && s > 0) return s;
    } catch (e) {}
    return 1;
  }

  // collapse the page element. Called while the script runs (end of body,
  // before the first paint), so the collapsed state is what gets rendered -
  // no flash of the full page.
  function collapse() {
    var c = contentEl();
    if (!c) return;
    c.style.overflow = "hidden";
    c.style.maxHeight = "0px";
  }

  // grow the page element in (top to bottom)
  function playIn() {
    if (reduced) return;
    var s = scale();
    var c = contentEl();
    if (!c) return;
    // the collapsed box still reports the full content height; it can be
    // smaller than the final one (see the header comment) - that is fine
    var full = c.scrollHeight;
    var total = T.pageGrow * s;
    // double rAF: let the collapsed state paint once, then release
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        c.style.transition = "max-height " + Math.round(total) + "ms linear";
        c.style.maxHeight = full + "px";
        // remove everything right as the animation finishes so the page
        // can grow beyond the measured height (icons, unfolding cats, ...);
        // then let page-specific reveals (links page) continue
        setTimeout(function () {
          c.style.transition = "";
          c.style.maxHeight = "";
          c.style.overflow = "";
          document.dispatchEvent(new CustomEvent("hg75-page-in-done"));
        }, total + 50);
      });
    });
  }

  // shrink the page element out (bottom to top), then switch the page
  function playOut(href) {
    var s = scale();
    var c = contentEl();
    if (!c || reduced) { window.location.href = href; return; }

    // concrete starting values (the browser can't transition from auto)
    c.style.overflow = "hidden";
    c.style.maxHeight = c.scrollHeight + "px";
    void c.offsetHeight; // reflow so the starting values apply

    var total = T.pageShrink * s;
    c.style.transition = "max-height " + Math.round(total) + "ms linear";
    c.style.maxHeight = "0px";
    setTimeout(function () {
      busy = false;
      window.location.href = href;
    }, total + 60);
  }

  // intercept clicks on in-site links so the out animation can play first
  document.addEventListener("click", function (e) {
    if (busy) return;
    var a = (e.target && e.target.closest) ? e.target.closest("a[href]") : null;
    if (!a) return;
    if (a.target || a.hasAttribute("download")) return;   // new tab / download: let the browser handle it
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    var href = a.getAttribute("href");
    if (!href || href.charAt(0) === "#" || /^\s*(mailto|tel):/i.test(href)) return;
    if (/^https?:\/\//i.test(href)) {
      try { if (new URL(href).origin !== location.origin) return; } catch (err) { return; }
    }
    e.preventDefault();
    busy = true;
    playOut(href);
  });

  try { reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}
  if (!reduced) collapse();
  document.addEventListener("DOMContentLoaded", function () {
    if (reduced) {
      // no page animation: signal directly so page-specific reveals work
      document.dispatchEvent(new CustomEvent("hg75-page-in-done"));
      return;
    }
    playIn();
  });
})();
