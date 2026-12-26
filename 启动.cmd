@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if /i "%~1"=="--embedded" goto legacy
if /i "%~1"=="--import" goto import
set "STUDIO=dist\1.2.0\聊天导出助手-便携版.exe"
if exist "%STUDIO%" goto launch
if exist "weflow\apps\desktop\release-studio\win-unpacked\聊天导出助手.exe" (
    set "STUDIO=weflow\apps\desktop\release-studio\win-unpacked\聊天导出助手.exe"
    goto launch
)
echo 未找到可执行文件，正在构建聊天导出助手。首次构建需要联网以及 Python 3.12 和 npm。
powershell.exe -NoLogo -NoProfile -File ".\build-windows.ps1"
if errorlevel 1 goto failed
if not exist "%STUDIO%" goto failed
:launch
start "" "%STUDIO%" %*
popd
exit /b 0
:failed
echo 构建没有完成，请查看上方错误和 README.md。
popd
pause
exit /b 1

:legacy
call embedded.cmd
if errorlevel 1 goto failed
popd
exit /b 0
:import
set "ARCHIVE_PY=%LOCALAPPDATA%\WeFlowArchive\venv\Scripts\python.exe"
if exist "%ARCHIVE_PY%" goto process
py -3.12 -m venv "%LOCALAPPDATA%\WeFlowArchive\venv"
if errorlevel 1 goto failed
:process
"%ARCHIVE_PY%" -X utf8 picker.py
if errorlevel 1 goto failed
popd
exit /b 0
