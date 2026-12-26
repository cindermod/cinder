@echo off
rem Builds and runs test\dev_files_test.cpp (core\dev_files.h: files for the authors of plugins). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\dev_files_test.cpp core\zip_read.cpp /Fo:out\ /Fe:out\dev_files_test.exe >out\dev_files_test.log 2>&1 || (type out\dev_files_test.log & exit /b 1)
out\dev_files_test.exe
