@echo off
rem Builds and runs test\ready_watch_test.cpp (core\ready_watch.h's missed-READY check). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\ready_watch_test.cpp /Fo:out\ready_watch_test.obj /Fe:out\ready_watch_test.exe >out\ready_watch_test.log 2>&1 || (type out\ready_watch_test.log & exit /b 1)
out\ready_watch_test.exe
