@echo off
rem Builds and runs test\http_private_test.cpp (core\http.cpp, with stand-ins for Phoenix). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\http_private_test.cpp /Fo:out\http_private_test.obj /Fe:out\http_private_test.exe >out\http_private_test.log 2>&1 || (type out\http_private_test.log & exit /b 1)
out\http_private_test.exe
