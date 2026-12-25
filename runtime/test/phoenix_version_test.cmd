@echo off
rem Builds and runs test\phoenix_version_test.cpp (the version of the Phoenix that Cinder runs in, core\phoenix_version.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\phoenix_version_test.cpp /Fo:out\phoenix_version_test.obj /Fe:out\phoenix_version_test.exe >out\phoenix_version_test.log 2>&1 || (type out\phoenix_version_test.log & exit /b 1)
out\phoenix_version_test.exe
