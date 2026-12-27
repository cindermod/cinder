@echo off
rem Builds and runs test\js_lock_test.cpp (core\js_lock.h), with build.cmd's /O2 and /EHsc. MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O2 /MT /EHsc /std:c++20 /W4 /I. test\js_lock_test.cpp /Fo:out\ /Fe:out\js_lock_test.exe >out\js_lock_test.log 2>&1 || (type out\js_lock_test.log & exit /b 1)
out\js_lock_test.exe
