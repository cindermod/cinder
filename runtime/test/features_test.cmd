@echo off
rem Builds and runs test\features_test.cpp (core\features.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\features_test.cpp /Fo:out\features_test.obj /Fe:out\features_test.exe >out\features_test.log 2>&1 || (type out\features_test.log & exit /b 1)
out\features_test.exe
