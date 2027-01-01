@echo off
rem Builds and runs test\http_refuse_test.cpp (core\http_refuse.h: a refused message makes no request). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\http_refuse_test.cpp /Fo:out\http_refuse_test.obj /Fe:out\http_refuse_test.exe >out\http_refuse_test.log 2>&1 || (type out\http_refuse_test.log & exit /b 1)
out\http_refuse_test.exe
