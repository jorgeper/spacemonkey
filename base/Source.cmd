@echo off
setlocal
cd /d "%~dp0"
bun .\src\main.ts develop --open
if errorlevel 1 pause
