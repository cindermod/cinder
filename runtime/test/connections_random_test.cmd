@echo off
rem Builds and runs test\connections_random_test.cpp (core\connections.h) with that many runs (3000). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\connections_random_test.cpp /Fo:out\connections_random_test.obj /Fe:out\connections_random_test.exe >out\connections_random_test.log 2>&1 || (type out\connections_random_test.log & exit /b 1)
out\connections_random_test.exe %1
