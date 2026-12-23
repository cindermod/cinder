@echo off
rem Builds and runs test\starts_test.cpp (core\starts.h: when Cinder turns itself off). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\starts_test.cpp /Fo:out\starts_test.obj /Fe:out\starts_test.exe >out\starts_test.log 2>&1 || (type out\starts_test.log & exit /b 1)
out\starts_test.exe
