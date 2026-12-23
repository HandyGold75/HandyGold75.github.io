// HandyGold75 - Games page: renders the games grid from the data below.
//
// A game is a folder under pages/Games/ named after the game (see SKILL.md,
// section 4.6, for the import process). To list a game, add a line to the
// GAMES array; a new "cat" value creates a category automatically, exactly
// like the links page.

(function () {
  var GAMES = [
    // name,     folder,   entry,        text,                                   cat
    { name: "APong", folder: "APong", entry: "APong.html", text: "Another game of Pong. Take on a CPU opponent at three difficulty levels, or play a local two-player match. Fight with the classic two paddles, or take the triangle and square fields with three or four.", cat: "Arcade" },
    { name: "ASnake", folder: "ASnake", entry: "ASnake.html", text: "Another game of Snake. Eat the peas to grow, wrap through the walls, and don't hit your own tail. Set your own speed, pea rate and field size - the field is always square.", cat: "Arcade" }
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
