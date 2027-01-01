@echo off
rem Builds and runs test\theme_colours_test.cpp (ui\themes.cpp: the colours of the theme on screen for plugins). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
if not defined MINHOOK set MINHOOK=third_party\minhook\include
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json /I%MINHOOK% test\theme_colours_test.cpp ui\theme_assets.cpp ui\theme_lottie.cpp core\zip_read.cpp /Fo:out\ /Fe:out\theme_colours_test.exe >out\theme_colours_test.log 2>&1 || (type out\theme_colours_test.log & exit /b 1)
out\theme_colours_test.exe
