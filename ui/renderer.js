/* Larp Launcher: the whole interface. Talks to the Rust side through window.api (see api.js). */

/* ---------- helpers ---------- */

const $ = s => document.querySelector(s);
// Mac or Windows: decides a few words (PC or Mac, Alt or Option) and which files the pickers offer.
const MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
const PC = MAC ? 'Mac' : 'PC';
const ALT = MAC ? 'Option' : 'Alt';
const OS_NAME = MAC ? 'your Mac' : 'Windows';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The app's security rules block style="" attributes, so styles are written to data-css and applied here.
const applyCss = root => root.querySelectorAll('[data-css]').forEach(e => { e.style.cssText = e.dataset.css; });
const base = p => p.split(/[\\/]/).pop();
const noExt = n => n.replace(/\.[^.]+$/, '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const r3 = n => Math.round(n * 1000) / 1000;
const hue = s => Math.abs([...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)) % 360;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

function fmtTime(sec) {
  if (!sec || sec < 60) return '';
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

// "Legend of Zelda, The (USA) [!].sfc" becomes "The Legend of Zelda".
function cleanRomName(path) {
  const raw = noExt(base(path));
  let t = raw.replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(.*?), (The|A|An)( - .*)?$/);
  if (m) t = `${m[2]} ${m[1]}${m[3] || ''}`;
  return t || raw;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

/* ---------- constants ---------- */

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const IMG = new RegExp(`\\.(${IMAGE_EXTS.join('|')})$`, 'i');
const FILTERS = {
  exe: MAC ? [{ name: 'Apps', extensions: ['app', 'command', 'sh'] }] : [{ name: 'Programs', extensions: ['exe', 'bat', 'cmd', 'lnk', 'url'] }],
  img: [{ name: 'Images', extensions: IMAGE_EXTS }],
  any: [{ name: 'All files', extensions: ['*'] }]
};
const PRESETS = {
  'Other': '"{rom}"',
  'Dolphin': '-b -e "{rom}"',
  'PCSX2': '-batch -- "{rom}"',
  'DuckStation': '-batch -- "{rom}"',
  'RPCS3': '"{rom}"',
  'Ryujinx': '"{rom}"',
  'Cemu': '-g "{rom}"',
  'RetroArch': MAC ? '-L "<cores folder>/<core>_libretro.dylib" "{rom}"' : '-L "cores\\<core>.dll" "{rom}"'
};
// Console names as libretro's box-art collection spells them.
const SYSTEMS = [
  ['Nintendo - Nintendo Entertainment System', 'NES'], ['Nintendo - Super Nintendo Entertainment System', 'Super Nintendo'],
  ['Nintendo - Nintendo 64', 'Nintendo 64'], ['Nintendo - GameCube', 'GameCube'], ['Nintendo - Wii', 'Wii'],
  ['Nintendo - Game Boy', 'Game Boy'], ['Nintendo - Game Boy Color', 'Game Boy Color'], ['Nintendo - Game Boy Advance', 'Game Boy Advance'],
  ['Nintendo - Nintendo DS', 'Nintendo DS'], ['Nintendo - Nintendo 3DS', 'Nintendo 3DS'],
  ['Sony - PlayStation', 'PlayStation'], ['Sony - PlayStation 2', 'PlayStation 2'], ['Sony - PlayStation 3', 'PlayStation 3'], ['Sony - PlayStation Portable', 'PSP'],
  ['Sega - Master System - Mark III', 'Master System'], ['Sega - Mega Drive - Genesis', 'Genesis / Mega Drive'], ['Sega - Saturn', 'Saturn'], ['Sega - Dreamcast', 'Dreamcast'],
  ['Atari - 2600', 'Atari 2600'], ['FBNeo - Arcade Games', 'Arcade']
];
const GC = 'Nintendo - GameCube', WII = 'Nintendo - Wii';
const PRESET_SYSTEMS = { Dolphin: [GC, WII], PCSX2: ['Sony - PlayStation 2'], DuckStation: ['Sony - PlayStation'], RPCS3: ['Sony - PlayStation 3'] };
// The game files each console uses, for finding games in a folder.
const CONSOLE_EXTS = {
  'Nintendo - Nintendo Entertainment System': ['nes', 'fds', 'unf'], 'Nintendo - Super Nintendo Entertainment System': ['sfc', 'smc'],
  'Nintendo - Nintendo 64': ['n64', 'z64', 'v64'], [GC]: ['iso', 'gcm', 'rvz', 'gcz', 'ciso'], [WII]: ['iso', 'wbfs', 'rvz', 'wia', 'gcz'],
  'Nintendo - Game Boy': ['gb'], 'Nintendo - Game Boy Color': ['gbc'], 'Nintendo - Game Boy Advance': ['gba'],
  'Nintendo - Nintendo DS': ['nds'], 'Nintendo - Nintendo 3DS': ['3ds', 'cci', 'cxi', 'cia'],
  'Sony - PlayStation': ['cue', 'chd', 'pbp', 'm3u'], 'Sony - PlayStation 2': ['iso', 'chd', 'cso'], 'Sony - PlayStation 3': ['iso'],
  'Sony - PlayStation Portable': ['iso', 'cso', 'pbp'], 'Sega - Master System - Mark III': ['sms'], 'Sega - Mega Drive - Genesis': ['md', 'gen', 'smd'],
  'Sega - Saturn': ['cue', 'chd', 'm3u'], 'Sega - Dreamcast': ['gdi', 'cdi', 'chd', 'm3u'], 'Atari - 2600': ['a26'], 'FBNeo - Arcade Games': ['zip']
};
const PRESET_EXTS = { Ryujinx: ['nsp', 'xci'], Cemu: ['wud', 'wux', 'wua', 'rpx'] };
const ANY_EXTS = [...new Set([...Object.values(CONSOLE_EXTS).flat().filter(x => x !== 'zip'), ...Object.values(PRESET_EXTS).flat()])];
const consoleName = sys => SYSTEMS.find(([v]) => v === sys)?.[1] || sys;
const emuSystems = e => Array.isArray(e?.systems) ? e.systems : e?.system ? [e.system] : [];
const defaultExts = systems => systems.length ? [...new Set(systems.flatMap(s => CONSOLE_EXTS[s] || []))] : ANY_EXTS;
const extsOf = e => e.exts?.length ? e.exts : defaultExts(emuSystems(e));
const parseExts = t => [...new Set(t.split(/[\s,;]+/).map(x => x.replace(/^\*?\./, '').toLowerCase()).filter(Boolean))];

const THEMES = {
  midnight: { name: 'Midnight', dark: 1, v: { bg: '#141720', panel: '#1b1f2b', raise: '#262c3d', line: '#2a3042', text: '#ebe9f4', mute: '#8b90a7', accent: '#ff6f91', ink: '#2a0a14', danger: '#ff8a8a' } },
  graphite: { name: 'Graphite', dark: 1, v: { bg: '#18181b', panel: '#212125', raise: '#2c2c32', line: '#36363d', text: '#ececf0', mute: '#92929d', accent: '#6cb6ff', ink: '#03213a', danger: '#ff8a8a' } },
  forest:   { name: 'Forest',   dark: 1, v: { bg: '#101719', panel: '#162124', raise: '#1e2e32', line: '#27393d', text: '#e3eee8', mute: '#84a094', accent: '#6fd69a', ink: '#06260f', danger: '#ff9a8a' } },
  dusk:     { name: 'Dusk',     dark: 1, v: { bg: '#191325', panel: '#211a33', raise: '#2d2442', line: '#3a2f55', text: '#efe9fa', mute: '#9e92ba', accent: '#ffb454', ink: '#3a2200', danger: '#ff8a9a' } },
  ocean:    { name: 'Ocean',    dark: 1, v: { bg: '#0f1a24', panel: '#15232f', raise: '#1d3140', line: '#254055', text: '#e2eef7', mute: '#7f9bb0', accent: '#4dd0e1', ink: '#032a30', danger: '#ff8a8a' } },
  crimson:  { name: 'Crimson',  dark: 1, v: { bg: '#1c1215', panel: '#261a1e', raise: '#33242a', line: '#43303a', text: '#f5e9ec', mute: '#b0959c', accent: '#ff4d5e', ink: '#2b0509', danger: '#ff8a8a' } },
  neon:     { name: 'Neon',     dark: 1, v: { bg: '#0d0b17', panel: '#151228', raise: '#1f1b3a', line: '#2c2752', text: '#eceaff', mute: '#8f8bc0', accent: '#00f0c8', ink: '#00241e', danger: '#ff8aa8' } },
  obsidian: { name: 'Obsidian', dark: 1, v: { bg: '#0e0e0e', panel: '#171717', raise: '#232323', line: '#2f2f2f', text: '#f0ece4', mute: '#9a948a', accent: '#d4af37', ink: '#261d00', danger: '#ff8a8a' } },
  coffee:   { name: 'Coffee',   dark: 1, v: { bg: '#1b1512', panel: '#251d18', raise: '#322720', line: '#42342b', text: '#f1e7dc', mute: '#a8917f', accent: '#e0a96d', ink: '#2e1a05', danger: '#ff9a8a' } },
  nord:     { name: 'Nord',     dark: 1, v: { bg: '#2e3440', panel: '#343b49', raise: '#3f4859', line: '#4c566a', text: '#eceff4', mute: '#9aa5b8', accent: '#88c0d0', ink: '#1d2b30', danger: '#e58a94' } },
  daylight: { name: 'Daylight', dark: 0, v: { bg: '#f1f3f8', panel: '#ffffff', raise: '#e5e9f2', line: '#d3d9e6', text: '#1b2130', mute: '#646e86', accent: '#e0376f', ink: '#ffffff', danger: '#c93a3a' } },
  mint:     { name: 'Mint',     dark: 0, v: { bg: '#edf4f0', panel: '#fafffc', raise: '#dbeae1', line: '#c5dbce', text: '#15261d', mute: '#587666', accent: '#1c8a60', ink: '#ffffff', danger: '#c93a3a' } },
  sunrise:  { name: 'Sunrise',  dark: 0, v: { bg: '#faf1ec', panel: '#fffaf7', raise: '#f2dfd5', line: '#e6cdc0', text: '#2b1a15', mute: '#85665c', accent: '#d4501a', ink: '#ffffff', danger: '#c0392b' } },
  lavender: { name: 'Lavender', dark: 0, v: { bg: '#f3f0fa', panel: '#fdfcff', raise: '#e7e1f5', line: '#d6cdea', text: '#221b33', mute: '#70658a', accent: '#7c4dff', ink: '#ffffff', danger: '#c93a3a' } },
  sky:      { name: 'Sky',      dark: 0, v: { bg: '#eef6fb', panel: '#fcfeff', raise: '#dcecf6', line: '#c6dfee', text: '#12263a', mute: '#5a7690', accent: '#0d8bd9', ink: '#ffffff', danger: '#c93a3a' } },
  lemon:    { name: 'Lemon',    dark: 0, v: { bg: '#fbf8e8', panel: '#fffef5', raise: '#f3edc8', line: '#e6deae', text: '#2a2710', mute: '#7d7740', accent: '#9a7400', ink: '#ffffff', danger: '#c0392b' } },
  rosewater:{ name: 'Rosewater',dark: 0, v: { bg: '#fbeff2', panel: '#fffafb', raise: '#f6dfe5', line: '#ebc9d3', text: '#2e1820', mute: '#8a6573', accent: '#c2185b', ink: '#ffffff', danger: '#c0392b' } },
  abyss: { name: 'Abyss', dark: 1, v: { bg: '#0b1220', panel: '#10192d', raise: '#162440', line: '#1a2b4c', text: '#e9ecf2', mute: '#8d98b0', accent: '#5b8cff', ink: '#071027', danger: '#ff8a8a' } },
  ember: { name: 'Ember', dark: 1, v: { bg: '#1a1210', panel: '#251a17', raise: '#352521', line: '#3e2b26', text: '#f1ebe9', mute: '#b0948d', accent: '#ff7a45', ink: '#271007', danger: '#ff8a8a' } },
  moss: { name: 'Moss', dark: 1, v: { bg: '#111611', panel: '#192019', raise: '#242e24', line: '#2b372b', text: '#ebefeb', mute: '#92ab92', accent: '#a3d977', ink: '#16240a', danger: '#ff8a8a' } },
  plum: { name: 'Plum', dark: 1, v: { bg: '#1b1220', panel: '#25182b', raise: '#32223c', line: '#3b2746', text: '#eee9f2', mute: '#a38db0', accent: '#d38cff', ink: '#1b0727', danger: '#ff8a8a' } },
  slate: { name: 'Slate', dark: 1, v: { bg: '#14181d', panel: '#1b2128', raise: '#262d37', line: '#2c3540', text: '#eaedf0', mute: '#8d9cb0', accent: '#7fd1c7', ink: '#0c221f', danger: '#ff8a8a' } },
  volt: { name: 'Volt', dark: 1, v: { bg: '#0f0d16', panel: '#171421', raise: '#221d31', line: '#28233b', text: '#ebe9f2', mute: '#948db0', accent: '#f5e000', ink: '#272407', danger: '#ff8a8a' } },
  synthwave: { name: 'Synthwave', dark: 1, v: { bg: '#1a1030', panel: '#21143d', raise: '#2c1b51', line: '#321f5c', text: '#ebe9f2', mute: '#988db0', accent: '#ff71ce', ink: '#27071c', danger: '#ff8a8a' } },
  vampire: { name: 'Vampire', dark: 1, v: { bg: '#22212c', panel: '#2a2936', raise: '#353445', line: '#3c3a4e', text: '#ebebf0', mute: '#9f9cb4', accent: '#bd93f9', ink: '#140727', danger: '#ff8a8a' } },
  jungle: { name: 'Jungle', dark: 1, v: { bg: '#0f1a14', panel: '#16251d', raise: '#1f3529', line: '#243f31', text: '#e9f2ed', mute: '#8db09d', accent: '#3ddc84', ink: '#072715', danger: '#ff8a8a' } },
  amber: { name: 'Amber', dark: 1, v: { bg: '#1a1610', panel: '#251f17', raise: '#352d21', line: '#3e3526', text: '#f1eee9', mute: '#b0a28d', accent: '#ffb000', ink: '#271d07', danger: '#ff8a8a' } },
  starlight: { name: 'Starlight', dark: 1, v: { bg: '#0e1630', panel: '#121c3e', raise: '#182552', line: '#1b2b5d', text: '#e9ebf2', mute: '#8d95b0', accent: '#ffd166', ink: '#271d07', danger: '#ff8a8a' } },
  arcticnight: { name: 'Arctic Night', dark: 1, v: { bg: '#101820', panel: '#16212c', raise: '#1e2e3d', line: '#243547', text: '#e9edf2', mute: '#8d9eb0', accent: '#9ad7ff', ink: '#071a27', danger: '#ff8a8a' } },
  cherry: { name: 'Cherry', dark: 1, v: { bg: '#1a0f14', panel: '#25161d', raise: '#351f29', line: '#3f2431', text: '#f2e9ed', mute: '#b08d9d', accent: '#ff5c8a', ink: '#270710', danger: '#ff8a8a' } },
  copper: { name: 'Copper', dark: 1, v: { bg: '#181311', panel: '#221b18', raise: '#312723', line: '#3a2e29', text: '#f0ecea', mute: '#af978e', accent: '#e08a5b', ink: '#271207', danger: '#ff8a8a' } },
  matrix: { name: 'Matrix', dark: 1, v: { bg: '#090f0a', panel: '#101a11', raise: '#192a1c', line: '#1f3422', text: '#e9f2ea', mute: '#8db092', accent: '#39ff6a', ink: '#07270f', danger: '#ff8a8a' } },
  thunder: { name: 'Thunder', dark: 1, v: { bg: '#1b1f27', panel: '#222732', raise: '#2d3341', line: '#333b4a', text: '#eaecf0', mute: '#909bb2', accent: '#a0b4ff', ink: '#070e27', danger: '#ff8a8a' } },
  royal: { name: 'Royal', dark: 1, v: { bg: '#151033', panel: '#1b1441', raise: '#231a54', line: '#271e60', text: '#eae9f2', mute: '#928db0', accent: '#8f7bff', ink: '#0c0727', danger: '#ff8a8a' } },
  lagoon: { name: 'Lagoon', dark: 1, v: { bg: '#0b1b1d', panel: '#10272a', raise: '#17383c', line: '#1b4348', text: '#e9f1f2', mute: '#8dacb0', accent: '#2ee6c9', ink: '#072722', danger: '#ff8a8a' } },
  sakuranight: { name: 'Sakura Night', dark: 1, v: { bg: '#1c1419', panel: '#261b22', raise: '#352630', line: '#3e2c38', text: '#f0eaee', mute: '#ae8ea2', accent: '#ffa3c4', ink: '#270712', danger: '#ff8a8a' } },
  monochrome: { name: 'Monochrome', dark: 1, v: { bg: '#111214', panel: '#191b1e', raise: '#25272b', line: '#2c2f34', text: '#ecedef', mute: '#969ba6', accent: '#e6e6e6', ink: '#171717', danger: '#ff8a8a' } },
  paper: { name: 'Paper', dark: 0, v: { bg: '#f7f5f0', panel: '#fbfbf8', raise: '#eeeadf', line: '#e3ddcb', text: '#282315', mute: '#726955', accent: '#2f6fde', ink: '#ffffff', danger: '#c0392b' } },
  cloud: { name: 'Cloud', dark: 0, v: { bg: '#f3f5f9', panel: '#fbfcfd', raise: '#e2e7f0', line: '#ced6e6', text: '#151c28', mute: '#5b667b', accent: '#4263eb', ink: '#ffffff', danger: '#bc382a' } },
  peach: { name: 'Peach', dark: 0, v: { bg: '#fff3ec', panel: '#fffbf9', raise: '#ffe3d3', line: '#ffd0b4', text: '#281c15', mute: '#786559', accent: '#ca4d0c', ink: '#ffffff', danger: '#bc382a' } },
  seafoam: { name: 'Seafoam', dark: 0, v: { bg: '#eef8f5', panel: '#f7fcfa', raise: '#dcf1ea', line: '#c6e8de', text: '#152822', mute: '#536f66', accent: '#0e8476', ink: '#ffffff', danger: '#c0392b' } },
  sand: { name: 'Sand', dark: 0, v: { bg: '#f6f0e4', panel: '#f9f5ee', raise: '#f0e5d1', line: '#e8d9ba', text: '#282215', mute: '#6f6453', accent: '#a4681e', ink: '#ffffff', danger: '#bc382a' } },
  blossom: { name: 'Blossom', dark: 0, v: { bg: '#fdf0f5', panel: '#fefbfc', raise: '#fadae6', line: '#f6bed4', text: '#28151c', mute: '#7b5b67', accent: '#d6336c', ink: '#ffffff', danger: '#b43628' } },
  glacier: { name: 'Glacier', dark: 0, v: { bg: '#eef4f8', panel: '#f7fafc', raise: '#dce8f1', line: '#c6dae8', text: '#152028', mute: '#576875', accent: '#1971c2', ink: '#ffffff', danger: '#bc382a' } },
  sage: { name: 'Sage', dark: 0, v: { bg: '#f1f5ee', panel: '#f8faf6', raise: '#e4ecde', line: '#d4e0cb', text: '#1d2717', mute: '#5d6c51', accent: '#5c7f3a', ink: '#ffffff', danger: '#bc382a' } },
  honey: { name: 'Honey', dark: 0, v: { bg: '#fdf6e3', panel: '#fefaef', raise: '#fbeecb', line: '#f9e5af', text: '#282315', mute: '#726a55', accent: '#a86500', ink: '#ffffff', danger: '#c0392b' } },
  grape: { name: 'Grape', dark: 0, v: { bg: '#f7f0f9', panel: '#fcf9fd', raise: '#eddef2', line: '#e2c8e9', text: '#241528', mute: '#745b7b', accent: '#9c36b5', ink: '#ffffff', danger: '#b83729' } },
  coral: { name: 'Coral', dark: 0, v: { bg: '#fff1ef', panel: '#fffcfc', raise: '#ffdbd6', line: '#ffc0b7', text: '#281815', mute: '#7b5f5b', accent: '#dd3232', ink: '#ffffff', danger: '#b83729' } },
  meadow: { name: 'Meadow', dark: 0, v: { bg: '#f0f7ee', panel: '#f8fbf7', raise: '#e1efdd', line: '#cee5c8', text: '#192815', mute: '#5a6f53', accent: '#2a863c', ink: '#ffffff', danger: '#c0392b' } },
  harbor: { name: 'Harbor', dark: 0, v: { bg: '#ecf3f9', panel: '#f6f9fc', raise: '#d9e7f3', line: '#c1d8ec', text: '#151f28', mute: '#576675', accent: '#0b7285', ink: '#ffffff', danger: '#b83729' } },
  pebble: { name: 'Pebble', dark: 0, v: { bg: '#f2f3f5', panel: '#f9fafb', raise: '#e4e6ea', line: '#d2d6dd', text: '#1b1d23', mute: '#5d6679', accent: '#495057', ink: '#ffffff', danger: '#b83729' } },
  pistachio: { name: 'Pistachio', dark: 0, v: { bg: '#f3f8ec', panel: '#f9fbf5', raise: '#e7f1d9', line: '#d9e9c3', text: '#202815', mute: '#626f53', accent: '#50800d', ink: '#ffffff', danger: '#c0392b' } },
  rosegold: { name: 'Rose Gold', dark: 0, v: { bg: '#fbf3f0', panel: '#fefbfa', raise: '#f6e3dc', line: '#efd0c4', text: '#281a15', mute: '#786259', accent: '#ad5f6a', ink: '#ffffff', danger: '#bc382a' } },
  periwinkle: { name: 'Periwinkle', dark: 0, v: { bg: '#f1f2fd', panel: '#fcfcff', raise: '#dbddfa', line: '#c0c4f6', text: '#151728', mute: '#5b5e7b', accent: '#5f5fdf', ink: '#ffffff', danger: '#b03527' } },
  clay: { name: 'Clay', dark: 0, v: { bg: '#f5efe9', panel: '#f9f5f2', raise: '#ede2d7', line: '#e3d3c2', text: '#281f15', mute: '#726255', accent: '#9c4f2e', ink: '#ffffff', danger: '#b83729' } },
  nautical: { name: 'Nautical', dark: 0, v: { bg: '#fbf9f4', panel: '#fefefd', raise: '#f4efe1', line: '#ece3cb', text: '#282315', mute: '#756c57', accent: '#1d3557', ink: '#ffffff', danger: '#c0392b' } },
  pop: { name: 'Pop', dark: 0, v: { bg: '#fdfbff', panel: '#fefcff', raise: '#f0e2ff', line: '#e1c3ff', text: '#1f1528', mute: '#6b5b7b', accent: '#e60064', ink: '#ffffff', danger: '#bc382a' } }
};

const HOVER_FX = [['none', 'None'], ['grow', 'Grow'], ['lift', 'Lift'], ['tilt', 'Tilt'], ['glow', 'Glow'], ['shine', 'Shine'], ['bounce', 'Bounce'], ['float', 'Float']];
const FX_SPEEDS = [['slow', 'Relaxed', '.3s'], ['normal', 'Normal', '.18s'], ['fast', 'Quick', '.1s']];
// How the shelf shows covers. SHAPES: [key, label, width / height, how much wider the column is than a portrait one].
const VIEWS = [['grid', 'Grid'], ['row', 'Row'], ['discs', 'Discs']];
const SHAPES = [['portrait', 'Portrait', 2 / 3, 1], ['square', 'Square', 1, 1.15], ['wide', 'Wide', 16 / 9, 1.7]];
const CORNERS = [['sharp', 'Sharp', '2px'], ['rounded', 'Rounded', '8px'], ['round', 'Round', '18px']];
const DEFAULTS = { hoverFx: 'grow', fxSpeed: 'normal', coverSize: 170, theme: 'midnight', hidden: [], autoHideBar: true, snap: true, autoArt: true, sgdbKey: '', openSections: ['covers'],
                   view: 'grid', shape: 'portrait', corners: 'rounded', showNames: true, customColor: '#2f4f8f', customMode: '' };
const TOP_NAV = [['mine', 'My Games'], ['all', 'All games'], ['fav', 'Favorites'], ['recent', 'Recently played']];
const SOURCE_NAV = [['steam', 'Steam'], ['epic', 'Epic Games'], ['pc', `${PC} games`], ['app', 'Launchers']];
const SIDEBAR_OPTS = [...TOP_NAV, ...SOURCE_NAV, ['emus', 'Emulators']];
const STEAM_CDN = (appid, file) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/${file}`;

/* ---------- state and saving ---------- */

// db.games: games added by hand (PC games, launchers, ROMs). db.meta: per-game extras such as pins,
// favorites, playtime and covers, keyed by game id, for every game including Steam and Epic ones.
// db.order: game ids in the order you arranged them, per tab.
let db = { games: [], emulators: [], meta: {}, order: {}, settings: { ...DEFAULTS } };
let steam = [], filter = 'mine', q = '', ready = false;

const metaOf = id => (db.meta[id] ||= {});
const gameExists = id => db.games.some(g => g.id === id) || steam.some(g => g.id === id);

// Saves are grouped and written one at a time, so an older copy can never land after a newer one.
let saveTimer = 0, saveChain = Promise.resolve();
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 120); }
function flushSave() {
  clearTimeout(saveTimer);
  const snapshot = structuredClone(db);
  saveChain = saveChain.then(() => api.save(snapshot)).catch(e => toast('Could not save your library: ' + e));
  return saveChain;
}
window.addEventListener('beforeunload', flushSave);

/* ---------- themes and settings ---------- */

// Color math for building a whole theme out of one color.
const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
function rgbHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, d / (1 - Math.abs(2 * l - 1)), l];
}
function hslHex(h, s, l) {
  s = Math.max(0, Math.min(1, s)); l = Math.max(0, Math.min(1, l));
  const a = s * Math.min(l, 1 - l);
  const f = n => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
  return '#' + f(0) + f(8) + f(4);
}
const luminance = hex => {
  const [r, g, b] = hexRgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const validColor = c => /^#[0-9a-f]{6}$/i.test(c || '') ? c.toLowerCase() : DEFAULTS.customColor;
const isDarkColor = c => luminance(validColor(c)) < 0.25;

// "Your color": the picked color sets the background and panels; the accent comes from across the color wheel,
// made bright (or deep) enough to stand out. mode is 'dark', 'light', or empty to decide from the color.
function makePalette(color, mode) {
  const hex = validColor(color), [h, s, l] = rgbHsl(hexRgb(hex));
  const dark = mode ? mode === 'dark' : isDarkColor(hex);
  const tint = Math.min(s, dark ? 0.4 : 0.5);
  let v;
  if (dark) {
    const own = l <= 0.16, L = own ? l : 0.11, S = own ? s : tint; // a dark enough color is used exactly
    v = { bg: own ? hex : hslHex(h, S, L), panel: hslHex(h, S, L + 0.045), raise: hslHex(h, S, L + 0.1), line: hslHex(h, S, L + 0.14),
          text: hslHex(h, Math.min(s, 0.25), 0.93), mute: hslHex(h, Math.min(s, 0.2), 0.66), danger: '#ff8a8a' };
  } else {
    const own = l >= 0.9, L = own ? l : 0.95, S = own ? s : tint;
    v = { bg: own ? hex : hslHex(h, S, L), panel: hslHex(h, S, Math.min(0.995, L + 0.035)), raise: hslHex(h, S, L - 0.06), line: hslHex(h, S, L - 0.12),
          text: hslHex(h, Math.min(s, 0.35), 0.13), mute: hslHex(h, Math.min(s, 0.2), 0.4), danger: '#c0392b' };
  }
  // Text is made light or dark enough to read on the panels, for very saturated colors.
  for (let tl = dark ? 0.93 : 0.13, i = 0; i < 6 && contrast(v.text, v.panel) < 7; i++) v.text = hslHex(h, Math.min(s, 0.25), tl += dark ? 0.01 : -0.02);
  // Faint text (sources, play time) is made just light or dark enough to read on the panels.
  for (let ml = dark ? 0.66 : 0.4, i = 0; i < 20 && contrast(v.mute, v.panel) < 4.5; i++) v.mute = hslHex(h, Math.min(s, 0.2), ml += dark ? 0.02 : -0.02);
  const ah = s < 0.08 ? 345 : (h + 150) % 360; // a gray gets pink, as in the Midnight theme
  // Brighter (dark themes) or deeper (light themes) until it stands out and the text on accent buttons is easy to read.
  const deep = hslHex(ah, 0.6, 0.1), inkFor = a => contrast(deep, a) >= contrast('#ffffff', a) ? deep : '#ffffff';
  let al = dark ? 0.66 : 0.44;
  v.accent = hslHex(ah, 0.85, al);
  for (let i = 0; i < 30 && (contrast(v.accent, v.bg) < 3.2 || contrast(inkFor(v.accent), v.accent) < 4.5); i++) {
    v.accent = hslHex(ah, 0.85, al += dark ? 0.02 : -0.02);
  }
  v.ink = inkFor(v.accent); // text on accent buttons
  return { name: 'Your color', dark: dark ? 1 : 0, v };
}

const themeOf = id => id === 'custom' ? makePalette(db.settings.customColor, db.settings.customMode) : THEMES[id] || THEMES.midnight;
function paintTheme(t) {
  const st = document.documentElement.style;
  for (const [k, v] of Object.entries(t.v)) st.setProperty('--' + k, v);
  st.colorScheme = t.dark ? 'dark' : 'light';
}
function applyTheme(id) {
  const t = themeOf(id);
  paintTheme(t);
  try { localStorage.setItem('shelf-theme', id); localStorage.setItem('shelf-theme-colors', JSON.stringify(t)); } catch {}
}
// Early, so the window never flashes the wrong colors.
try { paintTheme(JSON.parse(localStorage.getItem('shelf-theme-colors')) || themeOf(localStorage.getItem('shelf-theme') || 'midnight')); } catch { paintTheme(THEMES.midnight); }

const pick = (list, k, d = 0) => list.find(([x]) => x === k) || list[d];
const viewNow = () => pick(VIEWS, db.settings.view)[0];
const shapeNow = () => viewNow() === 'discs' ? 'disc' : pick(SHAPES, db.settings.shape)[0];
const boxAspect = () => viewNow() === 'discs' ? 1 : pick(SHAPES, db.settings.shape)[2];

function applySettings() {
  const s = db.settings, root = document.documentElement.style, body = document.body;
  const view = viewNow(), shape = pick(SHAPES, s.shape), corner = pick(CORNERS, s.corners, 1);
  const width = s.coverSize * (view === 'discs' ? 1 : shape[3]) * (view === 'row' ? 1.3 : 1);
  root.setProperty('--cover-w', Math.round(width) + 'px');
  root.setProperty('--cover-ar', String(boxAspect()));
  root.setProperty('--cover-r', corner[2]);
  body.dataset.view = view;
  body.dataset.shape = shapeNow();
  body.classList.toggle('nonames', s.showNames === false);
  applyTheme(s.theme);
  document.body.classList.toggle('autohide', !!db.settings.autoHideBar);
  $('#grid').dataset.hover = HOVER_FX.some(([k]) => k === db.settings.hoverFx) ? db.settings.hoverFx : 'grow';
  document.documentElement.style.setProperty('--fx-dur', (FX_SPEEDS.find(([k]) => k === db.settings.fxSpeed) || FX_SPEEDS[1])[2]);
  syncSettingsUi();
  updateArrows();
}

// Marks the chosen options in the top bar and in Settings, and colors the "Your color" preview.
function syncSettingsUi() {
  const s = db.settings, custom = themeOf('custom');
  const now = { view: viewNow(), shape: pick(SHAPES, s.shape)[0], corners: pick(CORNERS, s.corners, 1)[0], customMode: custom.dark ? 'dark' : 'light' };
  document.querySelectorAll('[data-set]').forEach(b => b.setAttribute('aria-pressed', now[b.dataset.set] === b.dataset.v));
  document.querySelectorAll('[data-t]').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === s.theme));
  const sw = document.querySelector('[data-t=custom] .sw');
  if (sw) [...sw.children].forEach((i, n) => { i.style.background = [custom.v.bg, custom.v.panel, custom.v.text, custom.v.accent][n]; });
}

// Layout, shape and corner buttons, in the top bar and in Settings.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-set]');
  if (!b || !ready) return;
  db.settings[b.dataset.set] = b.dataset.v;
  if (b.dataset.set === 'customMode') db.settings.theme = 'custom';
  applySettings(); render(); save();
});

// The Tilt animation leans the cover toward the pointer, with a light that follows it.
let tilted = null;
function untilt() { tilted?.style.removeProperty('--rx'); tilted?.style.removeProperty('--ry'); tilted = null; }
document.addEventListener('pointermove', e => {
  const cover = e.target.closest?.('[data-hover=tilt] > .card')?.querySelector('.cover');
  if (tilted && tilted !== cover) untilt();
  if (!cover || drag?.started) return;
  const r = cover.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  cover.style.setProperty('--rx', ((x - 0.5) * 18).toFixed(1) + 'deg');
  cover.style.setProperty('--ry', ((0.5 - y) * 18).toFixed(1) + 'deg');
  cover.style.setProperty('--gx', (x * 100).toFixed(0) + '%');
  cover.style.setProperty('--gy', (y * 100).toFixed(0) + '%');
  tilted = cover;
});

/* ---------- the library ---------- */

const all = () => [...steam, ...db.games].map(g => ({ ...g, ...(db.meta[g.id] || {}) }));
const emuOf = g => db.emulators.find(e => e.id === g.emulatorId);
function sourceLabel(g) {
  const fixed = { steam: 'Steam', epic: 'Epic Games', app: 'Launcher', exe: PC }[g.type];
  if (fixed) return fixed;
  const emu = emuOf(g);
  if (!emu) return 'Emulator';
  // An emulator for several consoles (Dolphin) also says which one the game is for.
  return g.system && emuSystems(emu).length > 1 ? `${emu.name} · ${consoleName(g.system)}` : emu.name;
}

// Which games each sidebar tab shows.
const TABS = { mine: g => g.mine, fav: g => g.favorite, recent: g => g.lastPlayed, steam: g => g.type === 'steam',
               epic: g => g.type === 'epic', app: g => g.type === 'app', pc: g => g.type === 'exe' };
const inTab = (tab, g) => TABS[tab] ? !!TABS[tab](g) : tab.startsWith('emu:') ? g.emulatorId === tab.slice(4) : true;

function visible() {
  let l = all().filter(g => inTab(filter, g));
  if (q) l = l.filter(g => g.name.toLowerCase().includes(q));
  if (filter === 'recent') return l.sort((a, b) => b.lastPlayed - a.lastPlayed);
  l.sort(byName);
  // A tab you've arranged by dragging keeps your order; games added since go at the end.
  const order = db.order[filter];
  if (order) {
    const pos = new Map(order.map((id, i) => [id, i]));
    l.sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || byName(a, b));
  }
  return l;
}

function emptyText() {
  if (q) return `No games match “${esc(q)}”.`;
  if (filter.startsWith('emu:')) return 'No games for this emulator yet. Use Add ROMs at the top of the window.';
  return {
    mine: 'My Games is empty. Open All games and press + on a game to keep it here. Games you add yourself are added for you.',
    fav: 'No favorites yet. Press ☆ on any game to add it here.',
    recent: 'Games you start from Larp Launcher show up here.',
    steam: 'No installed Steam games found. Games show up here once Steam has finished installing them.',
    epic: 'No installed Epic games found. Games show up here once the Epic Games Launcher has installed them.',
    pc: `No ${PC} games yet. Use Add ${PC} game at the top of the window.`,
    app: 'No launchers yet. Use Add launcher at the top of the window.'
  }[filter] || 'No games yet. Steam and Epic games show up automatically once installed. Add others from the top of the window.';
}

/* ---------- drawing the shelf ---------- */

// Every image to try for a game's cover, best first.
function artSources(g) {
  if (g.cover) return [convertFileSrc(g.cover)];
  if (g.type !== 'steam') return [];
  const tall = [g.art && convertFileSrc(g.art), STEAM_CDN(g.appid, 'library_600x900.jpg')];
  const wide = [g.artWide && convertFileSrc(g.artWide), STEAM_CDN(g.appid, 'header.jpg')];
  return (shapeNow() === 'wide' ? [...wide, ...tall] : [...tall, ...wide]).filter(Boolean); // the Wide shape prefers Steam's banner
}

function card(g) {
  const [src, ...rest] = artSources(g);
  const h = hue(g.name), letter = esc([...g.name][0] || '?');
  const tint = g.cover && g.coverBg;
  const bg = tint ? g.coverBg : `linear-gradient(160deg,hsl(${h} 45% 32%),hsl(${(h + 50) % 360} 40% 18%))`;
  // A cover moved and resized by hand keeps that look in the Portrait shape; other shapes fit it automatically.
  const fit = g.cover && g.coverFit?.a && shapeNow() === 'portrait' ? ` data-css="${esc(fitStyle(g.coverFit))}"` : '';
  const pinLabel = g.mine ? 'Remove from My Games' : 'Add to My Games';
  return `<div class="card g" tabindex="0" role="button" data-id="${esc(g.id)}" aria-label="Play ${esc(g.name)}">
    <div class="cover">
      <div class="ph" data-letter="${letter}" data-css="background:${bg}">${tint ? '' : letter}</div>
      ${src ? `<img alt="" draggable="false" loading="lazy" src="${esc(src)}" data-alt="${esc(JSON.stringify(rest))}"${fit}>` : ''}
      <i class="hole" aria-hidden="true"></i><i class="sheen" aria-hidden="true"></i>
      <span class="play">Play</span>
      <button class="ico pin ${g.mine ? 'on' : ''}" data-act="mine" title="${pinLabel}" aria-label="${pinLabel}">${g.mine ? '✓' : '+'}</button>
      <button class="ico star ${g.favorite ? 'on' : ''}" data-act="fav" title="Favorite" aria-label="Toggle favorite">${g.favorite ? '★' : '☆'}</button>
      <button class="ico more" data-act="edit" title="Edit" aria-label="Edit ${esc(g.name)}">⋯</button>
    </div>
    <div class="t" title="${esc(g.name)}">${esc(g.name)}</div>
    <div class="s"><span>${esc(sourceLabel(g))}</span><span>${fmtTime(g.playtime)}</span></div>
  </div>`;
}

const navBtn = ([k, l, n]) => `<button data-f="${esc(k)}" class="${k === filter ? 'on' : ''}"${k === filter ? ' aria-current="page"' : ''}>`
  + `<span class="l">${esc(l)}</span>${n ? `<span class="n">${n}</span>` : ''}</button>`;

// One flat list with a count on each tab. Steam, Epic, PC games and Launchers only show once they have games;
// your emulators always show, so a new one can be found.
function renderNav() {
  const games = all(), hid = k => db.settings.hidden.includes(k);
  const withCount = ([k, l]) => [k, l, games.filter(g => inTab(k, g)).length];
  const top = TOP_NAV.filter(([k]) => !hid(k)).map(withCount);
  const src = [...SOURCE_NAV.filter(([k]) => !hid(k)).map(withCount).filter(([k, , n]) => n || k === filter),
               ...(hid('emus') ? [] : db.emulators.map(e => withCount(['emu:' + e.id, e.name])))];
  const keys = [...top, ...src].map(([k]) => k);
  if (keys.length && !keys.includes(filter)) filter = keys[0]; // the current tab was hidden or removed
  $('#nav').innerHTML = top.map(navBtn).join('') + (src.length ? `<div class="navhead">Sources</div>${src.map(navBtn).join('')}` : '');
}

function render() {
  if (!ready) return;
  if (drag?.started) { renderPending = true; return; } // redraw once the game is dropped
  renderNav();
  $('#sortAz').hidden = !db.order[filter];
  const focused = document.activeElement?.closest?.('.card')?.dataset.id;
  const list = visible(), grid = $('#grid');
  grid.innerHTML = list.length ? list.map(card).join('') : `<p class="empty">${emptyText()}</p>`;
  applyCss(grid);
  if (focused) grid.querySelector(`.card[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  updateArrows();
}

// A cover that fails to load falls back to the next image; wide banners are shown whole.
$('#grid').addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG') return;
  const [next, ...rest] = JSON.parse(img.dataset.alt || '[]');
  if (next) { img.dataset.alt = JSON.stringify(rest); img.src = next; return; }
  const ph = img.previousElementSibling, id = img.closest('.card')?.dataset.id;
  if (ph && !ph.textContent) ph.textContent = ph.dataset.letter;
  img.remove();
  // Steam's usual art addresses don't work for every game, so look the art up properly.
  if (id?.startsWith('steam:') && !steamArtMissing.has(id)) {
    steamArtMissing.add(id);
    clearTimeout(missingTimer); missingTimer = setTimeout(lookupCovers, 500);
  }
}, true);
// Art that is far from the cover's shape is shown whole instead of cropped. Discs are always filled.
$('#grid').addEventListener('load', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || img.dataset.css) return;
  const a = img.naturalWidth / img.naturalHeight, shape = shapeNow();
  img.classList.toggle('wide', shape === 'portrait' ? a > 1 : shape !== 'disc' && Math.abs(a / boxAspect() - 1) > 0.4);
}, true);

/* ---------- arranging games by dragging ---------- */

// Built from pointer events: the window's own drag-and-drop is reserved for dropping image files in.
let drag = null, renderPending = false, suppressClick = false;
const canArrange = () => filter !== 'recent' && !q;
const gridColumns = () => getComputedStyle($('#grid')).gridTemplateColumns.split(' ').length;

function saveOrder(ids) {
  db.order[filter] = ids;
  if (!db.settings.arrangeTip) { db.settings.arrangeTip = true; toast('Order saved for this tab. Use Sort A–Z at the top of the window to undo.'); }
  save();
}

function moveGame(id, step) {
  if (!canArrange()) return;
  const ids = visible().map(g => g.id), i = ids.indexOf(id);
  const j = Math.max(0, Math.min(ids.length - 1, i + step));
  if (i < 0 || i === j) return;
  ids.splice(j, 0, ids.splice(i, 1)[0]);
  saveOrder(ids); render();
}

$('#grid').addEventListener('dragstart', e => e.preventDefault());
$('#grid').addEventListener('pointerdown', e => {
  const card = e.target.closest('.card');
  if (!card || e.button !== 0 || e.target.closest('button') || !canArrange()) return;
  drag = { card, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false };
});

function startDrag() {
  const { card } = drag, r = card.getBoundingClientRect();
  const ghost = card.cloneNode(true);
  ghost.classList.add('ghost'); ghost.removeAttribute('tabindex');
  ghost.style.width = r.width + 'px'; ghost.style.left = r.left + 'px'; ghost.style.top = r.top + 'px';
  document.body.append(ghost);
  card.classList.add('placeholder');
  document.body.classList.add('dragging');
  Object.assign(drag, { started: true, ghost, dx: drag.x0 - r.left, dy: drag.y0 - r.top, left: r.left, top: r.top });
  requestAnimationFrame(autoScroll);
}

// Puts the dragged game before or after the game under the pointer.
function placeDragged() {
  const { card, ghost, x, y, dx, dy, left, top } = drag;
  ghost.style.transform = `translate(${x - dx - left}px, ${y - dy - top}px)`;
  const over = document.elementFromPoint(x, y)?.closest('#grid .card');
  if (!over || over === card) return;
  const r = over.getBoundingClientRect();
  over.parentNode.insertBefore(card, x < r.left + r.width / 2 ? over : over.nextSibling);
}

// Scrolls the shelf while a game is held near its top or bottom edge.
function autoScroll() {
  if (!drag?.started) return;
  const grid = $('#grid'), r = grid.getBoundingClientRect(), edge = 70, row = viewNow() === 'row';
  const [p, lo, hi] = row ? [drag.x, r.left, r.right] : [drag.y, r.top, r.bottom]; // the Row layout scrolls sideways
  const speed = p < lo + edge ? -(lo + edge - p) / 4 : p > hi - edge ? (p - (hi - edge)) / 4 : 0;
  if (speed) { if (row) grid.scrollLeft += speed; else grid.scrollTop += speed; placeDragged(); }
  requestAnimationFrame(autoScroll);
}

window.addEventListener('pointermove', e => {
  if (!drag) return;
  drag.x = e.clientX; drag.y = e.clientY;
  if (!drag.started) {
    if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) < 8) return; // a small wobble is still a click
    startDrag();
  }
  placeDragged();
});

function endDrag(drop) {
  const d = drag;
  drag = null;
  if (!d?.started) return;
  d.ghost.remove();
  d.card.classList.remove('placeholder');
  document.body.classList.remove('dragging');
  if (drop) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    const ids = [...$('#grid').querySelectorAll('.card')].map(c => c.dataset.id);
    if (ids.join() !== visible().map(g => g.id).join()) saveOrder(ids);
  }
  renderPending = false;
  render();
}
window.addEventListener('pointerup', () => endDrag(true));
window.addEventListener('pointercancel', () => endDrag(false));
window.addEventListener('blur', () => endDrag(false));

/* ---------- playing ---------- */

async function play(g) {
  let r;
  try { r = await api.launch(g, emuOf(g) || null); } catch (e) { r = { ok: false, error: String(e) }; }
  if (!r.ok) return toast(r.error);
  metaOf(g.id).lastPlayed = Date.now();
  save(); render(); toast('Launching ' + g.name);
}

/* ---------- dialogs ---------- */

let activeBox = null; // the cover box in the open dialog, for drag and drop

function closeModal() {
  activeBox = null;
  const m = $('#modal');
  m.hidden = true; m.innerHTML = '';
}

function modal(title, body, onOk, opts = {}) {
  const m = $('#modal');
  m.innerHTML = `<div class="box" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${body}
    <div class="actions foot"><button data-x>${onOk ? 'Cancel' : 'Close'}</button>${onOk ? `<button class="primary" data-ok>${opts.ok || 'Save'}</button>` : ''}</div></div>`;
  m.hidden = false;
  applyCss(m);
  m.querySelector('[data-x]').onclick = closeModal;
  const ok = m.querySelector('[data-ok]');
  if (ok) ok.onclick = async () => { if (await onOk(m) !== false) closeModal(); };
  const rm = m.querySelector('[data-remove]');
  if (rm && opts.remove) rm.onclick = () => { opts.remove(); closeModal(); };
  m.querySelectorAll('[data-browse]').forEach(b => b.onclick = async () => {
    const p = await api.pick({ filters: FILTERS[b.dataset.kind], multi: false });
    if (!p.length) return;
    m.querySelector(`[name=${b.dataset.browse}]`).value = p[0];
    const name = m.querySelector('[name=name]');
    if (b.dataset.browse === 'path' && name && !name.value) name.value = noExt(base(p[0]));
  });
  // Enter in a text box saves.
  m.onkeydown = e => {
    if (e.key === 'Enter' && ok && e.target.matches('input:not([type]), input[type=text], input[type=password], input[type=search]')) { e.preventDefault(); ok.click(); }
  };
  m.querySelector('input:not([type=hidden]), select')?.focus();
}

const val = (m, n) => m.querySelector(`[name=${n}]`)?.value.trim() || '';
const fileRow = (label, name, value, kind) =>
  `<label>${label}<div class="row"><input name="${name}" value="${esc(value)}"><button data-browse="${name}" data-kind="${kind}">Browse</button></div></label>`;

/* ---------- cover images ---------- */

const BOX = 2 / 3; // every cover is 2:3, so positions stored as percentages look the same at any size

async function imageInfo(path) {
  const bmp = await createImageBitmap(new Blob([await api.readImage(path)]));
  try { return { a: bmp.width / bmp.height, color: mainColor(bmp) }; } finally { bmp.close(); }
}

// The color that covers the most of an image, used to fill space the cover art leaves empty.
function mainColor(bmp) {
  const w = 64, h = Math.max(1, Math.round(64 * bmp.height / bmp.width));
  const cx = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data, bins = new Map();
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    const b = bins.get(k) || [0, 0, 0, 0];
    b[0]++; b[1] += d[i]; b[2] += d[i + 1]; b[3] += d[i + 2];
    bins.set(k, b);
  }
  let best = null;
  for (const b of bins.values()) if (!best || b[0] > best[0]) best = b;
  return best ? `rgb(${Math.round(best[1] / best[0])},${Math.round(best[2] / best[0])},${Math.round(best[3] / best[0])})` : null;
}

// Art that isn't cover-shaped (a wide SNES box, say) is shown whole rather than cropped.
function fitFor(a) {
  if (Math.abs(a / BOX - 1) < 0.08) return null;
  return { z: r3(a > BOX ? BOX / a : a / BOX), x: 0, y: 0, a: r3(a) };
}

const fitDims = f => {
  const b = f.a > BOX ? { w: f.a / BOX * 100, h: 100 } : { w: 100, h: BOX / f.a * 100 };
  return { w: b.w * f.z, h: b.h * f.z };
};
function clampFit(f) {
  const d = fitDims(f), lx = Math.abs(d.w - 100) / 2, ly = Math.abs(d.h - 100) / 2;
  f.x = Math.max(-lx, Math.min(lx, f.x));
  f.y = Math.max(-ly, Math.min(ly, f.y));
}
const fitStyle = f => {
  const d = fitDims(f);
  return `position:absolute;right:auto;bottom:auto;max-width:none;object-fit:fill;width:${d.w}%;height:${d.h}%;left:${50 - d.w / 2 + f.x}%;top:${50 - d.h / 2 + f.y}%`;
};

/* ---------- the cover box: drop or choose an image, then move and resize it ---------- */

const coverField = (path, from) => `<div class="fld"><span>Cover art</span>
  <div class="covbox ${path ? 'has' : ''}" tabindex="0" role="button" aria-label="Cover preview. Click to choose an image."><img alt=""><i class="gv"></i><i class="gh"></i><span>Drop an image here<br>or click to browse</span></div>
  <input type="hidden" name="cover" value="${esc(path)}">
  <div class="fitrow"><span>Image size: <b data-zv>100%</b></span>
    <input type="range" data-zoom min="20" max="400" step="5" value="100" aria-label="Image size">
    <div class="row"><button data-reset-fit>Reset view</button><button data-clear>Clear image</button></div></div>
  ${from ? `<p class="from">Found automatically: “${esc(from.title)}” from ${esc(from.source)}. Wrong game? Use Find art online to pick another.</p>` : ''}
  <div class="row"><button data-choose>Choose image</button><button data-find>Find art online</button></div>
  <div class="picker" hidden>
    <div class="row"><input name="artq" type="search" aria-label="Search for cover art"><button data-artsearch>Search</button></div>
    <p class="hint" data-artstatus aria-live="polite"></p>
    <div class="opts"></div>
  </div>
  <span class="hint">Drag the image to move it and use the slider to resize it. The box shows what the cover will look like.${shapeNow() === 'portrait' ? '' : ' Moving and resizing shows on the Portrait shape. Your current layout fits the image automatically.'}</span></div>`;

const boxPath = box => box.parentElement.querySelector('[name=cover]');

function paintBox(box) {
  box.style.background = box._bg || '';
  if (!box._fit) return;
  box.querySelector('img').style.cssText = fitStyle(box._fit);
  const p = box.parentElement, z = p.querySelector('[data-zoom]');
  z.value = Math.round(box._fit.z * 100);
  p.querySelector('[data-zv]').textContent = Math.round(box._fit.z * 100) + '%';
}

function setBox(box, path, fit, bg) {
  const img = box.querySelector('img');
  box._fit = fit?.a ? { ...fit } : { z: 1, x: 0, y: 0, a: BOX };
  box._bg = bg || null;
  if (!bg) imageInfo(path).then(i => { if (boxPath(box).value === path) { box._bg = i.color; paintBox(box); } }).catch(() => {});
  box.classList.add('has');
  boxPath(box).value = path;
  img.onload = () => { box._fit.a = img.naturalWidth / img.naturalHeight; clampFit(box._fit); paintBox(box); };
  img.onerror = () => { toast('Could not load that image'); clearBox(box); };
  img.src = convertFileSrc(path);
  paintBox(box);
}

function clearBox(box) {
  box.querySelector('img').removeAttribute('src');
  box.classList.remove('has');
  box._fit = null; box._bg = null; box.style.background = '';
  boxPath(box).value = '';
}

const readFit = m => {
  const b = m.querySelector('.covbox');
  return b.classList.contains('has') && b._fit ? { z: r3(b._fit.z), x: r3(b._fit.x), y: r3(b._fit.y), a: r3(b._fit.a) } : undefined;
};
const readBg = m => {
  const b = m.querySelector('.covbox');
  return b.classList.contains('has') ? b._bg || undefined : undefined;
};

function wireCoverBox(m, { fit, bg, req }) {
  const box = activeBox = m.querySelector('.covbox'), zoom = m.querySelector('[data-zoom]');
  const pick = async () => { const p = await api.pick({ filters: FILTERS.img, multi: false }); if (p.length) setBox(box, p[0]); };
  const start = boxPath(box).value;
  if (start) setBox(box, start, fit, bg);

  box.onclick = () => { if (!box.classList.contains('has')) pick(); };
  box.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && !box.classList.contains('has')) { e.preventDefault(); pick(); } };
  m.querySelector('[data-choose]').onclick = pick;
  m.querySelector('[data-clear]').onclick = () => clearBox(box);
  m.querySelector('[data-reset-fit]').onclick = () => { if (box._fit) { Object.assign(box._fit, { z: 1, x: 0, y: 0 }); paintBox(box); } };
  zoom.oninput = () => { if (!box._fit) return; box._fit.z = +zoom.value / 100; clampFit(box._fit); paintBox(box); };

  // The cover picker: choices from every source, with their titles, and a search box for a better title.
  const picker = m.querySelector('.picker'), artq = m.querySelector('[name=artq]');
  const opts = m.querySelector('.opts'), status = m.querySelector('[data-artstatus]');
  let searchNo = 0;
  const noneLeft = () => { if (!opts.children.length) status.textContent = 'No cover art found. Try a different search, such as the full title.'; };
  const search = async query => {
    const r = req();
    if (!r.name && !query) return toast('Add a name first, so there is something to search for');
    const mine = ++searchNo;
    picker.hidden = false; opts.innerHTML = ''; status.textContent = 'Searching…';
    if (!query) artq.value = r.name;
    let list;
    try {
      list = await api.artOptions({ ...r, key: db.settings.sgdbKey || null, query: query || null });
    } catch (e) {
      if (mine === searchNo) status.textContent = String(e);
      return;
    }
    if (mine !== searchNo || !box.isConnected) return;
    if (!list.length) return noneLeft();
    status.textContent = 'Pick a cover. Wrong game? Search for its full title.';
    opts.innerHTML = list.map((o, i) =>
      `<button class="opt" data-i="${i}" title="${esc(o.title)} (${esc(o.source)})"><img alt="" src="${esc(o.thumb)}"><span>${esc(o.title)}</span><small>${esc(o.source)}</small></button>`).join('');
    opts.querySelectorAll('img').forEach(img => {
      img.onerror = () => { img.closest('.opt').remove(); noneLeft(); }; // a choice whose image doesn't exist
      img.onload = () => img.classList.toggle('wide', img.naturalWidth > img.naturalHeight);
    });
    opts.querySelectorAll('.opt').forEach(b => b.onclick = async () => {
      const o = list[+b.dataset.i], all = opts.querySelectorAll('.opt');
      status.textContent = 'Downloading…';
      all.forEach(x => { x.disabled = true; });
      try {
        const p = await api.saveArt(r.id, o.urls);
        if (!box.isConnected) return;
        const info = await imageInfo(p).catch(() => null);
        setBox(box, p, info && fitFor(info.a), info?.color);
        status.textContent = `Using “${o.title}” from ${o.source}. Save to keep it.`;
      } catch (e) { status.textContent = String(e); }
      all.forEach(x => { x.disabled = false; });
    });
  };
  m.querySelector('[data-find]').onclick = () => search(null);
  const searchTyped = () => { const t = artq.value.trim(); search(t && t !== req().name ? t : null); };
  m.querySelector('[data-artsearch]').onclick = searchTyped;
  artq.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); searchTyped(); } };

  box.onpointerdown = e => {
    if (!box._fit) return;
    box.setPointerCapture(e.pointerId);
    const r = box.getBoundingClientRect(), s = { cx: e.clientX, cy: e.clientY, x: box._fit.x, y: box._fit.y };
    box.onpointermove = ev => {
      const f = box._fit;
      f.x = s.x + (ev.clientX - s.cx) / r.width * 100;
      f.y = s.y + (ev.clientY - s.cy) / r.height * 100;
      clampFit(f);
      // Pull the image onto the center lines, or flush with an edge, when it gets close. Alt places it freely.
      let cx = false, cy = false;
      if (db.settings.snap && !ev.altKey) {
        const d = fitDims(f), lx = Math.abs(d.w - 100) / 2, ly = Math.abs(d.h - 100) / 2, T = 4;
        for (const p of [0, -lx, lx]) if (Math.abs(f.x - p) < T) { f.x = p; cx = p === 0; break; }
        for (const p of [0, -ly, ly]) if (Math.abs(f.y - p) < T) { f.y = p; cy = p === 0; break; }
      }
      box.classList.toggle('snap-x', cx); box.classList.toggle('snap-y', cy);
      paintBox(box);
    };
    box.onpointerup = box.onpointercancel = () => { box.onpointermove = null; box.classList.remove('snap-x', 'snap-y'); };
  };
}

// Files dragged in from File Explorer arrive as window events with a position in physical pixels.
const overBox = pos => {
  if (!activeBox?.isConnected || !pos) return false;
  const r = activeBox.getBoundingClientRect(), k = window.devicePixelRatio || 1, x = pos.x / k, y = pos.y / k;
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};
api.onDragOver(p => activeBox?.classList.toggle('over', overBox(p.position)));
api.onDragLeave(() => activeBox?.classList.remove('over'));
api.onDrop(p => {
  if (!activeBox?.isConnected) return;
  activeBox.classList.remove('over');
  if (!overBox(p.position)) return;
  const f = (p.paths || []).find(x => IMG.test(x));
  if (!f) return toast('That file is not an image. Use PNG, JPG, WebP, GIF or BMP.');
  setBox(activeBox, f);
});

/* ---------- cover art from the web ---------- */

let keyBad = false; // the SteamGridDB key was rejected this session, so later searches skip it
const steamArtMissing = new Set(); // Steam games whose art failed to load this session
let missingTimer = 0;

const scrapeReq = (g, name) => ({
  id: g.id, name: (name ?? g.name ?? '').trim(),
  rom: g.type === 'rom' ? g.path || null : null,
  systems: g.type === 'rom' ? (g.system ? [g.system] : emuSystems(emuOf(g))) : null,
  appid: g.type === 'steam' ? g.appid : null,
  key: keyBad ? null : db.settings.sgdbKey || null
});

// Looks once for art for each Epic, PC and emulator game that has none, and Steam games whose art didn't load.
let lookup = null, lookupAgain = false, lookupProblem = ''; // lookupProblem: why the last search stopped early
function lookupCovers() {
  if (!ready || !db.settings.autoArt) return Promise.resolve(0);
  if (lookup) { lookupAgain = true; return lookup; } // more games may need art: search again when this one ends
  lookup = runLookup().finally(() => {
    lookup = null;
    if (lookupAgain) { lookupAgain = false; lookupCovers(); }
  });
  return lookup;
}
async function runLookup() {
  let found = 0;
  lookupProblem = '';
  const needsArt = g => ['epic', 'exe', 'rom'].includes(g.type) || (g.type === 'steam' && steamArtMissing.has(g.id));
  const todo = all().filter(g => needsArt(g) && !g.cover && !g.scrapeTried);
  for (const g of todo) {
    if (!db.settings.autoArt) break;
    if (!gameExists(g.id)) continue;
    let art;
    try {
      art = await api.scrapeCover(scrapeReq(g));
    } catch (e) {
      const msg = String(e);
      if (!msg.includes('API key')) { lookupProblem = msg; break; } // offline or the sites are down: try again next time
      if (!keyBad) toast(msg);
      keyBad = true;
      art = null;
    }
    if (!gameExists(g.id) || db.meta[g.id]?.cover) continue; // removed, or given art while we searched
    const m = metaOf(g.id);
    if (!art) { m.scrapeTried = true; save(); continue; }
    const info = await imageInfo(art.path).catch(() => null);
    Object.assign(m, { cover: art.path, coverAuto: true, coverFrom: { title: art.title, source: art.source } });
    const fit = info && fitFor(info.a);
    if (fit) m.coverFit = fit; else delete m.coverFit;
    if (info?.color) m.coverBg = info.color; else delete m.coverBg;
    found++;
    save(); render();
  }
  return found;
}

// Works out the fill color for adjusted covers that don't have one yet.
let tinting = null;
function tintCovers() { return (tinting ||= runTint().finally(() => { tinting = null; })); }
async function runTint() {
  for (const g of all().filter(g => g.cover && g.coverFit && !g.coverBg && !g.tintTried)) {
    const info = await imageInfo(g.cover).catch(() => null);
    if (all().find(x => x.id === g.id)?.cover !== g.cover) continue; // removed, or the cover changed while we worked
    if (info?.color) metaOf(g.id).coverBg = info.color; else metaOf(g.id).tintTried = true;
    save(); render();
  }
}

/* ---------- settings ---------- */

function openSettings() {
  const s = db.settings;
  const sect = (id, title, body) =>
    `<details class="sect" data-sect="${id}" ${s.openSections.includes(id) ? 'open' : ''}><summary><span class="chev" aria-hidden="true">›</span>${title}</summary><div class="sect-body">${body}</div></details>`;
  const seg = (key, list) => `<div class="seg">${list.map(([k, l]) => `<button data-set="${key}" data-v="${k}">${esc(l)}</button>`).join('')}</div>`;
  const themeBtns = dark => Object.entries(THEMES).filter(([, t]) => !!t.dark === !!dark).map(([id, t]) =>
    `<button class="theme" data-t="${id}" aria-pressed="${id === s.theme}"><span class="sw">${[t.v.bg, t.v.panel, t.v.text, t.v.accent].map(c => `<i data-css="background:${c}"></i>`).join('')}</span>${esc(t.name)}</button>`).join('');
  modal('Settings',
    `${sect('covers', 'Covers', `<div class="fld"><span>Layout</span>${seg('view', VIEWS)}
       <span class="hint">Row shows one line of covers that you scroll left and right. Discs shows each game as a disc.</span></div>
     <div class="fld"><span>Shape</span>${seg('shape', SHAPES)}<span class="hint">Discs are always round.</span></div>
     <div class="fld"><span>Corners</span>${seg('corners', CORNERS)}</div>
     <div class="fld"><span>Cover size: <b id="szv">${s.coverSize} px</b></span>
       <input type="range" name="size" min="110" max="320" step="10" value="${s.coverSize}" aria-label="Cover size"></div>
     <label class="chk"><input type="checkbox" data-opt="showNames" ${s.showNames !== false ? 'checked' : ''}>Show names under covers</label>
     <button data-reset>Reset cover size</button>`)}
     ${sect('hover', 'Hover animation', `<p class="hint">Point at a preview to try it.</p>
     <div class="fxs">${HOVER_FX.map(([k, l]) => `<button class="fx" data-fx="${k}" aria-pressed="${k === s.hoverFx}"><div class="demo-wrap" data-hover="${k}"><div class="card demo"><div class="cover"><div class="ph" data-css="background:linear-gradient(160deg,var(--accent),var(--raise))">${esc(l[0])}</div></div></div></div>${esc(l)}</button>`).join('')}</div>
     <div class="fld"><span>Speed</span><div class="speeds">${FX_SPEEDS.map(([k, l]) => `<button data-speed="${k}" aria-pressed="${k === s.fxSpeed}">${l}</button>`).join('')}</div></div>`)}
     ${sect('theme', 'Theme', `<div class="fld"><span>Your color</span>
       <div class="custom"><button class="theme" data-t="custom"><span class="sw"><i></i><i></i><i></i><i></i></span>Your color</button>
         <div class="custom-ctl"><input type="color" data-custom value="${validColor(s.customColor)}" aria-label="Main color">${seg('customMode', [['dark', 'Dark'], ['light', 'Light']])}</div></div>
       <span class="hint">Pick any color. The rest of the theme, including the accent color, is made to match it.</span></div>
     <div class="fld"><span>Dark</span><div class="themes">${themeBtns(1)}</div></div>
     <div class="fld"><span>Light</span><div class="themes">${themeBtns(0)}</div></div>`)}
     ${sect('sidebar', 'Sidebar', `<p class="hint">Choose what shows in the sidebar. Steam, Epic Games, ${PC} games and Launchers only show once they have games.</p>
     <div class="cols">${SIDEBAR_OPTS.map(([k, l]) => `<label class="chk"><input type="checkbox" data-show="${k}" ${s.hidden.includes(k) ? '' : 'checked'}>${esc(l)}</label>`).join('')}</div>`)}
     ${sect('startup', 'Startup', `<label class="chk"><input type="checkbox" data-autostart disabled>Start Larp Launcher when you sign in to ${OS_NAME}</label>`)}
     ${sect('topbar', 'Top bar', `<label class="chk"><input type="checkbox" data-opt="autoHideBar" ${s.autoHideBar ? 'checked' : ''}>Hide the top bar until you point at the top of the window</label>`)}
     ${sect('art', 'Cover art', `<label class="chk"><input type="checkbox" data-opt="snap" ${s.snap ? 'checked' : ''}>Snap images to the center and edges while moving them</label>
     <p class="hint">Hold ${ALT} while dragging to place an image freely.</p>
     <label class="chk"><input type="checkbox" data-opt="autoArt" ${s.autoArt ? 'checked' : ''}>Find cover art online for games that don't have any</label>
     <label>SteamGridDB API key (optional)<input name="sgdb" type="password" autocomplete="off" value="${esc(s.sgdbKey)}" placeholder="Paste your key"></label>
     <p class="hint">Adds covers for many more games, including console games. Get a free key at steamgriddb.com: sign in, then open Preferences and API.</p>
     <button data-rescan>Look for missing art now</button>`)}`, null);
  const m = $('#modal');
  syncSettingsUi();
  const color = m.querySelector('[data-custom]');
  color.oninput = () => {
    s.customColor = color.value; s.customMode = isDarkColor(color.value) ? 'dark' : 'light'; s.theme = 'custom';
    applySettings(); save();
  };
  const auto = m.querySelector('[data-autostart]');
  api.autostartGet().then(on => { auto.checked = on; auto.disabled = false; }).catch(() => {});
  auto.onchange = async () => {
    try { await api.autostartSet(auto.checked); toast(auto.checked ? `Larp Launcher will start when you sign in to ${OS_NAME}` : `Larp Launcher will no longer start when you sign in to ${OS_NAME}`); }
    catch (e) { auto.checked = !auto.checked; toast('Could not change this: ' + e); }
  };
  // Each category is a folder; the ones left open stay open next time.
  m.querySelectorAll('details.sect').forEach(d => d.ontoggle = () => {
    s.openSections = [...m.querySelectorAll('details.sect[open]')].map(x => x.dataset.sect);
    save();
  });

  const size = m.querySelector('[name=size]');
  size.oninput = () => { s.coverSize = +size.value; m.querySelector('#szv').textContent = size.value + ' px'; applySettings(); };
  size.onchange = save;
  m.querySelector('[data-reset]').onclick = () => { size.value = DEFAULTS.coverSize; size.oninput(); save(); };

  m.querySelectorAll('[data-fx]').forEach(b => b.onclick = () => {
    s.hoverFx = b.dataset.fx; applySettings(); save();
    m.querySelectorAll('[data-fx]').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  m.querySelectorAll('[data-speed]').forEach(b => b.onclick = () => {
    s.fxSpeed = b.dataset.speed; applySettings(); save();
    m.querySelectorAll('[data-speed]').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  m.querySelectorAll('[data-t]').forEach(b => b.onclick = () => {
    s.theme = b.dataset.t; applyTheme(s.theme); syncSettingsUi(); save();
  });
  m.querySelectorAll('[data-show]').forEach(c => c.onchange = () => {
    const k = c.dataset.show;
    s.hidden = c.checked ? s.hidden.filter(x => x !== k) : [...new Set([...s.hidden, k])];
    save(); render();
  });
  m.querySelectorAll('[data-opt]').forEach(c => c.onchange = () => {
    s[c.dataset.opt] = c.checked; applySettings(); save();
    if (c.dataset.opt === 'autoArt' && c.checked) lookupCovers();
  });

  const retryAll = () => { Object.values(db.meta).forEach(x => delete x.scrapeTried); keyBad = false; save(); };
  m.querySelector('[name=sgdb]').onchange = e => {
    s.sgdbKey = e.target.value.trim();
    retryAll(); lookupCovers(); // a new source may find art that was missing
  };
  m.querySelector('[data-rescan]').onclick = async e => {
    const b = e.target;
    if (!s.autoArt) return toast('Turn on finding cover art online first');
    b.disabled = true; b.textContent = 'Looking for art';
    while (lookup) await lookup;
    retryAll();
    const n = await lookupCovers();
    b.disabled = false; b.textContent = 'Look for missing art now';
    toast(lookupProblem || (n ? `Found art for ${plural(n, 'game')}` : 'No new art found'));
  };
}

/* ---------- adding and editing games ---------- */

// PC games, launchers and ROMs: everything stored in db.games.
function editGame(g) {
  const isNew = !g.id, rom = g.type === 'rom';
  const target = isNew ? { type: 'exe' } : db.games.find(x => x.id === g.id);
  if (!target) return;
  modal(isNew ? `Add ${PC} game` : 'Edit game',
    `<label>Name<input name="name" value="${esc(g.name)}"></label>
     ${fileRow(rom ? 'Game file' : MAC ? 'App or program' : 'Program or link', 'path', g.path, rom ? 'any' : 'exe')}
     ${rom ? `<label>Emulator<select name="emulatorId">${db.emulators.map(e => `<option value="${esc(e.id)}" ${e.id === g.emulatorId ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>`
           : `<label>Launch options (optional)<input name="args" value="${esc(g.args)}"></label>`}
     ${rom ? `<label>Console<select name="system"><option value="">Automatic</option>${SYSTEMS.map(([v, l]) => `<option value="${esc(v)}" ${v === g.system ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>` : ''}
     ${coverField(g.cover, g.coverAuto && g.coverFrom)}
     ${isNew ? '' : '<button class="danger" data-remove>Remove from Larp Launcher</button>'}`,
    m => {
      if (!val(m, 'name') || !val(m, 'path')) { toast('Add a name and choose a file'); return false; }
      if (rom && !val(m, 'emulatorId')) { toast('Add an emulator first'); return false; }
      const cover = val(m, 'cover'), fit = readFit(m), bg = readBg(m);
      const keptAuto = g.coverAuto && cover === g.cover; // an automatic cover stays automatic unless changed
      Object.assign(target, { name: val(m, 'name'), path: val(m, 'path'), cover: keptAuto ? '' : cover, coverFit: keptAuto ? undefined : fit });
      if (rom) target.emulatorId = val(m, 'emulatorId'); else target.args = val(m, 'args');
      if (isNew) { target.id = uid(); db.games.push(target); metaOf(target.id).mine = true; }
      const mt = metaOf(target.id);
      delete mt.tintTried;
      const sys = rom ? val(m, 'system') : '';
      if (rom && sys !== (g.system || '')) {
        if (sys) target.system = sys; else delete target.system;
        delete mt.scrapeTried; // look for art again in the right console
      }
      if (keptAuto) {
        mt.coverFit = fit;
        if (bg) mt.coverBg = bg;
      } else {
        // The cover now lives on the game itself, so clear any found earlier.
        ['cover', 'coverAuto', 'coverFit', 'coverFrom'].forEach(k => delete mt[k]);
        if (!cover && g.cover) mt.scrapeTried = true; // cleared on purpose: don't fetch it again
        if (bg && cover) mt.coverBg = bg; else delete mt.coverBg;
      }
      save(); render(); lookupCovers(); tintCovers();
    },
    { remove: () => {
      // A game found in an emulator's folder stays off the shelf when the folder is looked through again.
      const emu = g.fromFolder && emuOf(g);
      if (emu) emu.ignored = [...new Set([...(emu.ignored || []), (g.path || '').toLowerCase()])];
      db.games = db.games.filter(x => x.id !== g.id); delete db.meta[g.id]; save(); render();
    } });
  const tempId = g.id || uid();
  wireCoverBox($('#modal'), {
    fit: g.coverFit, bg: g.coverBg,
    req: () => {
      const m = $('#modal');
      return scrapeReq({ id: tempId, type: rom ? 'rom' : 'exe', path: val(m, 'path'), emulatorId: rom ? val(m, 'emulatorId') : undefined, system: rom ? val(m, 'system') : undefined }, val(m, 'name'));
    }
  });
}

// Steam and Epic games: only the cover can be changed, and it's kept in db.meta.
function editCover(g) {
  const mm0 = db.meta[g.id] || {}, cur = mm0.cover || '';
  modal('Cover art',
    `<p class="hint">${esc(g.name)}: choose your own image, or leave it empty to use automatic art.</p>${coverField(cur, mm0.coverAuto && mm0.coverFrom)}
     ${cur ? '<button class="danger" data-remove>Use automatic art</button>' : ''}`,
    m => {
      const c = val(m, 'cover'), mm = metaOf(g.id);
      const keptAuto = mm.coverAuto && c === mm.cover;
      if (!c && mm.cover) mm.scrapeTried = true;
      ['cover', 'coverFit', 'coverBg', 'tintTried', ...(keptAuto ? [] : ['coverAuto', 'coverFrom'])].forEach(k => delete mm[k]);
      if (c) {
        Object.assign(mm, { cover: c, coverFit: readFit(m) });
        const bg = readBg(m); if (bg) mm.coverBg = bg;
      }
      save(); render(); tintCovers();
    },
    { remove: () => {
      const mm = db.meta[g.id];
      if (mm) ['cover', 'coverFit', 'coverBg', 'coverAuto', 'coverFrom', 'tintTried', 'scrapeTried'].forEach(k => delete mm[k]);
      save(); render(); lookupCovers();
    } });
  wireCoverBox($('#modal'), { fit: db.meta[g.id]?.coverFit, bg: db.meta[g.id]?.coverBg, req: () => scrapeReq(g) });
}

function addRoms() {
  if (!db.emulators.length) { toast('Add an emulator first'); return emulators(); }
  let files = [];
  modal('Add ROMs',
    `<label>Emulator<select name="emu">${db.emulators.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}</select></label>
     <button data-pick>Choose game files</button><p class="hint" id="cnt">No files chosen. Game names come from the file names.</p>`,
    async m => {
      if (!files.length) { toast('Choose at least one game file'); return false; }
      const emulatorId = val(m, 'emu');
      const have = new Set(db.games.map(g => (g.path || '').toLowerCase()));
      const fresh = files.filter(p => !have.has(p.toLowerCase()));
      const consoles = await api.detectConsoles(fresh).catch(() => []);
      fresh.forEach((p, i) => {
        const id = uid();
        db.games.push({ id, type: 'rom', name: cleanRomName(p), path: p, emulatorId, ...(consoles[i] ? { system: consoles[i] } : {}) });
        metaOf(id).mine = true; // games you add yourself go in My Games
      });
      save(); render(); lookupCovers();
      const skipped = files.length - fresh.length;
      toast(`Added ${plural(fresh.length, 'game')}` + (skipped ? `. ${plural(skipped, 'file')} already on your shelf.` : ''));
    }, { ok: 'Add' });
  $('#modal [data-pick]').onclick = async () => {
    files = await api.pick({ filters: FILTERS.any, multi: true });
    $('#cnt').textContent = files.length ? `${plural(files.length, 'file')} chosen.` : 'No files chosen.';
  };
}

async function addLauncher() {
  let found = [];
  try { found = await api.detectLaunchers(); } catch {}
  const STORE_MC = 'Minecraft Launcher (Microsoft Store version)';
  // Windows can't list Microsoft Store apps, so the Store version of the Minecraft Launcher is always offered there.
  const opts = MAC ? found : [...found, { name: STORE_MC, target: 'shell:AppsFolder\\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft' }];
  modal('Add launcher',
    `<p class="hint">${opts.length ? `Launchers found on this ${PC}. Pick the ones you want on your shelf.` : `No launchers found on this ${PC}.`}</p>`
    + opts.map((o, i) => `<label class="chk"><input type="checkbox" data-i="${i}">${esc(o.name)}</label>`).join('')
    + `<p class="hint">Not listed? Use Add ${PC} game and choose the launcher ${MAC ? 'app' : 'program'}.</p>`,
    m => {
      const chosen = [...m.querySelectorAll('[data-i]:checked')].map(c => opts[+c.dataset.i]);
      if (!chosen.length) { toast('Pick at least one launcher'); return false; }
      chosen.filter(o => !db.games.some(g => g.path === o.target)).forEach(o => {
        const id = uid();
        db.games.push({ id, type: 'app', name: o.name === STORE_MC ? 'Minecraft Launcher' : o.name, path: o.target });
        metaOf(id).mine = true;
      });
      save(); render();
    }, { ok: 'Add' });
}

/* ---------- emulators ---------- */

function emulators() {
  modal('Emulators',
    (db.emulators.map(e => `<div class="erow"><span>${esc(e.name)}</span><button data-e="${esc(e.id)}">Edit</button></div>`).join('') || '<p class="hint">No emulators yet.</p>')
    + '<div class="actions start"><button class="primary" data-new>Add emulator</button></div>', null);
  $('#modal [data-new]').onclick = () => emuForm({});
  $('#modal').querySelectorAll('[data-e]').forEach(b => b.onclick = () => emuForm(db.emulators.find(e => e.id === b.dataset.e)));
}

function emuForm(e) {
  const isNew = !e.id;
  const target = isNew ? {} : db.emulators.find(x => x.id === e.id);
  const count = isNew ? 0 : db.games.filter(g => g.emulatorId === e.id).length;
  modal(isNew ? 'Add emulator' : 'Edit emulator',
    `<label>Preset<select name="preset"><option value="">Choose a preset</option>${Object.keys(PRESETS).map(k => `<option>${k}</option>`).join('')}</select></label>
     <label>Name<input name="name" value="${esc(e.name)}"></label>
     ${fileRow('Emulator program', 'path', e.path, 'exe')}
     <label>Arguments<input name="args" value="${esc(e.args || '"{rom}"')}"></label>
     <p class="hint">{rom} is replaced with the game file when you press Play.</p>
     <div class="fld"><span>Consoles</span><div class="consoles cols">${SYSTEMS.map(([v, l]) => `<label class="chk"><input type="checkbox" data-sys="${esc(v)}" ${emuSystems(e).includes(v) ? 'checked' : ''}>${esc(l)}</label>`).join('')}</div>
       <span class="hint">Tick every console it plays, such as both GameCube and Wii for Dolphin. Used to find box art and game files.</span></div>
     <label>Games folder (optional)<div class="row"><input name="folder" value="${esc(e.folder)}" placeholder="Choose the folder with your game files"><button data-pickfolder>Browse</button></div></label>
     <label class="chk"><input type="checkbox" name="deep" ${e.deep === false ? '' : 'checked'}>Also look in folders inside it</label>
     <label>File types<input name="exts" value="${esc((e.exts || []).join(', '))}"></label>
     <p class="hint">Games in the folder are added automatically, including ones you copy in later. Leave file types empty to use the usual ones for the consoles ticked above.</p>
     ${isNew ? '' : `<button class="danger" data-remove>Remove emulator${count ? ` and its ${plural(count, 'game')}` : ''}</button>`}`,
    m => {
      if (!val(m, 'name') || !val(m, 'path')) { toast('Add a name and choose the emulator program'); return false; }
      const systems = [...m.querySelectorAll('[data-sys]:checked')].map(c => c.dataset.sys);
      if (!isNew && systems.join() !== emuSystems(target).join()) {
        db.games.filter(x => x.emulatorId === target.id).forEach(x => { if (db.meta[x.id]) delete db.meta[x.id].scrapeTried; });
      }
      Object.assign(target, {
        name: val(m, 'name'), path: val(m, 'path'), args: val(m, 'args') || '"{rom}"', systems,
        folder: val(m, 'folder'), deep: m.querySelector('[name=deep]').checked, exts: parseExts(val(m, 'exts'))
      });
      delete target.system;
      if (isNew) { target.id = uid(); db.emulators.push(target); }
      save(); render(); lookupCovers();
      if (target.folder) scanFolders([target], true);
    },
    { remove: () => {
      const gone = new Set(db.games.filter(g => g.emulatorId === e.id).map(g => g.id));
      db.games = db.games.filter(g => !gone.has(g.id));
      gone.forEach(id => delete db.meta[id]);
      db.emulators = db.emulators.filter(x => x.id !== e.id);
      save(); render();
    } });
  const m = $('#modal');
  m.querySelector('[name=preset]').onchange = ev => {
    const p = ev.target.value;
    if (!p) return;
    m.querySelector('[name=args]').value = PRESETS[p];
    const n = m.querySelector('[name=name]');
    if (!n.value && p !== 'Other') n.value = p;
    if (PRESET_SYSTEMS[p]) m.querySelectorAll('[data-sys]').forEach(c => { c.checked = PRESET_SYSTEMS[p].includes(c.dataset.sys); });
    if (PRESET_EXTS[p]) m.querySelector('[name=exts]').value = PRESET_EXTS[p].join(', ');
    showExts();
  };
  // The file types box shows the usual types for the ticked consoles until you type your own.
  const showExts = () => { m.querySelector('[name=exts]').placeholder = defaultExts([...m.querySelectorAll('[data-sys]:checked')].map(c => c.dataset.sys)).join(', '); };
  m.querySelectorAll('[data-sys]').forEach(c => c.onchange = showExts);
  showExts();
  m.querySelector('[data-pickfolder]').onclick = async ev => {
    ev.preventDefault();
    const f = await api.pickFolder();
    if (f) m.querySelector('[name=folder]').value = f;
  };
}

/* ---------- games folders ---------- */

// Adds the game files in each emulator's games folder that aren't on the shelf yet.
let scanning = null;
function scanFolders(emus = db.emulators, announce = false) {
  if (!ready) return Promise.resolve();
  return (scanning = (scanning || Promise.resolve()).then(() => runScan(emus, announce)));
}
async function runScan(emus, announce) {
  let added = 0;
  const names = [];
  for (const e of emus.filter(e => e.folder && db.emulators.includes(e))) {
    let found;
    try { found = await api.scanRoms(e.folder, extsOf(e), e.deep !== false); }
    catch (err) { if (announce) toast(`${e.name}: ${err}`); continue; } // a folder on an unplugged drive is skipped quietly
    const have = new Set(db.games.map(g => (g.path || '').toLowerCase()));
    const ignored = new Set(e.ignored || []);
    const fresh = found.filter(f => !have.has(f.path.toLowerCase()) && !ignored.has(f.path.toLowerCase()));
    fresh.forEach(f => db.games.push({ id: uid(), type: 'rom', name: cleanRomName(f.path), path: f.path, emulatorId: e.id, fromFolder: true, ...(f.console ? { system: f.console } : {}) }));
    if (fresh.length) { added += fresh.length; names.push(e.name); }
    else if (announce) toast(found.length ? `No new games in ${e.name}'s folder` : `No game files found in ${e.name}'s folder. Check the folder and file types.`);
  }
  if (added) {
    save(); render(); lookupCovers();
    toast(`Added ${plural(added, 'game')} from ${names.join(' and ')}`);
  }
}

/* ---------- events ---------- */

$('#nav').addEventListener('click', e => {
  const b = e.target.closest('[data-f]');
  if (b) { filter = b.dataset.f; render(); }
});
$('#q').addEventListener('input', e => {
  q = e.target.value.trim().toLowerCase();
  $('header').classList.toggle('keep', !!q); // keep the bar open while a search is active
  render();
});
$('#addGame').textContent = `Add ${PC} game`;
$('#addGame').onclick = () => editGame({ type: 'exe' });
$('#addRoms').onclick = addRoms;
$('#addLauncher').onclick = addLauncher;
$('#emus').onclick = emulators;
$('#settings').onclick = openSettings;

$('#grid').addEventListener('click', e => {
  if (suppressClick) { suppressClick = false; return; } // the end of a drag, not a click
  const c = e.target.closest('.card'); if (!c) return;
  const g = all().find(x => x.id === c.dataset.id); if (!g) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'fav') { metaOf(g.id).favorite = !g.favorite; save(); render(); }
  else if (act === 'mine') { metaOf(g.id).mine = !g.mine; save(); render(); }
  else if (act === 'edit') (g.type === 'steam' || g.type === 'epic' ? editCover : editGame)(g);
  else play(g);
});
$('#grid').addEventListener('keydown', e => {
  if (!e.target.classList.contains('card')) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.click(); return; }
  // Arrow keys go from game to game; Alt + arrow keys move the focused game. The Row layout only goes sideways.
  const cols = viewNow() === 'row' ? 0 : gridColumns();
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
  if (!step) return;
  e.preventDefault();
  if (e.altKey) return moveGame(e.target.dataset.id, step);
  const cards = [...$('#grid').querySelectorAll('.card')], i = cards.indexOf(e.target);
  const next = cards[Math.max(0, Math.min(cards.length - 1, i + step))];
  next?.focus(); next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});

// The Row layout: the mouse wheel and the arrow buttons scroll left and right.
function updateArrows() {
  const g = $('#grid'), row = viewNow() === 'row';
  $('#prev').hidden = !row || g.scrollLeft <= 2;
  $('#next').hidden = !row || g.scrollLeft + g.clientWidth >= g.scrollWidth - 2;
}
$('#grid').addEventListener('wheel', e => {
  if (viewNow() !== 'row' || e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  e.preventDefault();
  $('#grid').scrollLeft += e.deltaY;
}, { passive: false });
$('#grid').addEventListener('scroll', updateArrows);
window.addEventListener('resize', updateArrows);
$('#prev').onclick = () => $('#grid').scrollBy({ left: -$('#grid').clientWidth * 0.8, behavior: 'smooth' });
$('#next').onclick = () => $('#grid').scrollBy({ left: $('#grid').clientWidth * 0.8, behavior: 'smooth' });
$('#sortAz').onclick = () => { delete db.order[filter]; save(); render(); toast('Sorted A–Z'); };
document.addEventListener('keydown', e => {
  const modalOpen = !$('#modal').hidden;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !modalOpen) { e.preventDefault(); $('#q').focus(); $('#q').select(); return; }
  if (e.key !== 'Escape') return;
  if (modalOpen) closeModal();
  else if (document.activeElement === $('#q')) $('#q').blur();
});

// Coming back to the window picks up games installed or removed in the meantime.
let lastScan = 0, lastFolderScan = 0, steamSig = '';
const sig = list => JSON.stringify(list);
window.addEventListener('focus', async () => {
  if (!ready || Date.now() - lastScan < 3000) return;
  lastScan = Date.now();
  try {
    const list = await api.steam();
    if (sig(list) !== steamSig) { steam = list; steamSig = sig(list); render(); }
  } catch {}
  if (Date.now() - lastFolderScan > 30000) { lastFolderScan = Date.now(); scanFolders(); }
  lookupCovers();
});

api.onPlayed(({ id, seconds }) => {
  const m = metaOf(id);
  m.playtime = (m.playtime || 0) + seconds;
  save(); render();
});

/* ---------- start ---------- */

(async () => {
  let r;
  try { r = await api.load(); } catch (e) { r = { db: {}, steam: [], loaded: false }; toast('Could not load your library: ' + e); }
  db = { games: [], emulators: [], meta: {}, ...r.db };
  db.settings = { ...DEFAULTS, ...(db.settings || {}) };
  db.settings.hidden = Array.isArray(db.settings.hidden) ? db.settings.hidden : [];
  db.order = db.order && typeof db.order === 'object' ? db.order : {};
  if (!Array.isArray(db.settings.openSections)) db.settings.openSections = [...DEFAULTS.openSections];
  // Older versions linked some covers straight to the Steam store; those are now downloaded like any other.
  for (const m of Object.values(db.meta)) { delete m.coverApp; delete m.coverTried; }
  // Earlier versions sometimes matched the wrong game, so covers they found automatically are looked up again once.
  if ((db.artVersion || 0) < 2) {
    for (const m of Object.values(db.meta)) {
      if (m.coverAuto) ['cover', 'coverFit', 'coverBg', 'coverAuto', 'coverFrom', 'tintTried'].forEach(k => delete m[k]);
      delete m.scrapeTried;
    }
    db.artVersion = 2;
    save();
  }
  steam = r.steam || []; steamSig = sig(steam); lastScan = Date.now();
  ready = true;
  applySettings();
  render();
  if (r.loaded) {
    const keep = [...db.games.map(g => g.cover), ...Object.values(db.meta).map(m => m.cover)].filter(Boolean);
    api.pruneCovers(keep).catch(() => {});
  }
  api.autostartGet().then(on => on && api.autostartSet(true)).catch(() => {}); // follows the app if it was moved
  // Emulators from older versions had a single console.
  db.emulators.forEach(e => { if (!Array.isArray(e.systems)) { e.systems = emuSystems(e); delete e.system; } });
  lastFolderScan = Date.now();
  scanFolders();
  await tintCovers();
  lookupCovers();
})();
