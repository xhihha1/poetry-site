# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A static, vanilla HTML/CSS/JS site ("詩歌" — hymnal + Bible reader) with no build system,
no package manager, and no test suite. It's deployed as-is to GitHub Pages.

## Running locally

```bash
python server.py        # serves the repo root at http://localhost:8000
```

or on Windows, double-click `run.bat`, which starts `server.py` and opens
`http://localhost:8000/bible.html` in Chrome.

There is no build/lint step — edit HTML/CSS/JS directly and reload the browser. Tests live in
`tools/tests/` and are run by hand (the browser ones need Google Chrome and start their own
servers):

```bash
node tools/tests/tiles-rules.test.js
python3 tools/build_offline_index.py && node tools/tests/offline.test.mjs .
node tools/tests/score.test.mjs .
node tools/tests/favorites.test.mjs .
node tools/tests/search.test.js
node tools/tests/roadmap.test.js
node tools/tests/lyrics.test.mjs .   # after build_offline_index.py
```

See `HANDOFF.md` for the current state of work and open items.

## Deployment

Pushing to `master` triggers `.github/workflows/static.yml`, which uploads the entire
repo as-is to GitHub Pages. There is no build step in CI either.

## Architecture

### Two independent features sharing one shell page

`index.html` is a single-page app with a tab-based shell (`#body-tab`) that toggles
`.block-area` divs (`showElement`/`hideElement`/`hideAllBlockAreas`) to switch between:

- **Hymnal book browser** (`book-page` → `book-keyboard` → `book-song`): the user picks a
  songbook (radio buttons, values `D`/`B`/`N`/`X`/`L`), types a song number on the on-screen
  keypad, and the app renders that song as one or more `<img>` pages. Song images are pre-rendered
  images (not generated at runtime) with a per-book naming/path convention (see below); the app just
  probes for `{page}.webp`, `{page}-1.webp`, `{page}-2.webp`, ... until a probe 404s.
- **Bible reader** (`read-page`): loads a New Testament book as Markdown from `bible/NewTestament/`,
  renders it with `marked.min.js`, splits paragraphs into per-line `<div class="line">`s, and offers
  click-to-read and "read all" via the browser's `SpeechSynthesis` API (`zh-TW`), with font-size
  controls and auto-scroll to the currently-spoken line.

Most of this logic lives inline in `<script>` in `index.html` itself, plus
`script/newTestament.js` (an near-duplicate of the Bible-reading logic, also loaded by
`index.html`, and used standalone by `bible.html` for a minimal/demo version of the same reader).
When changing Bible-reading behavior, check both `index.html`'s inline script and
`script/newTestament.js` — they currently duplicate the same functions
(`loadAndReadMarkdown`, `readLine`, `readAllLine`, `pauseReading`, `resumeReading`, `genList`, etc.).

### Songbook image directories

Each songbook is a directory of pre-rendered page images, one directory per book code:

| Book code | Directory            | Filename pattern              | Number padding |
|-----------|-----------------------|--------------------------------|-----------------|
| `D`       | `shi_ge/`             | `D_NNN[-i].webp`               | 3 digits        |
| `B`       | `bu_chong_ben/`       | `B_NNNN[-i].webp`               | 4 digits        |
| `N`       | `xin_ge_song_yong/`   | `N_NNN[-i].webp`               | 3 digits        |
| `X`       | `hong_ben/`           | `X_NNN[-i].webp`               | 3 digits        |
| `L`       | `lan_ben/`            | `L_NNN[-i].webp`               | 3 digits        |

The `-i` suffix (`-1`, `-2`, ...) marks continuation pages for a song that spans multiple images;
`index.html`'s `submitInput()` probes sequential suffixes and stops at the first missing file.
Per-book name/folder/padding live in the `BOOKS` table in `index.html`'s inline script (its `max`
is only a fallback hint; it's refreshed from `offline-songs.json` when present).

Song links: while a song is on screen the address bar is `index.html?song=D_355` (via
`history.replaceState`), and the 分享 button shares/copies that URL. On load, `?song=` (also
accepts `D355`, `B15`, `b_0015`) opens that song directly. Recently opened songs are kept in
localStorage `poetry:recent-v1` and shown as chips on the book page.
The ☆ button next to 分享 stars the song on screen (any book); favorites live only on that device
in localStorage `poetry:favorites-v1` (`[{book, num, title?}]`, newest first) and are listed on top
of the book page.
Song pages are lossless WebP (same pixels as the scanned PNGs, ~30% of the size). Adding a new
song means adding correctly-named PNGs or WebPs to the matching directory — no code changes
needed: the deploy workflow runs `tools/songs_to_webp.sh`, which converts any song PNG to
WebP (run it locally too before testing new songs with `python server.py`).

### Bible content

`bible/NewTestament/*.md` holds one Markdown file per book (e.g. `Matthew.md`). Each book also has
an `_o` variant (e.g. `Matthew_o.md`) that keeps the original verse-number prefixes (`1:1`, `1:2`,
...) inline in the text; the non-`_o` file has those stripped for cleaner read-aloud/display. The
`topicList` array (book code → Chinese display name) is duplicated in `index.html`'s inline script
and in `script/newTestament.js`/`bible.html` — keep them in sync if books are added or renamed.

### Other pages

- `bible.html` — standalone minimal demo of the Markdown reader (same logic as the Bible-reader
  panel in `index.html`, not integrated with the tab shell).
- `jianpu-editor.html` (desktop, text-syntax editor) and `jianpu-mobile.html` (phone, tap-to-edit
  keypad) — standalone 簡譜 editors, spec in `SPEC.md`. Both are self-contained except for
  `script/jianpuRoadmap.js` and `script/pianoVoice.js` (parsing, SVG
  rendering, playback inline) and share the localStorage key `jianpu-editor:source-v1`
  and JSON export format, so they edit the same song. Reached from the ☰ menu (`#more-menu`) in
  `index.html`'s tab bar.
- `jianpu/{book}/{book}_{NNN}.json` — song library of editor exports, named like the song images
  (same book codes and padding, e.g. `jianpu/D/D_178.json`). Adding a file is enough: the song
  page probes for it after `submitInput()` and, if found, shows a play bar (`#song-player`) driven
  by `script/jianpuPlayer.js`, which plays the JSON's `measures` field (no notation parsing). The
  mobile editor opens songs from here (`?song=D_178` or its 詩歌庫 sheet); both editors load
  `D_178.json` as the first-visit example.
  Most `jianpu/` files (all five books) were read from the song images locally: `tools/jianpu_ocr.py` (needs
  numpy/scipy/pillow; prints ✓ when beats and syllable counts check out) writes note text, and
  `tools/build_jianpu.mjs` turns the songs listed in `tools/jianpu_headers.json` (key, time, tempo,
  checked by eye) into JSON without overwriting existing files (`jianpu_fixes.json`: book misprints). Low/high octave dots are not
  covered by its checks. Triplets, repeats, endings, D.C., Segno/D.S. and key changes (`1=F`)
  are written in the editors' syntax (SPEC.md §4.3). Double dots (`..`) are not supported either: write `1'. ~ 1'__`. `jianpu_fixes.json` also holds slurs the
  book leaves out inside triplets; `checkedByEye` in `build_jianpu.mjs` lists songs whose
  lyrics text can't confirm the note count. Books X and L have no lyrics text at all: their titles
  are in `tools/jianpu_titles.json`, only the first page of a song is read (`-1`, `-2` are the
  same song in another key or language; same for the Capo pages of N), and `align_check` in the
  OCR compares each note with the characters printed under it instead. Where lyrics sit tight
  under the notes, the top of a character can pass for a low octave dot: look at those by eye.
- `script/pianoVoice.js` — the piano sound of 簡譜 playback (synthesised, no samples), shared by
  `jianpuPlayer.js` and both editors; also moves a song an octave when its notes lie too high.
  Echo songs with two printed voices (e.g. B_0107, B_0815) hold only the leading voice.
- `script/jianpuRoadmap.js` — playing order of repeats, endings, Fine/D.C./D.S., key changes, triplets and ties
  (pure, runs under node). Shared by `script/songScore.js`, both editors and `build_jianpu.mjs`;
  the JSON's `measures` have repeats written out, so `jianpuPlayer.js` knows nothing of them.
- Lyrics: a song JSON's `source` may contain lyric lines `w1: …`, `w2: …` (one per verse). The
  editors only keep them (desktop skips them when parsing notes; mobile stores them as a
  `lyrics` line and writes them back). `script/songScore.js` parses `source` itself (notes,
  slurs, labels, lyrics — not the JSON's `measures`), and `index.html`'s `renderSongScore()` puts
  the interactive score under the song images. Lyrics imported on the device win over the JSON's
  own `w` lines when they fit the notes exactly (`songScore.withLyrics()`).
  Syllables: one CJK char per note; rests and slur continuations get none; `_` = empty; a verse
  shorter than the melody borrows the rest from w1 (chorus written once). Playback goes through
  `jianpuPlayer.play(song, {startIndex, onNote, onEnd})`, where indexes count every note/rest in
  play order — keep songScore's note list and jianpuPlayer's counting in sync.
- Lyric search and lyrics text (books D/B/N): `tools/build_lyrics.py` writes two files.
  `lyrics/search-index.json` (committed, in the service worker's `SHELL`) has titles and hashed
  character pairs only (X/L: titles only); `script/songSearch.js` (pure, runs under node) searches it for the 搜尋
  tab (`search-page`). `lyrics-private/lyrics.json` (gitignored) is the full text: the user
  imports it in `apps/offline.html`, `script/lyricsStore.js` keeps it in the `my-lyrics` cache on
  that device, and `renderSongLyrics()` in `index.html` shows it under the images unless the song
  has an interactive score. The site is public, so keep the full text out of the repo. The hash
  and variant folding must match between the tool and `songSearch.js` (the fold table travels
  in the index).
- `apps/` — small standalone tool apps, reached from the ☰ menu's「更多 APP」entry
  (`apps/index.html`, a card list). `piano.html` and `drum.html` are self-contained (Web Audio
  synthesis inline, no libraries) and share `apps/apps.css` for the top bar. Adding a tool means
  a new page in `apps/` plus one `<a class="app-item">` card in `apps/index.html`.
- `apps/tiles.html` — 捷運拼牌, a 2–4 player online tile game. Rules are pure functions in
  `apps/tiles/rules.js` (no DOM; runs under node too). Rooms are stored through
  `apps/tiles/net.js`: Firebase Realtime Database (`rooms/{4-digit code}`, every move is a
  transaction on the whole room) when `apps/tiles/firebase-config.js` has a config, otherwise a
  localStorage fallback where tabs on one device act as separate players (player id is per tab
  in that mode). A turn is edited locally and only written on 完成/抽牌.
  `rules.suggest(board, hand, melded)` (also pure) powers the 💡提示 / 🤖自動出牌 buttons;
  自動出牌 fills the local turn with it and goes through the same 完成 path.
- `backup.html` — appears to be a leftover "add to home screen" demo/reference page, not linked
  from `index.html`.

### PWA setup and offline songs

`manifest.json` + the `<link rel="manifest">`/apple-* meta tags in `index.html` make the site
installable as a home-screen PWA.

`sw.js` (registered by `index.html` and `apps/offline.html`) makes the hymnal work offline:
- The app shell listed in `SHELL` (index, css, js, covers, icons) is network-first with a cached
  fallback. If you add a file `index.html` needs, add it to `SHELL`; if you bump a `?v=` query
  in `index.html`, bump it there too.
- Song images (the five book directories) and `jianpu/` JSON are served from Cache Storage when
  present. `apps/offline.html` downloads whole books into one cache per book (`songs-D`, ...)
  and records each file's hash in the `offline-settings` cache, so it can offer to re-download
  songs that were added or changed. Songs viewed online also go into `songs-viewed` unless
  the user turns that off.
- `offline-songs.json` (book → files with size and hash) is generated, not committed: the
  deploy workflow runs `python3 tools/build_offline_index.py`. Run it yourself to test offline
  downloads locally. Adding song images still needs no code change.
- The Bible reader is intentionally not cached for offline use.
