@echo off
cd /d "%~dp0"
where cargo >nul 2>nul
if errorlevel 1 (
  echo Rust is not installed.
  echo 1. Install Rust from https://rustup.rs and accept the Visual Studio C++ Build Tools option.
  echo 2. Close this window and double-click build.bat again.
  pause
  exit /b 1
)
cargo tauri --version >nul 2>nul
if errorlevel 1 (
  echo Installing the Tauri build tool. This happens once and takes a few minutes...
  cargo install tauri-cli --version "^2" --locked
  if errorlevel 1 (
    echo Could not install the Tauri build tool. Copy the messages above and send them to Claude.
    pause
    exit /b 1
  )
)
echo Building Larp Launcher...
cargo tauri build --no-bundle
if errorlevel 1 (
  echo Build failed. Copy the messages above and send them to Claude.
  pause
  exit /b 1
)
copy /Y src-tauri\target\release\larp-launcher.exe "Larp Launcher.exe" >nul
if errorlevel 1 (
  echo The new version was built, but "Larp Launcher.exe" could not be replaced.
  echo Close Larp Launcher if it is open, then run build.bat again.
  pause
  exit /b 1
)
echo.
echo Done. "Larp Launcher.exe" is in this folder.
pause
