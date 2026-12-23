@echo off
rem Builds and runs test\broken_test.cpp (core\broken.cpp). MSVC. It works in a new folder under out\ and leaves it there.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not defined MINHOOK_INC set MINHOOK_INC=third_party\minhook\include
set D=%CD%\out\broken_test_%RANDOM%%RANDOM%
if not exist out mkdir out
mkdir "%D%" || exit /b 1
cl /nologo /Od /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json /I%MINHOOK_INC% test\broken_test.cpp core\broken.cpp core\settings.cpp core\plugins.cpp core\symbols.cpp core\health.cpp core\platform_win.cpp user32.lib shell32.lib ole32.lib /Fo"%D%\\" /Fe"%D%\broken_test.exe" >"%D%\build.log" 2>&1 || (type "%D%\build.log" & exit /b 1)
"%D%\broken_test.exe" "%D%"
if errorlevel 1 exit /b 1
mkdir "%D%\safe"
set CINDER_SAFE=1
"%D%\broken_test.exe" "%D%\safe"
