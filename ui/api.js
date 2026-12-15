// Connects the interface to the Rust side (src-tauri/src/main.rs).
const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

window.api = {
  load: () => invoke('load'),
  save: data => invoke('save', { data }),
  pruneCovers: keep => invoke('prune_covers', { keep }),
  steam: () => invoke('steam'),
  autostartGet: () => invoke('autostart_get'),
  autostartSet: on => invoke('autostart_set', { on }),
  detectLaunchers: () => invoke('detect_launchers'),
  launch: (game, emu) => invoke('launch', { game, emu }),
  pickFolder: () => invoke('pick_folder'),
  scanRoms: (folder, exts, deep) => invoke('scan_roms', { folder, exts, deep }),
  detectConsoles: paths => invoke('detect_consoles', { paths }),
  pick: o => invoke('pick', { filters: o.filters, multi: !!o.multi }),
  readImage: path => invoke('read_image', { path }),
  scrapeCover: req => invoke('scrape_cover', { req }),
  artOptions: req => invoke('art_options', { req }),
  saveArt: (id, urls) => invoke('save_art', { id, urls }),
  onDragOver: cb => listen('tauri://drag-over', ev => cb(ev.payload)),
  onDragLeave: cb => listen('tauri://drag-leave', () => cb()),
  onDrop: cb => listen('tauri://drag-drop', ev => cb(ev.payload)),
  onPlayed: cb => listen('played', ev => cb(ev.payload))
};
