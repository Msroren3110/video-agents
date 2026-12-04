@echo off
rem Double-click to start the studio on Windows. Close this window to stop it.
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed - opening the download page. Install the LTS version, then double-click again.
  start "" https://nodejs.org
  pause
  exit /b 1
)
where ffmpeg >nul 2>nul || echo Note: ffmpeg is not installed ^(needed for joining clips, songs, music and subtitles^): winget install ffmpeg
echo Starting the studio... keep this window open while you work.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:3000"
node server.js
pause
