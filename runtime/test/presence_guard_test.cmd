@echo off
rem Builds and runs test\presence_guard_test.cpp (core\presence_guard.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\presence_guard_test.cpp /Fo:out\presence_guard_test.obj /Fe:out\presence_guard_test.exe >out\presence_guard_test.log 2>&1 || (type out\presence_guard_test.log & exit /b 1)
out\presence_guard_test.exe
