@echo off
title Stop Live Subtitles
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:"127.0.0.1:8787 .*LISTENING"') do (
  echo Stopping Live Subtitles ^(process %%p^)...
  taskkill /PID %%p /F >nul
)
echo Done. You can start it again with "Start Live Subtitles.bat".
timeout /t 3 >nul
