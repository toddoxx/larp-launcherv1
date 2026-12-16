#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use base64::Engine as _;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

/* ---------- small helpers ---------- */

fn data_dir(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn path_str(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

// The user's home folder (Mac and Linux).
#[cfg(not(windows))]
fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

fn existing(p: PathBuf) -> Option<String> {
    p.is_file().then(|| path_str(&p))
}

// Compare paths ignoring case and slash style, as Windows does.
fn path_key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase().replace('/', "\\").trim_end_matches('\\').to_string()
}

fn urlenc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/* ---------- library file ---------- */

static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
async fn load(app: AppHandle) -> Value {
    let dir = data_dir(&app);
    let main = dir.join("library.json");
    let read = |p: &Path| {
        fs::read_to_string(p).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).filter(Value::is_object)
    };
    let (db, loaded) = match read(&main) {
        Some(v) => (v, true),
        None => {
            // A damaged library is kept aside, and the last good copy is used instead.
            if main.exists() {
                let _ = fs::copy(&main, dir.join("library.damaged.json"));
            }
            match read(&dir.join("library.bak.json")) {
                Some(v) => (v, true),
                None => (json!({ "games": [], "emulators": [], "meta": {} }), false),
            }
        }
    };
    let steam = tauri::async_runtime::spawn_blocking(scan_all).await.unwrap_or_default();
    json!({ "db": db, "loaded": loaded, "steam": steam })
}

// Writes to a temporary file first, so a crash mid-save can never leave a half-written library.
#[tauri::command]
async fn save(app: AppHandle, data: Value) -> Result<(), String> {
    let dir = data_dir(&app);
    let text = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let _guard = SAVE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let (main, tmp) = (dir.join("library.json"), dir.join("library.tmp"));
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        if main.exists() {
            let _ = fs::copy(&main, dir.join("library.bak.json"));
        }
        fs::rename(&tmp, &main).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// Deletes downloaded covers that no game uses any more.
#[tauri::command]
async fn prune_covers(app: AppHandle, keep: Vec<String>) -> usize {
    let dir = data_dir(&app).join("covers");
    let keep: HashSet<String> = keep.iter().map(|p| path_key(Path::new(p))).collect();
    let Ok(rd) = fs::read_dir(&dir) else { return 0 };
    rd.flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && !keep.contains(&path_key(p)))
        .filter(|p| fs::remove_file(p).is_ok())
        .count()
}

/* ---------- finding installed games ---------- */

#[derive(Serialize, Default)]
struct Detected {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    name: String,
    appid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    uri: Option<String>,
    // Art already on this PC: a cover-shaped image, and a wide banner as a last resort.
    #[serde(skip_serializing_if = "Option::is_none")]
    art: Option<String>,
    #[serde(rename = "artWide", skip_serializing_if = "Option::is_none")]
    art_wide: Option<String>,
}

fn steam_root() -> PathBuf {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam") {
            if let Ok(p) = k.get_value::<String, _>("SteamPath") {
                return PathBuf::from(p.replace('/', "\\"));
            }
        }
        PathBuf::from(r"C:\Program Files (x86)\Steam")
    }
    // On a Mac, Steam keeps its games list and art in the user's Application Support folder.
    #[cfg(target_os = "macos")]
    {
        home().join("Library").join("Application Support").join("Steam")
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        home().join(".steam").join("steam")
    }
}

// Minimal reader for Valve's key/value text format: every value that follows `"key"`.
fn all_kv(t: &str, k: &str) -> Vec<String> {
    let pat = format!("\"{k}\"");
    let (mut out, mut rest) = (vec![], t);
    while let Some(i) = rest.find(&pat) {
        rest = &rest[i + pat.len()..];
        if let Some(a) = rest.find('"') {
            let r = &rest[a + 1..];
            if let Some(b) = r.find('"') {
                out.push(r[..b].to_string());
                rest = &r[b + 1..];
            }
        }
    }
    out
}

fn steam_art(root: &Path, appid: &str) -> (Option<String>, Option<String>) {
    // A cover the user set inside Steam comes first.
    if let Ok(users) = fs::read_dir(root.join("userdata")) {
        for u in users.flatten() {
            let grid = u.path().join("config").join("grid");
            for ext in ["png", "jpg", "jpeg", "webp"] {
                if let Some(p) = existing(grid.join(format!("{appid}p.{ext}"))) {
                    return (Some(p), None);
                }
            }
        }
    }
    // Then the art Steam keeps for its own library, in the old flat layout or the newer per-game folders.
    let cache = root.join("appcache").join("librarycache");
    let mut art = existing(cache.join(format!("{appid}_library_600x900.jpg")));
    let mut wide = existing(cache.join(format!("{appid}_header.jpg")));
    let mut stack = vec![(cache.join(appid), 0u8)];
    while let Some((d, depth)) = stack.pop() {
        if art.is_some() && wide.is_some() {
            break;
        }
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                if depth < 2 {
                    stack.push((p, depth + 1));
                }
                continue;
            }
            match p.file_name().and_then(|n| n.to_str()) {
                Some("library_600x900.jpg") if art.is_none() => art = Some(path_str(&p)),
                Some("header.jpg") if wide.is_none() => wide = Some(path_str(&p)),
                _ => {}
            }
        }
    }
    (art, wide)
}

fn scan_steam() -> Vec<Detected> {
    let root = steam_root();
    let mut libs = vec![root.clone()];
    if let Ok(t) = fs::read_to_string(root.join("steamapps").join("libraryfolders.vdf")) {
        for p in all_kv(&t, "path") {
            let p = PathBuf::from(p.replace("\\\\", "\\"));
            if !libs.iter().any(|l| path_key(l) == path_key(&p)) {
                libs.push(p);
            }
        }
    }
    let mut games = vec![];
    for lib in libs {
        let Ok(rd) = fs::read_dir(lib.join("steamapps")) else { continue };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if !(n.starts_with("appmanifest_") && n.ends_with(".acf")) {
                continue;
            }
            let Ok(t) = fs::read_to_string(e.path()) else { continue };
            let id = all_kv(&t, "appid").into_iter().next();
            let name = all_kv(&t, "name").into_iter().next();
            let flags: u32 = all_kv(&t, "StateFlags").first().and_then(|s| s.parse().ok()).unwrap_or(0);
            let (Some(id), Some(name)) = (id, name) else { continue };
            // Only fully installed games; skip Steam's own tools and runtimes.
            if flags & 4 == 0
                || id == "228980"
                || ["Proton", "Steam Linux Runtime", "Steamworks"].iter().any(|s| name.contains(s))
            {
                continue;
            }
            let (art, art_wide) = steam_art(&root, &id);
            games.push(Detected { id: format!("steam:{id}"), kind: "steam".into(), name, appid: id, art, art_wide, uri: None });
        }
    }
    games
}

fn epic_data_dir() -> PathBuf {
    #[cfg(windows)]
    let base = PathBuf::from(std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into()));
    #[cfg(not(windows))]
    let base = home().join("Library").join("Application Support"); // where the Mac Epic Games Launcher keeps it
    base.join("Epic").join("EpicGamesLauncher").join("Data")
}

// The Epic Games Launcher keeps one manifest per installed item.
fn epic_manifests() -> Vec<Value> {
    let Ok(rd) = fs::read_dir(epic_data_dir().join("Manifests")) else { return vec![] };
    rd.flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "item"))
        .filter_map(|e| serde_json::from_str(&fs::read_to_string(e.path()).ok()?).ok())
        .collect()
}

fn scan_epic() -> Vec<Detected> {
    epic_manifests()
        .into_iter()
        .filter_map(|v| {
            let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
            if v.get("bIsIncompleteInstall").and_then(Value::as_bool).unwrap_or(false) {
                return None;
            }
            // DLC and add-ons have nothing to launch; engines and tools are not games.
            if s("LaunchExecutable").unwrap_or_default().is_empty() {
                return None;
            }
            let cats: Vec<&str> = v
                .get("AppCategories")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            if !cats.is_empty() && !cats.contains(&"games") {
                return None;
            }
            let (name, app, ns, item) = (s("DisplayName")?, s("AppName")?, s("CatalogNamespace")?, s("CatalogItemId")?);
            Some(Detected {
                id: format!("epic:{app}"),
                kind: "epic".into(),
                name,
                uri: Some(format!("com.epicgames.launcher://apps/{ns}%3A{item}%3A{app}?action=launch&silent=true")),
                appid: app,
                ..Default::default()
            })
        })
        .collect()
}

fn scan_all() -> Vec<Detected> {
    let mut all = scan_steam();
    all.extend(scan_epic());
    let mut seen = HashSet::new();
    all.retain(|g| seen.insert(g.id.clone()));
    all
}

#[tauri::command]
async fn steam() -> Vec<Detected> {
    tauri::async_runtime::spawn_blocking(scan_all).await.unwrap_or_default()
}

#[derive(Serialize)]
struct Found {
    name: &'static str,
    target: String,
}

#[tauri::command]
async fn detect_launchers() -> Vec<Found> {
    #[cfg(not(windows))]
    {
        // Mac apps live in /Applications, or in the Applications folder in the user's home folder.
        let list = [
            ("Steam", "Steam.app"),
            ("Epic Games Launcher", "Epic Games Launcher.app"),
            ("Minecraft Launcher", "Minecraft.app"),
            ("GOG Galaxy", "GOG Galaxy.app"),
            ("EA app", "EA app.app"),
            ("Ubisoft Connect", "Ubisoft Connect.app"),
            ("Battle.net", "Battle.net.app"),
        ];
        let dirs = [PathBuf::from("/Applications"), home().join("Applications")];
        let mut out: Vec<Found> = vec![];
        for (name, app) in list {
            if let Some(p) = dirs.iter().map(|d| d.join(app)).find(|p| p.exists()) {
                out.push(Found { name, target: path_str(&p) });
            }
        }
        out
    }
    #[cfg(windows)]
    detect_launchers_windows()
}

#[cfg(windows)]
fn detect_launchers_windows() -> Vec<Found> {
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| r"C:\Program Files (x86)".into());
    let list = [
        ("Minecraft Launcher", format!(r"{pf86}\Minecraft Launcher\MinecraftLauncher.exe")),
        ("Minecraft Launcher", format!(r"{pf}\Minecraft Launcher\MinecraftLauncher.exe")),
        ("Epic Games Launcher", format!(r"{pf86}\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe")),
        ("Epic Games Launcher", format!(r"{pf86}\Epic Games\Launcher\Portal\Binaries\Win32\EpicGamesLauncher.exe")),
        ("GOG Galaxy", format!(r"{pf86}\GOG Galaxy\GalaxyClient.exe")),
        ("EA app", format!(r"{pf}\Electronic Arts\EA Desktop\EA Desktop\EADesktop.exe")),
        ("Ubisoft Connect", format!(r"{pf86}\Ubisoft\Ubisoft Game Launcher\UbisoftConnect.exe")),
        ("Battle.net", format!(r"{pf86}\Battle.net\Battle.net Launcher.exe")),
    ];
    let mut out: Vec<Found> = vec![];
    // Steam can be installed anywhere, so its location comes from the registry.
    if let Some(p) = existing(steam_root().join("steam.exe")) {
        out.push(Found { name: "Steam", target: p });
    }
    for (name, target) in list {
        if Path::new(&target).exists() && !out.iter().any(|f| f.name == name) {
            out.push(Found { name, target });
        }
    }
    out
}

/* ---------- starting with Windows ---------- */

#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_NAME: &str = "Larp Launcher";
#[cfg(windows)]
const OLD_RUN_NAME: &str = "Larp Shelf"; // the app's earlier name

// On a Mac, a small file in ~/Library/LaunchAgents asks macOS to start the app when you sign in.
#[cfg(target_os = "macos")]
fn login_item() -> PathBuf {
    home().join("Library").join("LaunchAgents").join("local.shelf.larplauncher.plist")
}

// The .app bundle the running program is inside, so the login item opens the app the normal way.
#[cfg(target_os = "macos")]
fn app_bundle() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(exe.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")).map(Path::to_path_buf).unwrap_or(exe))
}

#[cfg(target_os = "macos")]
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[tauri::command]
fn autostart_get() -> bool {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(RUN_KEY)
            .map(|k| [RUN_NAME, OLD_RUN_NAME].iter().any(|n| k.get_value::<String, _>(n).is_ok()))
            .unwrap_or(false)
    }
    #[cfg(target_os = "macos")]
    {
        login_item().is_file()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    false
}

// Adds or removes Larp Launcher from the programs Windows starts when you sign in.
#[tauri::command]
fn autostart_set(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN_KEY).map_err(|e| e.to_string())?;
        let _ = key.delete_value(OLD_RUN_NAME);
        if on {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            key.set_value(RUN_NAME, &format!("\"{}\"", exe.display())).map_err(|e| e.to_string())
        } else {
            match key.delete_value(RUN_NAME) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let file = login_item();
        if !on {
            return match fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            };
        }
        let app = app_bundle()?;
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.shelf.larplauncher</string>
  <key>ProgramArguments</key><array><string>/usr/bin/open</string><string>{}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
"#,
            xml_escape(&path_str(&app))
        );
        fs::create_dir_all(file.parent().unwrap_or(Path::new("."))).map_err(|e| e.to_string())?;
        fs::write(&file, plist).map_err(|e| e.to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = on;
        Err("Starting with the computer is only available on Windows and Mac.".into())
    }
}

/* ---------- launching ---------- */

#[derive(Deserialize)]
struct Game {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    path: Option<String>,
    args: Option<String>,
    appid: Option<String>,
    uri: Option<String>,
}

#[derive(Deserialize)]
struct Emu {
    path: String,
    args: Option<String>,
}

#[derive(Serialize)]
struct Launch {
    ok: bool,
    error: Option<String>,
}

// Splits an argument string the way a command line does, keeping "quoted parts" together.
fn tokenize(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted, mut has) = (vec![], String::new(), false, false);
    for c in s.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                has = true;
            }
            c if c.is_whitespace() && !quoted => {
                if has || !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            c => cur.push(c),
        }
    }
    if has || !cur.is_empty() {
        out.push(cur);
    }
    out
}

// Opens a link, shortcut or program the way double-clicking it would. On Windows this also shows the
// admin prompt when one is needed.
fn shell_open(target: &str) {
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("explorer.exe");
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        c
    };
    #[cfg(target_os = "macos")]
    let mut c = Command::new("open");
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut c = Command::new("xdg-open");
    c.arg(target);
    let _ = c.spawn();
}

// A Mac app bundle (Dolphin.app) is a folder, so it is started with macOS's `open` command.
fn is_app_bundle(p: &str) -> bool {
    cfg!(target_os = "macos") && Path::new(p).extension().is_some_and(|x| x.eq_ignore_ascii_case("app"))
}

// `open -W` waits until the app quits, so play time is still counted. `-n` starts a new copy of an
// emulator, so it always gets the game to load even if it was already open.
fn open_app_command(app: &str, args: &[String], emulator: bool) -> Command {
    let mut c = Command::new("open");
    c.arg("-W");
    if emulator {
        c.arg("-n");
    }
    c.arg("-a").arg(app);
    if !args.is_empty() {
        c.arg("--args").args(args);
    }
    c
}

#[tauri::command]
async fn launch(app: AppHandle, game: Game, emu: Option<Emu>) -> Launch {
    let ok = || Launch { ok: true, error: None };
    let fail = |m: String| Launch { ok: false, error: Some(m) };

    match game.kind.as_str() {
        "steam" => {
            let id = game.appid.unwrap_or_default();
            if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
                return fail("This Steam game has no valid app id.".into());
            }
            shell_open(&format!("steam://rungameid/{id}"));
            return ok();
        }
        "epic" => {
            let u = game.uri.unwrap_or_default();
            if !u.starts_with("com.epicgames.launcher://") {
                return fail("This Epic game has no launch link. Reopen Larp Launcher to scan again.".into());
            }
            shell_open(&u);
            return ok();
        }
        _ => {}
    }

    let is_rom = game.kind == "rom";
    let (exe, args) = if is_rom {
        let Some(e) = emu else {
            return fail("This game's emulator was removed. Edit the game to pick another.".into());
        };
        let rom = game.path.unwrap_or_default();
        if rom.is_empty() || !Path::new(&rom).exists() {
            return fail(format!("Game file not found: {rom}"));
        }
        let args = tokenize(e.args.as_deref().unwrap_or("\"{rom}\""))
            .into_iter()
            .map(|a| a.replace("{rom}", &rom))
            .collect::<Vec<_>>();
        (e.path, args)
    } else {
        (game.path.unwrap_or_default(), tokenize(game.args.as_deref().unwrap_or("")))
    };

    // Links such as shell:AppsFolder\... (Microsoft Store apps) or other custom links
    if !is_rom && (exe.starts_with("shell:") || exe.contains("://")) {
        shell_open(&exe);
        return ok();
    }
    if exe.is_empty() || !Path::new(&exe).exists() {
        return fail(format!("{} not found: {exe}", if is_rom { "Emulator" } else { "Program" }));
    }
    // A launcher app on a Mac (Steam.app) is just opened, like any other launcher.
    if game.kind == "app" && is_app_bundle(&exe) {
        shell_open(&exe);
        return ok();
    }
    let cwd = Path::new(&exe).parent().map(Path::to_path_buf).unwrap_or_default();
    let start = Instant::now();
    let mut cmd = if is_app_bundle(&exe) { open_app_command(&exe, &args, is_rom) } else { Command::new(&exe) };
    if !is_app_bundle(&exe) {
        cmd.args(&args);
    }

    match cmd.current_dir(&cwd).spawn() {
        Ok(mut child) => {
            let (id, timed) = (game.id, game.kind != "app"); // launchers stay open, so their time isn't counted
            std::thread::spawn(move || {
                let _ = child.wait();
                if timed {
                    let _ = app.emit("played", json!({ "id": id, "seconds": start.elapsed().as_secs() }));
                }
            });
            ok()
        }
        // Shortcuts and programs that need admin rights can't be started directly; let Windows open them.
        Err(_) if !is_rom => {
            shell_open(&exe);
            ok()
        }
        Err(e) => fail(format!("Could not start {exe}: {e}")),
    }
}

/* ---------- files and images ---------- */

#[derive(Deserialize)]
struct Filter {
    name: String,
    extensions: Vec<String>,
}

#[tauri::command]
async fn pick(app: AppHandle, filters: Vec<Filter>, multi: bool) -> Vec<String> {
    let mut d = app.dialog().file();
    for f in &filters {
        if f.extensions.iter().any(|e| e == "*") {
            continue;
        }
        let ext: Vec<&str> = f.extensions.iter().map(String::as_str).collect();
        d = d.add_filter(&f.name, &ext);
    }
    let picked = if multi { d.blocking_pick_files().unwrap_or_default() } else { d.blocking_pick_file().into_iter().collect() };
    picked.into_iter().filter_map(|p| p.into_path().ok()).map(|p| path_str(&p)).collect()
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| path_str(&p))
}

/* ---------- finding games in a folder ---------- */

const MAX_DEPTH: usize = 8;
const MAX_FILES: usize = 100_000;

// The files a .cue sheet or .m3u playlist points to. Those discs and tracks belong to that game,
// so they aren't games of their own.
fn referenced_files(list: &Path) -> Vec<PathBuf> {
    let Ok(meta) = fs::metadata(list) else { return vec![] };
    if meta.len() > 1_000_000 {
        return vec![];
    }
    let Ok(bytes) = fs::read(list) else { return vec![] };
    let text = String::from_utf8_lossy(&bytes);
    let dir = list.parent().unwrap_or(Path::new(""));
    let is_cue = list.extension().is_some_and(|e| e.eq_ignore_ascii_case("cue"));
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            if is_cue {
                let rest = line.strip_prefix("FILE ").or_else(|| line.strip_prefix("file "))?.trim();
                let name = match rest.strip_prefix('"') {
                    Some(q) => q.split('"').next()?,
                    None => rest.split_whitespace().next()?,
                };
                Some(name.to_string())
            } else {
                (!line.is_empty() && !line.starts_with('#')).then(|| line.to_string())
            }
        })
        .map(|name| dir.join(name)) // path_key() treats / and \ alike
        .collect()
}

const GAMECUBE: &str = "Nintendo - GameCube";
const WII: &str = "Nintendo - Wii";

// Tells GameCube and Wii discs apart from their headers, as Dolphin does:
// plain images carry a magic number, and Dolphin's compressed formats record the disc type.
fn disc_console(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    match ext.as_str() {
        "wbfs" => return Some(WII),
        "iso" | "gcm" | "rvz" | "wia" | "gcz" => {}
        _ => return None,
    }
    let mut head = [0u8; 0x60];
    let mut f = fs::File::open(path).ok()?;
    let n = f.read(&mut head).ok()?;
    let be32 = |at: usize| (at + 4 <= n).then(|| u32::from_be_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]));
    let le32 = |at: usize| (at + 4 <= n).then(|| u32::from_le_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]));
    if head.starts_with(b"WIA\x01") || head.starts_with(b"RVZ\x01") {
        return match be32(0x48)? {
            1 => Some(GAMECUBE),
            2 => Some(WII),
            _ => None,
        };
    }
    if le32(0) == Some(0xB10B_C001) {
        return match le32(4)? {
            0 => Some(GAMECUBE),
            1 => Some(WII),
            _ => None,
        };
    }
    if be32(0x18) == Some(0x5D1C_9EA3) {
        return Some(WII);
    }
    if be32(0x1C) == Some(0xC233_9F3D) {
        return Some(GAMECUBE);
    }
    None
}

#[derive(Serialize)]
struct FoundRom {
    path: String,
    console: Option<&'static str>,
}

// The console of each file that says which it is for, in the same order.
#[tauri::command]
async fn detect_consoles(paths: Vec<String>) -> Vec<Option<&'static str>> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| disc_console(Path::new(p))).collect())
        .await
        .unwrap_or_default()
}

// Every game file in a folder (and the folders inside it, when `deep`) with one of `exts`.
fn scan_folder(root: &Path, exts: &[String], deep: bool) -> Result<Vec<FoundRom>, String> {
    if !root.is_dir() {
        return Err(format!("Folder not found: {}", root.display()));
    }
    let exts: HashSet<String> = exts.iter().map(|e| e.trim().trim_start_matches('.').to_lowercase()).filter(|e| !e.is_empty()).collect();
    let ext_of = |p: &Path| p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut files = vec![];
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if deep && depth < MAX_DEPTH {
                    stack.push((e.path(), depth + 1));
                }
            } else if files.len() < MAX_FILES {
                files.push(e.path());
            }
        }
    }
    let parts: HashSet<String> = files
        .iter()
        .filter(|f| matches!(ext_of(f).as_str(), "cue" | "m3u"))
        .flat_map(|f| referenced_files(f))
        .map(|p| path_key(&p))
        .collect();
    let mut games: Vec<FoundRom> = files
        .iter()
        .filter(|f| exts.contains(&ext_of(f)) && !parts.contains(&path_key(f)))
        .map(|f| FoundRom { path: path_str(f), console: disc_console(f) })
        .collect();
    games.sort_by_key(|g| g.path.to_lowercase());
    Ok(games)
}

#[tauri::command]
async fn scan_roms(folder: String, exts: Vec<String>, deep: bool) -> Result<Vec<FoundRom>, String> {
    tauri::async_runtime::spawn_blocking(move || scan_folder(Path::new(&folder), &exts, deep)).await.map_err(|e| e.to_string())?
}

const IMAGE_EXTS: [&str; 6] = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

// Lets the UI read a cover image, to measure it and find its main color.
#[tauri::command]
async fn read_image(path: String) -> Result<tauri::ipc::Response, String> {
    let p = Path::new(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err("Not an image file".into());
    }
    if fs::metadata(p).map_err(|e| e.to_string())?.len() > 40_000_000 {
        return Err("Image is too large".into());
    }
    fs::read(p).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/* ---------- cover art ---------- */

const UA: &str = "LarpLauncher/1.0";
const OFFLINE: &str = "Could not reach the cover art sites. Check your internet connection.";
const KEY_REJECTED: &str = "SteamGridDB did not accept your API key. Check it in Settings.";

// Counts requests that never reached a server, so "nothing found" can be told apart from "offline".
static NET_ERRORS: AtomicUsize = AtomicUsize::new(0);

fn http_get(url: &str, bearer: Option<&str>) -> Result<ureq::Response, ureq::Error> {
    let mut r = ureq::get(url).set("User-Agent", UA).timeout(Duration::from_secs(12));
    if let Some(k) = bearer {
        r = r.set("Authorization", &format!("Bearer {k}"));
    }
    let res = r.call();
    if let Err(ureq::Error::Transport(_)) = &res {
        NET_ERRORS.fetch_add(1, Ordering::Relaxed);
    }
    res
}

fn get_json(url: &str, bearer: Option<&str>) -> Option<Value> {
    http_get(url, bearer).ok()?.into_json().ok()
}

fn download(url: &str) -> Result<(Vec<u8>, &'static str), String> {
    let r = http_get(url, None).map_err(|e| e.to_string())?;
    let ct = r.content_type().to_lowercase();
    let ext = if ct.contains("png") {
        "png"
    } else if ct.contains("jpeg") || ct.contains("jpg") {
        "jpg"
    } else if ct.contains("webp") {
        "webp"
    } else {
        return Err("not an image".into());
    };
    let mut buf = vec![];
    r.into_reader().take(15_000_000).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() < 1000 {
        return Err("image too small".into());
    }
    Ok((buf, ext))
}

fn download_first(urls: &[String]) -> Option<(Vec<u8>, &'static str)> {
    urls.iter().find_map(|u| download(u).ok())
}

/* titles */

const ALIASES: [(&str, &str); 4] =
    [("gta", "grand theft auto"), ("cod", "call of duty"), ("nfs", "need for speed"), ("rdr", "red dead redemption")];

fn is_number(s: &str) -> bool {
    !s.is_empty() && (s.bytes().all(|b| b.is_ascii_digit()) || ["ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"].contains(&s))
}

// Cleans a title for searching: "Legend of Zelda, The - A Link to the Past (USA) [!]" becomes
// "The Legend of Zelda - A Link to the Past", and "GTA IV" becomes "grand theft auto IV".
fn clean_title(s: &str) -> String {
    let (mut out, mut depth) = (String::new(), 0i32);
    for c in s.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = (depth - 1).max(0),
            c if depth == 0 => out.push(if c == '_' { ' ' } else { c }),
            _ => {}
        }
    }
    let t = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let (head, tail) = match t.find(" - ") {
        Some(i) => (&t[..i], &t[i..]),
        None => (t.as_str(), ""),
    };
    let mut t = t.clone();
    for art in ["The", "A", "An"] {
        let suf = format!(", {art}");
        if head.ends_with(&suf) {
            t = format!("{art} {}{tail}", &head[..head.len() - suf.len()]);
            break;
        }
    }
    // Common short forms, alone or joined to a number: "GTA", "GTA4", "GTAIV"
    t.split(' ')
        .map(|w| {
            let lw = w.to_lowercase();
            for (short, full) in ALIASES {
                if lw == short {
                    return full.to_string();
                }
                if let Some(rest) = lw.strip_prefix(short) {
                    if is_number(rest) {
                        return format!("{full} {}", &w[short.len()..]);
                    }
                }
            }
            w.to_string()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

const EDITIONS: [&str; 20] = [
    "game of the year edition", "game of the year", "goty edition", "goty", "definitive edition", "legendary edition",
    "complete edition", "deluxe edition", "ultimate edition", "gold edition", "premium edition",
    "enhanced edition", "special edition", "anniversary edition", "standard edition", "remastered",
    "director s cut", "directors cut", "legacy", "enhanced",
];

// A key for comparing titles that ignores case, punctuation, "the", edition names and roman numerals,
// so "The Witcher III: Wild Hunt - Game of the Year Edition™" and "Witcher 3 Wild Hunt" match.
// Numerals go up to IX: X is left alone, since it is often part of a name (Mega Man X).
fn title_key(s: &str) -> String {
    let lower = clean_title(s).to_lowercase();
    let mut words: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    while let Some(n) = EDITIONS.iter().find_map(|e| {
        let ew: Vec<&str> = e.split(' ').collect();
        (words.len() > ew.len() && words.ends_with(&ew)).then_some(ew.len())
    }) {
        words.truncate(words.len() - n);
    }
    words
        .iter()
        .filter(|w| **w != "the")
        .map(|w| match *w {
            "ii" => "2",
            "iii" => "3",
            "iv" => "4",
            "v" => "5",
            "vi" => "6",
            "vii" => "7",
            "viii" => "8",
            "ix" => "9",
            // "x" stays a letter: "Mega Man X" is not "Mega Man 10".
            w => w,
        })
        .collect()
}

// Whether a title found online is certainly the game we want. Only the same title counts (editions aside):
// a subtitle can mean a different game, as with "Hollow Knight" and "Hollow Knight: Silksong".
// Near matches are still offered in the cover picker.
fn same_game(found: &str, want: &str) -> bool {
    !want.is_empty() && title_key(found) == want
}

/* art choices */

// One possible cover: shown as a choice in the cover picker, or used automatically when `exact`.
#[derive(Serialize)]
struct ArtOption {
    title: String,
    source: &'static str,
    thumb: String,
    urls: Vec<String>, // full-size image, then fallbacks
    #[serde(skip)]
    exact: bool,
}

/* Steam */

// Steam's own list of a game's art. Newer games keep their art at addresses that can't be guessed.
fn steam_asset_urls(assets: &Value) -> Vec<(&'static str, String)> {
    let Some(fmt) = assets.get("asset_url_format").and_then(Value::as_str) else { return vec![] };
    ["library_capsule_2x", "library_capsule", "header"]
        .into_iter()
        .filter_map(|k| assets.get(k).and_then(Value::as_str).map(|f| (k, f)))
        .map(|(k, f)| (k, format!("https://shared.steamstatic.com/store_item_assets/{}", fmt.replace("${FILENAME}", f))))
        .collect()
}

fn steam_option(appid: &str, title: &str, assets: Option<&Value>, exact: bool) -> ArtOption {
    let found = assets.map(steam_asset_urls).unwrap_or_default();
    let cdn = |f: &str| format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}/{f}");
    let mut urls: Vec<String> = found.iter().map(|(_, u)| u.clone()).collect();
    // Older games also have art at fixed addresses.
    urls.extend(["library_600x900_2x.jpg", "library_600x900.jpg", "header.jpg"].map(cdn));
    let thumb = found
        .iter()
        .find(|(k, _)| *k == "library_capsule")
        .or(found.first())
        .map(|(_, u)| u.clone())
        .unwrap_or_else(|| cdn("library_600x900.jpg"));
    ArtOption { title: title.into(), source: "Steam", thumb, urls, exact }
}

// Art for several Steam games, looked up in one request. `apps` is (app id, title, exact).
fn steam_options(apps: &[(String, String, bool)]) -> Vec<ArtOption> {
    if apps.is_empty() {
        return vec![];
    }
    let ids = apps.iter().map(|(a, _, _)| format!(r#"{{"appid":{a}}}"#)).collect::<Vec<_>>().join(",");
    let input = format!(
        r#"{{"ids":[{ids}],"context":{{"language":"english","country_code":"US"}},"data_request":{{"include_assets":true}}}}"#
    );
    let v = get_json(&format!("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json={}", urlenc(&input)), None);
    let items = v.as_ref().and_then(|v| v.pointer("/response/store_items")).and_then(Value::as_array);
    let id_of = |i: &Value| i.get("appid").or_else(|| i.get("id")).and_then(Value::as_u64).map(|n| n.to_string());
    apps.iter()
        .map(|(a, t, e)| {
            let assets = items.and_then(|it| it.iter().find(|i| id_of(i).as_deref() == Some(a.as_str()))).and_then(|i| i.get("assets"));
            steam_option(a, t, assets, *e)
        })
        .collect()
}

// Steam store search results: (app id, title).
fn steam_search(query: &str) -> Vec<(String, String)> {
    let url = format!("https://store.steampowered.com/api/storesearch/?term={}&l=english&cc=us", urlenc(&clean_title(query)));
    let Some(v) = get_json(&url, None) else { return vec![] };
    v.get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|i| Some((i.get("id")?.as_u64()?.to_string(), i.get("name")?.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

/* Epic */

// Picks the best images for one game out of the Epic Games Launcher's catalog file (base64-encoded JSON).
fn epic_images_from(catalog_b64: &str, namespace: &str, item: &str) -> Vec<String> {
    let clean: String = catalog_b64.chars().filter(|c| !c.is_whitespace()).collect();
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(clean) else { return vec![] };
    let Ok(items) = serde_json::from_slice::<Vec<Value>>(&bytes) else { return vec![] };
    let field = |i: &Value, k: &str| i.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let Some(entry) = items.iter().find(|i| field(i, "id") == item && field(i, "namespace") == namespace) else { return vec![] };
    let imgs = entry.get("keyImages").and_then(Value::as_array).cloned().unwrap_or_default();
    ["DieselGameBoxTall", "OfferImageTall", "Thumbnail", "DieselGameBox", "OfferImageWide"]
        .iter()
        .flat_map(|t| imgs.iter().filter(move |i| field(i, "type") == *t).map(move |i| field(i, "url")))
        .filter(|u| u.starts_with("https://"))
        .map(|u| u.replace(' ', "%20"))
        .collect()
}

// Official art for an installed Epic game, from the catalog the Epic Games Launcher keeps on this PC.
fn epic_options(app: &str, title: &str) -> Vec<ArtOption> {
    let manifests = epic_manifests();
    let Some(m) = manifests.iter().find(|m| m.get("AppName").and_then(Value::as_str) == Some(app)) else { return vec![] };
    let get = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("");
    let Ok(text) = fs::read_to_string(epic_data_dir().join("Catalog").join("catcache.bin")) else { return vec![] };
    let urls = epic_images_from(&text, get("CatalogNamespace"), get("CatalogItemId"));
    if urls.is_empty() {
        return vec![];
    }
    vec![ArtOption { title: title.into(), source: "Epic Games", thumb: urls[0].clone(), urls, exact: true }]
}

/* SteamGridDB */

// Err only when the key is rejected, so the UI can say so.
fn sgdb_get(key: &str, url: &str) -> Result<Option<Value>, String> {
    match http_get(url, Some(key)) {
        Ok(r) => Ok(r.into_json().ok()),
        Err(ureq::Error::Status(401 | 403, _)) => Err(KEY_REJECTED.into()),
        Err(_) => Ok(None),
    }
}

// SteamGridDB has the widest range of covers, for anyone with a free API key.
fn sgdb_options(key: &str, query: &str, appid: Option<&str>, want: &str, auto: bool) -> Result<Vec<ArtOption>, String> {
    const API: &str = "https://www.steamgriddb.com/api/v2";
    let grids = |path: &str| -> Result<Vec<(String, String)>, String> {
        let url = format!("{API}/grids/{path}?dimensions=600x900,342x482,660x930&mimes=image/png,image/jpeg,image/webp");
        let data = sgdb_get(key, &url)?.and_then(|v| v.get("data").and_then(Value::as_array).cloned()).unwrap_or_default();
        Ok(data
            .iter()
            .filter_map(|g| {
                let u = g.get("url")?.as_str()?.to_string();
                let t = g.get("thumb").and_then(Value::as_str).unwrap_or(&u).to_string();
                Some((u, t))
            })
            .collect())
    };
    let option = |title: &str, (url, thumb): (String, String), exact: bool| ArtOption {
        title: title.into(),
        source: "SteamGridDB",
        thumb,
        urls: vec![url],
        exact,
    };
    // A Steam game is looked up by its app id, so every result is the right game.
    if let Some(a) = appid {
        let n = if auto { 2 } else { 4 };
        return Ok(grids(&format!("steam/{a}"))?.into_iter().take(n).map(|g| option(query, g, true)).collect());
    }
    let Some(v) = sgdb_get(key, &format!("{API}/search/autocomplete/{}", urlenc(&clean_title(query))))? else {
        return Ok(vec![]);
    };
    let games: Vec<(u64, String)> = v
        .get("data")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|g| Some((g.get("id")?.as_u64()?, g.get("name")?.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    let mut out = vec![];
    for (id, name) in games.into_iter().filter(|(_, n)| !auto || same_game(n, want)).take(if auto { 1 } else { 3 }) {
        if let Some(g) = grids(&format!("game/{id}"))?.into_iter().next() {
            let exact = same_game(&name, want);
            out.push(option(&name, g, exact));
        }
    }
    Ok(out)
}

/* libretro box art, for emulator games */

fn pct_decode(s: &str) -> String {
    let s = s.replace("&amp;", "&");
    let b = s.as_bytes();
    let hex = |c: u8| (c as char).to_digit(16);
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// The collection is published both on libretro's site and on GitHub, one repository per console.
fn libretro_repo(system: &str) -> String {
    system.replace(' ', "_")
}

fn boxart_urls(system: &str, file: &str) -> Vec<String> {
    vec![
        format!("https://thumbnails.libretro.com/{}/Named_Boxarts/{}.png", urlenc(system), urlenc(file)),
        format!(
            "https://raw.githubusercontent.com/libretro-thumbnails/{}/master/Named_Boxarts/{}.png",
            urlenc(&libretro_repo(system)),
            urlenc(file)
        ),
    ]
}

fn boxart_names_from_site(system: &str) -> Option<Vec<String>> {
    let url = format!("https://thumbnails.libretro.com/{}/Named_Boxarts/", urlenc(system));
    let html = http_get(&url, None).ok()?.into_string().ok()?;
    let names: Vec<String> = html
        .split("href=\"")
        .skip(1)
        .filter_map(|p| p.find('"').map(|e| pct_decode(&p[..e])))
        .filter(|h| h.to_lowercase().ends_with(".png") && !h.contains('/'))
        .map(|h| h[..h.len() - 4].to_string())
        .collect();
    (!names.is_empty()).then_some(names)
}

fn boxart_names_from_github(system: &str) -> Option<Vec<String>> {
    let api = format!("https://api.github.com/repos/libretro-thumbnails/{}/git/trees", urlenc(&libretro_repo(system)));
    let root = get_json(&format!("{api}/master"), None)?;
    let sha = root
        .get("tree")?
        .as_array()?
        .iter()
        .find(|t| t.get("path").and_then(Value::as_str) == Some("Named_Boxarts"))?
        .get("sha")?
        .as_str()?
        .to_string();
    let sub = get_json(&format!("{api}/{sha}"), None)?;
    let names: Vec<String> = sub
        .get("tree")?
        .as_array()?
        .iter()
        .filter_map(|t| t.get("path").and_then(Value::as_str))
        .filter(|p| p.to_lowercase().ends_with(".png"))
        .map(|p| p[..p.len() - 4].to_string())
        .collect();
    (!names.is_empty()).then_some(names)
}

// (title key, file name) for every box-art file of one console.
type BoxartIndex = Vec<(String, String)>;

// Fetched once per console per session.
fn boxart_index(system: &str) -> Option<BoxartIndex> {
    static CACHE: OnceLock<Mutex<HashMap<String, BoxartIndex>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = cache.lock().ok()?.get(system) {
        return Some(v.clone());
    }
    let names = boxart_names_from_site(system).or_else(|| boxart_names_from_github(system))?;
    let index: BoxartIndex = names.into_iter().map(|n| (title_key(&n), n)).collect();
    cache.lock().ok()?.insert(system.to_string(), index.clone());
    Some(index)
}

fn boxart_option(system: &str, file: &str, exact: bool) -> ArtOption {
    let urls = boxart_urls(system, file);
    ArtOption { title: file.into(), source: "Box art", thumb: urls[0].clone(), urls, exact }
}

// The box-art file named exactly like the ROM file, which is how most ROM sets are named.
fn boxart_direct(system: &str, rom: &str) -> Vec<ArtOption> {
    let Some(stem) = Path::new(rom).file_stem().map(|s| s.to_string_lossy().into_owned()) else { return vec![] };
    let safe: String = stem.chars().map(|c| if "&*/:`<>?\\|\"".contains(c) { '_' } else { c }).collect();
    vec![boxart_option(system, &safe, true)]
}

// Box art whose title matches; in the picker, also titles that start with the search.
fn boxart_matches(system: &str, wants: &[String], auto: bool) -> Vec<ArtOption> {
    let Some(index) = boxart_index(system) else { return vec![] };
    let rank = |n: &str| ["(USA", "(World", "(Europe", "(Japan"].iter().position(|r| n.contains(r)).unwrap_or(9);
    let mut hits: Vec<(bool, &String)> = index
        .iter()
        .filter_map(|(k, n)| {
            if k.is_empty() {
                None
            } else if wants.contains(k) {
                Some((true, n))
            } else if !auto && wants.iter().any(|w| w.len() >= 4 && k.starts_with(w.as_str())) {
                Some((false, n))
            } else {
                None
            }
        })
        .collect();
    hits.sort_by_key(|(exact, n)| (!*exact, rank(n)));
    hits.into_iter().take(if auto { 3 } else { 8 }).map(|(e, n)| boxart_option(system, n, e)).collect()
}

/* finding art for one game */

#[derive(Deserialize)]
struct ScrapeReq {
    id: String,
    name: String,
    rom: Option<String>,
    systems: Option<Vec<String>>, // consoles to look in for box art, most likely first
    appid: Option<String>,
    key: Option<String>,
    query: Option<String>, // a search typed in the cover picker, instead of the game's name
}

// Goes through the art sources best first, handing each batch of choices to `visit`, which returns true to stop.
// Returns a warning when the SteamGridDB key was rejected.
fn art_sources(req: &ScrapeReq, auto: bool, mut visit: impl FnMut(Vec<ArtOption>) -> bool) -> Option<String> {
    let key = req.key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    let appid = req.appid.as_deref().filter(|a| !a.is_empty() && a.bytes().all(|b| b.is_ascii_digit()));
    let custom = req.query.as_deref().map(str::trim).filter(|q| !q.is_empty());
    let query = custom.unwrap_or(&req.name);
    let want = title_key(query);
    let mut warning = None;

    // 1. Official art from the store the game came from
    if custom.is_none() {
        let official = match (req.id.strip_prefix("epic:"), appid) {
            (Some(app), _) => epic_options(app, &req.name),
            (None, Some(a)) => steam_options(&[(a.to_string(), req.name.clone(), true)]),
            _ => vec![],
        };
        if visit(official) {
            return warning;
        }
    }
    // 2. SteamGridDB
    if let Some(k) = key {
        match sgdb_options(k, query, if custom.is_none() { appid } else { None }, &want, auto) {
            Ok(o) => {
                if visit(o) {
                    return warning;
                }
            }
            Err(e) => warning = Some(e), // still try the other sources
        }
    }
    // 3. Box art for emulator games, in each console the game might be for
    if let Some(rom) = req.rom.as_deref() {
        let wants = match custom {
            Some(q) => vec![title_key(q)],
            None => vec![title_key(Path::new(rom).file_stem().map(|s| s.to_string_lossy()).unwrap_or_default().as_ref()), want.clone()],
        };
        for sys in req.systems.iter().flatten().filter(|s| !s.is_empty()) {
            if custom.is_none() && visit(boxart_direct(sys, rom)) {
                return warning;
            }
            if visit(boxart_matches(sys, &wants, auto)) {
                return warning;
            }
        }
    }
    // 4. The Steam store, searched by title
    if appid.is_none() || custom.is_some() {
        let hits: Vec<(String, String, bool)> = steam_search(query)
            .into_iter()
            .map(|(a, t)| {
                let exact = same_game(&t, &want);
                (a, t, exact)
            })
            .filter(|(_, _, exact)| !auto || *exact)
            .take(if auto { 1 } else { 6 })
            .collect();
        if visit(steam_options(&hits)) {
            return warning;
        }
    }
    warning
}

fn save_cover(dir: &Path, id: &str, bytes: &[u8], ext: &str) -> Result<String, String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let p = dir.join(format!("{safe}-{stamp}.{ext}"));
    fs::write(&p, bytes).map_err(|e| e.to_string())?;
    Ok(path_str(&p))
}

#[derive(Serialize)]
struct FoundArt {
    path: String,
    title: String,
    source: &'static str,
}

// Saves the first cover that is certainly the right game.
fn scrape(dir: &Path, req: ScrapeReq) -> Result<Option<FoundArt>, String> {
    let net_errors_before = NET_ERRORS.load(Ordering::Relaxed);
    let mut got = None;
    let warning = art_sources(&req, true, |options| {
        for o in options.into_iter().filter(|o| o.exact) {
            if let Some(image) = download_first(&o.urls) {
                got = Some((image, o.title, o.source));
                return true;
            }
        }
        false
    });
    let Some(((bytes, ext), title, source)) = got else {
        return match warning {
            Some(w) => Err(w),
            None if NET_ERRORS.load(Ordering::Relaxed) != net_errors_before => Err(OFFLINE.into()),
            None => Ok(None),
        };
    };
    let path = save_cover(dir, &req.id, &bytes, ext)?;
    Ok(Some(FoundArt { path, title, source }))
}

// Finds cover art online for one game and saves it in the app's data folder.
#[tauri::command]
async fn scrape_cover(app: AppHandle, req: ScrapeReq) -> Result<Option<FoundArt>, String> {
    let dir = data_dir(&app).join("covers");
    tauri::async_runtime::spawn_blocking(move || scrape(&dir, req)).await.map_err(|e| e.to_string())?
}

// Every cover choice for the cover picker.
#[tauri::command]
async fn art_options(req: ScrapeReq) -> Result<Vec<ArtOption>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let net_errors_before = NET_ERRORS.load(Ordering::Relaxed);
        let mut all: Vec<ArtOption> = vec![];
        let warning = art_sources(&req, false, |options| {
            all.extend(options);
            false
        });
        let mut seen = HashSet::new();
        all.retain(|o| seen.insert(o.thumb.clone()));
        if all.is_empty() {
            if let Some(w) = warning {
                return Err(w);
            }
            if NET_ERRORS.load(Ordering::Relaxed) != net_errors_before {
                return Err(OFFLINE.into());
            }
        }
        Ok(all)
    })
    .await
    .map_err(|e| e.to_string())?
}

// Downloads the cover chosen in the picker.
#[tauri::command]
async fn save_art(app: AppHandle, id: String, urls: Vec<String>) -> Result<String, String> {
    let dir = data_dir(&app).join("covers");
    tauri::async_runtime::spawn_blocking(move || {
        let urls: Vec<String> = urls.into_iter().filter(|u| u.starts_with("https://")).collect();
        let (bytes, ext) = download_first(&urls).ok_or("Could not download that image. Try another one.")?;
        save_cover(&dir, &id, &bytes, ext)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            load,
            save,
            prune_covers,
            steam,
            detect_launchers,
            autostart_get,
            autostart_set,
            launch,
            pick,
            pick_folder,
            scan_roms,
            detect_consoles,
            read_image,
            scrape_cover,
            art_options,
            save_art
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Larp Launcher");
}
