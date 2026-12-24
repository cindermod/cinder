@echo off
rem Builds and runs test\oneko_test.cpp (plugins\oneko\cat.h and runner.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\oneko_test.cpp /Fo:out\oneko_test.obj /Fe:out\oneko_test.exe || exit /b 1
out\oneko_test.exe
