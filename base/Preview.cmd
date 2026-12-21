@echo off
setlocal
cd /d "%~dp0"
bun .\src\main.ts preview --open
if errorlevel 1 pause
