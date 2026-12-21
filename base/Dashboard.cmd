@echo off
setlocal
cd /d "%~dp0"
bun .\src\main.ts dashboard --open
if errorlevel 1 pause
