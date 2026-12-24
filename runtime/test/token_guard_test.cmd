@echo off
rem Builds and runs test\token_guard_test.cpp (core\token_guard.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\token_guard_test.cpp /Fo:out\token_guard_test.obj /Fe:out\token_guard_test.exe >out\token_guard_test.log 2>&1 || (type out\token_guard_test.log & exit /b 1)
out\token_guard_test.exe
