@echo off
setlocal
pushd "%~dp0"
set "CHAT_ARCHIVE_ROOT=%CD%"
set "CHAT_ARCHIVE_PYTHON=%LOCALAPPDATA%\WeFlowArchive\venv\Scripts\python.exe"
if not exist "%CHAT_ARCHIVE_PYTHON%" py -3.12 -m venv "%LOCALAPPDATA%\WeFlowArchive\venv"
if not exist "%CHAT_ARCHIVE_PYTHON%" goto failed
powershell.exe -NoProfile -File "%~dp0prepare-weflow.ps1"
if errorlevel 1 goto failed
pushd weflow
call pnpm install --frozen-lockfile
if errorlevel 1 goto failed_desktop
call pnpm --dir apps/desktop run dev
if errorlevel 1 goto failed_desktop
popd
popd
exit /b 0
:failed_desktop
popd
:failed
popd
exit /b 1

