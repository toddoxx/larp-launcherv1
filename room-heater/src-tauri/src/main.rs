// Room Heater: a window that shows ui/index.html. All the heating happens in the page.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("Room Heater could not start");
}
