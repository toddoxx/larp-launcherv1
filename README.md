# Larp Launcher

All your games in one place on Windows: Steam, Epic Games, other PC games, launchers, and emulators, on one shelf with cover art.

![Larp Launcher showing a shelf of games with cover art](docs/screenshot.png)

## Features

- **Finds your games:** installed Steam and Epic Games titles show up automatically, with their official covers.
- **Everything else too:** add any PC game, launcher (Steam, Epic Games Launcher, Minecraft Launcher, GOG Galaxy, EA app, Ubisoft Connect, Battle.net) or emulator.
- **Emulator games folders:** point an emulator at your ROMs folder and its games are added automatically, including subfolders and games you copy in later. Multi-disc games appear once.
- **GameCube and Wii sorted for you:** Dolphin games are recognized as GameCube or Wii from the game file itself.
- **Cover art:** found online automatically, or pick from a list of covers, or use your own image and move and resize it to fit.
- **Your shelf, your way:** pin games to My Games, mark favorites, drag games into your own order, and see your playtime.
- **57 themes**, 8 hover animations, adjustable cover size, and a sidebar you can trim down.
- **Small and fast:** written in Rust, with no browser bundled inside.

## Download

Get the latest version from the [Releases page](../../releases/latest):

| File | What it is |
| --- | --- |
| `Larp-Launcher-x.x.x-Setup.exe` | Installs Larp Launcher with a Start menu shortcut and an uninstaller. No admin rights needed. |
| `Larp-Launcher-x.x.x-Portable.exe` | Runs without installing. Put it in any folder. |

Requires Windows 10 or 11.

> **"Windows protected your PC"?** Windows shows this for apps that aren't code-signed, which is common for free hobby projects. Click **More info**, then **Run anyway**.

## Getting started

**Steam and Epic Games** need no setup. Games appear once they're installed and refresh whenever you switch back to the app.

**PC games:** click **Add PC game** and choose the game's `.exe`, a shortcut, or a link.

**Launchers:** click **Add launcher** and tick the ones you have. The Microsoft Store version of the Minecraft Launcher is always listed, because Windows doesn't let apps detect Store apps.

**Emulators:**
1. Click **Emulators**, then **Add emulator**.
2. Choose a preset (Dolphin, PCSX2, DuckStation, RPCS3, Ryujinx, Cemu, RetroArch) and select the emulator's program.
3. Tick the consoles it plays. The preset does this for you.
4. Optionally choose a **Games folder**. Its games are added right away and whenever you open the app.

You can also add individual game files with **Add ROMs**.

**Cover art:** covers are found automatically. To change one, hover over the game, click **⋯**, then **Find art online** to choose from a list, or drop in your own image. For more covers, especially for console and non-Steam games, add a free [SteamGridDB](https://www.steamgriddb.com) API key in **Settings > Cover art**.

## Tips

- **Arrange games** by dragging them. Each tab keeps its own order, and **Sort A–Z** in the top bar puts it back.
- **Keyboard:** Ctrl+F searches, Enter plays the selected game, and Alt + arrow keys move it.
- **Top bar:** it hides until you point at the top of the window. You can turn that off in **Settings > Top bar**.
- **Start with Windows:** turn it on in **Settings > Startup**.

## Where your data is kept

Your library, settings and downloaded covers are stored in `%APPDATA%\local.shelf`. Paste that into File Explorer's address bar to open it. Updating or reinstalling keeps them. A backup of your library, `library.bak.json`, is kept in the same folder.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| A game has the wrong cover | Click **⋯**, then **Find art online** and pick the right one. If the game's name is short, search for its full title. |
| A game has no cover | Try **Settings > Cover art > Look for missing art now**, or add a SteamGridDB key. |
| A Steam or Epic game is missing | Make sure it has finished installing, then click back into Larp Launcher to refresh. |
| Emulator games aren't added from the folder | Check the emulator's consoles are ticked and the **File types** match your files. |
| An emulator game won't start | Check the emulator's **Arguments**. `{rom}` is replaced with the game file, and some emulators need extra options. |
| Antivirus flags the app | New unsigned apps that start other programs are sometimes flagged by mistake. You can report it to your antivirus as a false positive. |

## Building it yourself

1. Install Rust from [rustup.rs](https://rustup.rs) and accept the Visual Studio C++ Build Tools option.
2. Double-click `build.bat`. The first build takes a few minutes, and later ones are much faster.
3. `Larp Launcher.exe` appears in the same folder.

For quicker testing while changing the interface, run `cargo tauri dev` in the project folder.

### Project layout

| Path | What's there |
| --- | --- |
| `ui/` | The interface: `index.html` (layout and styles), `renderer.js` (everything you see and click), `api.js` (the link to the Rust side) |
| `src-tauri/src/main.rs` | Finding games, launching them, reading files, and finding cover art |
| `src-tauri/tauri.conf.json` | App name, window, icons and installer settings |
| `.github/workflows/` | Automatic builds on GitHub |

### Publishing a new version

On GitHub, open **Actions**, choose **Release**, click **Run workflow**, and type a version number higher than the last one (for example `1.0.1`). In about 10 to 15 minutes the installer and portable version appear on the Releases page.

## Thanks

- [Tauri](https://tauri.app) and [Rust](https://www.rust-lang.org), which the app is built with
- [libretro-thumbnails](https://github.com/libretro-thumbnails) for console box art
- [SteamGridDB](https://www.steamgriddb.com) for community cover art

Larp Launcher is a fan-made project. It is not affiliated with Valve, Epic Games, Microsoft, Nintendo, or any other company whose games or launchers it works with.
