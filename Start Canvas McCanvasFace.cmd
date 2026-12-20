@echo off
rem Double-click to start the app and open it in your browser. Close this window to stop it.
title Canvas McCanvasFace
cd /d "%~dp0"
echo Keep this window open while you use the app. Close it to stop.
node server.mjs --library "%~dp0library" --open
pause
