@echo off
rem Builds and runs test\volume_limit_test.cpp (core\volume_limit.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\volume_limit_test.cpp /Fo:out\volume_limit_test.obj /Fe:out\volume_limit_test.exe >out\volume_limit_test.log 2>&1 || (type out\volume_limit_test.log & exit /b 1)
out\volume_limit_test.exe
