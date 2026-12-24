@echo off
rem Builds and runs test\identify_state_test.cpp (core\identify_state.h: what an IDENTIFY asks for). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\identify_state_test.cpp /Fo:out\identify_state_test.obj /Fe:out\identify_state_test.exe >out\identify_state_test.log 2>&1 || (type out\identify_state_test.log & exit /b 1)
out\identify_state_test.exe
