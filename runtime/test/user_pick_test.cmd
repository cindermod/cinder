@echo off
rem Builds and runs test\user_pick_test.cpp (core\user_pick.h: a plugin from a repository). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\user_pick_test.cpp core\zip_read.cpp /Fo:out\ /Fe:out\user_pick_test.exe >out\user_pick_test.log 2>&1 || (type out\user_pick_test.log & exit /b 1)
out\user_pick_test.exe
