@echo off
rem Builds and runs test\rest_test.cpp (core\rest.cpp, with stand-ins for Phoenix). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\rest_test.cpp /Fo:out\rest_test.obj /Fe:out\rest_test.exe >out\rest_test.log 2>&1 || (type out\rest_test.log & exit /b 1)
out\rest_test.exe
