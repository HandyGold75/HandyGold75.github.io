// HandyGold75 - Games page: renders the games grid from the data below.
//
// A game is a folder under pages/Games/ named after the game (see SKILL.md,
// section 4.6, for the import process). To list a game, add a line to the
// GAMES array; a new "cat" value creates a category automatically, exactly
// like the links page.

(function () {
  var GAMES = [
    // name,     folder,   entry,        text,                                   cat
    { name: "APong", folder: "APong", entry: "APong.html", text: "Another game of Pong - the classic paddle duel, solo vs CPU or local two-player.", cat: "Arcade" },
    { name: "ASnake", folder: "ASnake", entry: "ASnake.html", text: "Another game of Snake - eat the peas, wrap through the walls, don't hit your own tail.", cat: "Arcade" }
  ];

  document.addEventListener("DOMContentLoaded", function () {
    var main = document.querySelector("#mainpage .content") || document.getElementById("mainpage");
    var cats = {}; // cat name -> games (insertion order preserved)
    var order = [];

    GAMES.forEach(function (g) {
      if (!cats[g.cat]) { cats[g.cat] = []; order.push(g.cat); }
      cats[g.cat].push(g);
    });

    order.forEach(function (cat) {
      var catDiv = document.createElement("div");
      catDiv.className = "cat game_cat";

      var h2 = document.createElement("h2");
      h2.textContent = cat;
      catDiv.appendChild(h2);

      var grid = document.createElement("div");
      grid.className = "cat_links games";
      cats[cat].forEach(function (g) {
        var wrap = document.createElement("div");
        wrap.className = "game";

        // clickable sub-header (styled like the links-page category h2)
        // that opens the game's own page
        var title = document.createElement("h2");
        title.className = "game-title";
        var link = document.createElement("a");
        link.href = g.folder + "/" + g.entry;
        link.textContent = g.name;
        title.appendChild(link);
        wrap.appendChild(title);

        // short description under the sub-header
        if (g.text) {
          var txt = document.createElement("p");
          txt.className = "game-desc";
          txt.textContent = g.text;
          wrap.appendChild(txt);
        }

        grid.appendChild(wrap);
      });
      catDiv.appendChild(grid);
      main.appendChild(catDiv);
    });
  });
})();
