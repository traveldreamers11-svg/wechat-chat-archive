@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
echo 1. 启动内嵌 WeFlow 源码版并在导出后自动归档
echo 2. 将 WeFlow 导出的 ChatLab JSON 转成可搜索归档
choice /c 12 /n
if errorlevel 2 goto import
call embedded.cmd
if errorlevel 1 pause
exit /b
:import
set "ARCHIVE_PY=%LOCALAPPDATA%\WeFlowArchive\venv\Scripts\python.exe"
if exist "%ARCHIVE_PY%" goto process
py -3.12 -m venv "%LOCALAPPDATA%\WeFlowArchive\venv"
if errorlevel 1 goto setup
:process
"%ARCHIVE_PY%" -X utf8 picker.py
if errorlevel 1 pause
exit /b
:setup
echo 请先安装 Python 3.12，然后重新打开本工具。
start "" "https://www.python.org/downloads/windows/"
pause