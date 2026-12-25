@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
echo 1. 打开 WeFlow-Lite 导出会话
echo 2. 将 WeFlow 导出的 ChatLab JSON 转成可搜索归档
choice /c 12 /n
if errorlevel 2 goto import
for /r "%LOCALAPPDATA%\WeFlowArchive\WeFlow-1.2.1" %%E in (WeFlow-Lite.exe) do if exist "%%E" (
    start "" "%%E"
    goto waitexport
)
start "" "https://github.com/hicccc77/WeFlow/releases/tag/v1.2.1"
:waitexport
echo 在 WeFlow 中选择 ChatLab JSON，并勾选图片和语音。导出后按任意键。
pause >nul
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