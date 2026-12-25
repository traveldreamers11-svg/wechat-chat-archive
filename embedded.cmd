@echo off
setlocal
pushd "%~dp0"
set "CHAT_ARCHIVE_ROOT=%CD%"
set "CHAT_ARCHIVE_PYTHON=%LOCALAPPDATA%\WeFlowArchive\venv\Scripts\python.exe"
if not exist "%CHAT_ARCHIVE_PYTHON%" py -3.12 -m venv "%LOCALAPPDATA%\WeFlowArchive\venv"
if not exist "%CHAT_ARCHIVE_PYTHON%" exit /b 1
powershell.exe -NoProfile -File "%~dp0prepare-weflow.ps1"
if errorlevel 1 exit /b 1
pushd weflow
call pnpm install --frozen-lockfile
if errorlevel 1 exit /b 1
call pnpm --dir apps/desktop run dev

