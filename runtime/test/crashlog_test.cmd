@echo off
rem Builds and runs test\crashlog_test.cpp (core\crashlog.cpp). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /Od /MT /EHsc /std:c++20 /W3 /I. test\crashlog_test.cpp /Fo:out\crashlog_test.obj /Fe:out\crashlog_test.exe >out\crashlog_test.log 2>&1 || (type out\crashlog_test.log & exit /b 1)
out\crashlog_test.exe
