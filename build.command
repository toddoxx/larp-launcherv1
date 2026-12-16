#!/bin/bash
# Builds Larp Launcher on a Mac. Double-click this file in Finder (the Mac version of build.bat).
cd "$(dirname "$0")" || exit 1
pause() { read -r -p "Press Return to close this window."; }
if ! command -v cargo >/dev/null 2>&1 && [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
if ! xcode-select -p >/dev/null 2>&1; then
  echo "Apple's command line tools are needed. A window will ask to install them."
  xcode-select --install
  echo "When they have finished installing, double-click build.command again."
  pause; exit 1
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "Rust is not installed."
  echo "1. Install Rust from https://rustup.rs (paste the command it shows into Terminal)."
  echo "2. Close this window and double-click build.command again."
  pause; exit 1
fi
if ! cargo tauri --version >/dev/null 2>&1; then
  echo "Installing the Tauri build tool. This happens once and takes a few minutes..."
  if ! cargo install tauri-cli --version "^2" --locked; then
    echo "Could not install the Tauri build tool. Copy the messages above and send them to Claude."
    pause; exit 1
  fi
fi
echo "Building Larp Launcher..."
if ! cargo tauri build --bundles app; then
  echo "Build failed. Copy the messages above and send them to Claude."
  pause; exit 1
fi
rm -rf "Larp Launcher.app"
cp -R "src-tauri/target/release/bundle/macos/Larp Launcher.app" . || { echo "The app was built but could not be copied here."; pause; exit 1; }
echo
echo "Done. \"Larp Launcher.app\" is in this folder."
pause
