@echo off
rem Builds and runs test\arm64_reasons_test.cpp (core\arm64_reasons.h: which plugins cannot run on Windows ARM64, and why). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\arm64_reasons_test.cpp /Fo:out\arm64_reasons_test.obj /Fe:out\arm64_reasons_test.exe >out\arm64_reasons_test.log 2>&1 || (type out\arm64_reasons_test.log & exit /b 1)
out\arm64_reasons_test.exe
