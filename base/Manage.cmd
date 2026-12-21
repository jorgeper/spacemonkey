@echo off
setlocal
cd /d "%~dp0"
bun .\src\main.ts manage --open
if errorlevel 1 pause
