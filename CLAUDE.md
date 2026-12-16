# Larp Launcher: notes for Claude Code

A game launcher for Windows and Mac (Tauri 2 + Rust, plain HTML/JS interface). It finds Steam and Epic games, runs PC games, launchers and emulators, and finds cover art. The owner is not a programmer: explain changes in plain words, and build and test before saying something works.

## Layout

- `ui/index.html`: layout and all CSS. Colors are CSS variables set by the theme.
- `ui/renderer.js`: the whole interface, in labeled sections (state and saving, themes, drawing the shelf, dragging, dialogs, cover box, cover art lookup, settings, editors, emulators, games folders, events, startup).
- `ui/api.js`: every call to Rust (`invoke`) and event listener.
- `src-tauri/src/main.rs`: library file, Steam/Epic detection, launching, file pickers, image reading, folder scanning, GameCube/Wii detection, start with Windows, cover art search.
- `src-tauri/tauri.conf.json`: name, window, icons, CSP, NSIS installer (current-user install).
- `build.bat`: local Windows build, `cargo tauri build --no-bundle`, copies `Larp Launcher.exe` next to it. `build.command` is the Mac version (double-click in Finder), copies `Larp Launcher.app`.
- `.github/workflows/release.yml`: manual "Release" workflow. It takes a version number, sets it in tauri.conf.json and Cargo.toml, builds on Windows (Setup and Portable exes) and Mac (universal `.dmg` and a `.pkg` installer made with `pkgbuild`), then publishes them all to GitHub Releases. `build.yml` is the same test build on push to main, or started by hand. `bundle.targets` is `all`, so the workflows pick bundles with `--bundles`.
- `docs/screenshot.png`: README screenshot, made with sample games and generated art.

## Data

Saved in `%APPDATA%\local.shelf\library.json`. The identifier stays `local.shelf` even though the app was renamed from Shelf to Larp Shelf to Larp Launcher, so libraries carry over. Saves are atomic (tmp file, then rename), with `library.bak.json` kept as a backup. Saves from the interface are debounced and run one at a time, so never write the file another way.

- `db.games`: games added by hand or from folders: `exe` (PC), `app` (launcher), `rom` (with `emulatorId`, optional `system`, `fromFolder`).
- `db.meta[id]`: per-game extras for every game, Steam and Epic included: `mine` (My Games pin), `favorite`, `playtime`, `lastPlayed`, `cover`, `coverFit` {z,x,y,a}, `coverBg`, `coverAuto`, `coverFrom`, `scrapeTried`.
- `db.emulators`: `systems` (array of libretro console names), `folder`, `deep`, `exts`, `ignored` (folder games the user removed).
- `db.order[tab]`: the user's drag order per tab. `db.settings`: see `DEFAULTS` in renderer.js. `db.artVersion`: 2.
- Cover display settings: `view` (grid, row, discs), `shape` (portrait, square, wide), `corners`, `coverSize`, `showNames`. Theme `custom` is built by `makePalette()` from `customColor` and `customMode` (dark, light, or empty to decide from the color), and keeps text and accent readable.

## Rules learned the hard way

- **Wrong cover art is worse than none.** Automatic matching accepts exact title matches only. `title_key()` ignores case, punctuation, "the", edition words and roman numerals, and expands GTA/COD/NFS/RDR. Subtitles do not count ("Hollow Knight" is not "Hollow Knight: Silksong"). Near matches belong in the cover picker (`art_options`) for the user to choose.
- **Art sources, best first:** official store art (Epic's local `catcache.bin`, Steam's IStoreBrowseService GetItems, since newer Steam art URLs contain hashes and can't be guessed), then SteamGridDB (needs the user's key), then libretro box art (thumbnails.libretro.com, falling back to GitHub `libretro-thumbnails`), then a Steam store title search. Being offline must not mark games as "no art found" (see `NET_ERRORS`).
- **The CSP blocks `style=""` attributes,** because Tauri adds a nonce. Use `data-css` plus `applyCss()`, or set styles from JS.
- **The window's HTML drag-and-drop is taken over by Tauri** for dropping files. Game dragging is built from pointer events.
- Keep the interface in sentence case, plain words, and no "Shelf" in user-facing text.
- **Windows and Mac.** Windows-only Rust is behind `#[cfg(windows)]`, Mac-only behind `#[cfg(target_os = "macos")]`. On a Mac: Steam and Epic data are under `~/Library/Application Support`, links and launchers open with `open`, `.app` games and emulators start with `open -W` (`-n` for emulators) so play time is counted, and start at sign-in is a LaunchAgent plist. The interface picks words with `MAC`, `PC`, `ALT` and `OS_NAME` in renderer.js. This Linux container can't compile for Mac or Windows (native build tools), so check those with the GitHub test build. The Mac app is ad-hoc signed, not notarized.
- **Shelf cards carry the class `g`;** the hover previews in Settings don't. Layout and shape styles key off `body[data-view]` and `body[data-shape]` so the drag ghost (a clone on `body`) matches. Hand-made cover adjustments (`coverFit`) only apply to the Portrait shape, since they are stored for a 2:3 box.
- The sidebar is one flat list with counts. Steam, Epic, PC games and Launchers hide while they have no games; emulators always show.

## Testing

- `cd src-tauri && cargo clippy` should show no errors. One warning about a large `Err` variant is known and accepted.
- Run the app with `cargo tauri dev`. For a release build, use `build.bat`.
- The interface was tested headlessly with Playwright and a fake `window.__TAURI__` (96 checks). That suite isn't in the repo. Check changes by running the app.
