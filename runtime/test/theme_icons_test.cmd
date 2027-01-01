@echo off
rem Builds and runs test\theme_icons_test.cpp (ui\theme_icons.cpp: the taskbar, badge and tray icons of a theme). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
if not defined MINHOOK set MINHOOK=third_party\minhook\include
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json /I%MINHOOK% test\theme_icons_test.cpp ui\theme_assets.cpp core\zip_read.cpp /Fo:out\ /Fe:out\theme_icons_test.exe user32.lib gdi32.lib shell32.lib ole32.lib >out\theme_icons_test.log 2>&1 || (type out\theme_icons_test.log & exit /b 1)
out\theme_icons_test.exe
