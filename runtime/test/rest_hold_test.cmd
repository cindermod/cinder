@echo off
rem Builds and runs test\rest_hold_test.cpp (core\rest_hold.h: which REST requests wait for the plugins). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\rest_hold_test.cpp /Fo:out\rest_hold_test.obj /Fe:out\rest_hold_test.exe >out\rest_hold_test.log 2>&1 || (type out\rest_hold_test.log & exit /b 1)
out\rest_hold_test.exe
