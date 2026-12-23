// HandyGold75 - Links page: renders the link grid from the data below,
// and folds/unfolds category sections (state kept in localStorage).
//
// To add/edit a link: change the array below. To add a category:
// just use a new "cat" value - categories are generated automatically.

(function () {
  var LINKS = [
    // cat,          img,                       text,              url
    // ---- KSuite (Infomaniak) ----
    { cat: "KSuite", img: "ksuite-home.png",          text: "KSuite",     url: "https://ksuite.infomaniak.com/" },
    { cat: "KSuite", img: "ksuite-euria.png",         text: "Euriam",     url: "https://ksuite.infomaniak.com/euria" },
    { cat: "KSuite", img: "ksuite-kchat.png",         text: "KChat",      url: "https://ksuite.infomaniak.com/kchat" },
    { cat: "KSuite", img: "ksuite-mail.png",          text: "Mail",       url: "https://ksuite.infomaniak.com/mail" },
    { cat: "KSuite", img: "ksuite-calendar.png",      text: "Calendar",   url: "https://ksuite.infomaniak.com/calendar" },
    { cat: "KSuite", img: "ksuite-kdrive.png",        text: "KDrive",     url: "https://ksuite.infomaniak.com/kdrive" },
    { cat: "KSuite", img: "ksuite-swisstransfer.png", text: "SwissTransfer", url: "https://ksuite.infomaniak.com/swisstransfer" },
    { cat: "KSuite", img: "ksuite-contacts.png",      text: "Contacts",   url: "https://ksuite.infomaniak.com/contacts" },
    { cat: "KSuite", img: "ksuite-kmeet.png",         text: "KMeet",      url: "https://ksuite.infomaniak.com/kmeet" },
    { cat: "KSuite", img: "ksuite-kpaste.png",        text: "KPaste",     url: "https://ksuite.infomaniak.com/kpaste" },
    { cat: "KSuite", img: "ksuite-chk.png",           text: "chk",        url: "https://ksuite.infomaniak.com/chk" },
    // ---- Management ----
    { cat: "Management", img: "GitHub.png",      text: "GitHub",      url: "https://github.com/" },
    { cat: "Management", img: "Bitwarden.png",   text: "Bitwarden",   url: "https://vault.bitwarden.eu/" },
    { cat: "Management", img: "UniFi.png",       text: "UniFiPortal", url: "https://unifi.ui.com/" },
    // ---- Tools ----
    { cat: "Tools", img: "SpeedTest.png",       text: "Speedtest Ookla", url: "https://www.speedtest.net/" },
    { cat: "Tools", img: "DownDetector.png",    text: "Down Detector",   url: "https://downdetector.com/" },
    { cat: "Tools", img: "CloudConvert.png",    text: "Cloud Convert",   url: "https://cloudconvert.com/" },
    // ---- Stores ----
    { cat: "Stores", img: "Bol.png",             text: "Bol",       url: "https://www.bol.com/" },
    { cat: "Stores", img: "Megekko.png",         text: "Megekko",   url: "https://www.megekko.nl/" },
    { cat: "Stores", img: "Vodafone.png",        text: "Vodafone",  url: "https://www.Vodafone.nl/my" },
    // ---- Media ----
    { cat: "Media", img: "Spotify.png",         text: "Spotify",   url: "https://open.spotify.com/" },
    { cat: "Media", img: "YouTube.png",         text: "YouTube",   url: "https://www.youtube.com/" }
  ];

  var FOLD_KEY = "hg75_folded_cats";

  function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "_"); }

  function loadFolded() {
    try { return JSON.parse(localStorage.getItem(FOLD_KEY) || "{}") || {}; }
    catch (e) { return {}; }
  }
  function saveFolded(f) {
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(f)); } catch (e) {}
  }

  document.addEventListener("DOMContentLoaded", function () {
    var main = document.querySelector("#mainpage .content") || document.getElementById("mainpage");
    var folded = loadFolded();
    var cats = {};      // cat name -> links (insertion order preserved)
    var order = [];

    LINKS.forEach(function (l) {
      if (!cats[l.cat]) { cats[l.cat] = []; order.push(l.cat); }
      cats[l.cat].push(l);
    });

    order.forEach(function (cat) {
      var id = "cat_" + slug(cat);
      var catDiv = document.createElement("div");
      catDiv.className = "cat";
      catDiv.id = id;
      // all categories start folded; the ones that should be open unfold
      // one by one after the page-in animation (see below)
      catDiv.classList.add("folded");

      var h2 = document.createElement("h2");
      h2.textContent = cat;
      h2.title = "Click to fold/unfold";
      h2.addEventListener("click", function () {
        var isFolded = catDiv.classList.toggle("folded");
        folded[id] = isFolded;
        saveFolded(folded);
      });
      catDiv.appendChild(h2);

      var grid = document.createElement("div");
      grid.className = "cat_links";
      cats[cat].forEach(function (l) {
        var wrap = document.createElement("div");
        wrap.className = "link";

        var img = document.createElement("img");
        img.src = "../../docs/assets/Links/" + l.img;
        img.alt = l.text;
        img.loading = "lazy";

        var imgLink = document.createElement("a");
        imgLink.href = l.url;
        imgLink.target = "_blank";
        imgLink.rel = "noopener";
        imgLink.appendChild(img);

        var txt = document.createElement("p");
        var textLink = document.createElement("a");
        textLink.href = l.url;
        textLink.target = "_blank";
        textLink.rel = "noopener";
        textLink.textContent = l.text;
        txt.appendChild(textLink);

        wrap.appendChild(imgLink);
        wrap.appendChild(txt);
        grid.appendChild(wrap);
      });
      catDiv.appendChild(grid);
      main.appendChild(catDiv);
    });

    // after the page-in animation finishes (transition.js dispatches the
    // event when it removes the page max-height): unfold the categories
    // that should be open, one by one, top to bottom, using the existing
    // fold animation. Categories that stay closed are skipped - no wait
    // for them, the step only runs between the ones being opened.
    document.addEventListener("hg75-page-in-done", function () {
      var cats = Array.prototype.slice.call(main.querySelectorAll(".cat"));
      var step = 300; // existing fold transition (0.25s) + a short pause
      var k = 0;
      cats.forEach(function (el) {
        if (folded[el.id]) return; // stays closed: skip, no delay
        setTimeout(function () { el.classList.remove("folded"); }, k * step);
        k++;
      });
    });
  });
})();
