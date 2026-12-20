@echo off
chcp 65001 >nul
title FileBox - Web File Manager
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Khong tim thay Node.js. Hay cai dat Node.js 18.15 tro len tai https://nodejs.org
  echo.
  pause
  exit /b 1
)

node server.js %*
echo.
pause
