@echo off
rem Builds and runs test\request_opts_test.cpp (core\request_opts.h: the options of a web request). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\request_opts_test.cpp /Fo:out\request_opts_test.obj /Fe:out\request_opts_test.exe >out\request_opts_test.log 2>&1 || (type out\request_opts_test.log & exit /b 1)
out\request_opts_test.exe
