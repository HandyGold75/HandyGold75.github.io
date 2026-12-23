# HandyGold75

The website for [handygold75.com](https://handygold75.com).

A plain, static site — **no frameworks, no build step, no server, no proxy.**
Everything in this repo deploys directly via GitHub Pages: edit a file, commit, push.

## Layout

```
/
├── index.html          # Home (root)
├── 404.html            # Redirects to /index.html (meta refresh)
├── CNAME               # www.handygold75.com — do not touch
├── favicon.ico
├── .gitignore
├── .nojekyll
├── docs/               # Shared, non-page files
│   ├── style.css       # THE stylesheet — one shared file for all pages
│   ├── nav.js          # Shared: sidebar toggle, active-page highlight, back-to-top
│   ├── transition.js   # Shared: page in/out animation (included on every page)
│   ├── assets/         # Images, in subfolders named after the page that uses them
│   │   ├── Contact/    # PNG icons: GitHub, Discord, Steam, YouTube, Twitch, Snapchat, Spotify, KSuite (mail), Signal
│   │   ├── Links/      # PNG icons per link (see LINKS array in pages/Links/links.js)
│   │   └── General/    # Show-H.svg / Hide-H.svg sidebar arrows, Transparent.svg
│   └── fonts/
│       ├── OpenDyslexic/  # R/B/I/BI .otf — body font
│       └── Hack/          # regular/bold/italic/bolditalic .woff2 — monospace accent
└── pages/              # All pages except index: one folder per page, named after the page
    ├── Links/          # links.html + links.js (data-driven grid, category fold state)
    ├── Contact/        # contact.html (static staggered rows)
    ├── Spotify/        # spotify.html + spotify.js (auth done — now-playing widget coming)
    └── Games/          # games.html + games.js (hub, data-driven) + games.css
        └── APong/      # each game = one subfolder: <Name>.html (+ .css, .js, own SKILL.md)
```

## Notes

- The site must stay self-contained: **relative paths only, no CDN dependencies, no external scripts.**
- Fonts and images are vendored under `docs/` and served from the same origin.
- `SKILL.md` documents how to work on this project in detail — read it before making changes.

## History

This repo previously held the old Go→WASM site (Go server + WASM frontend, built with `make`).
It has been replaced by this plain static rewrite; the old architecture is no longer in use.
