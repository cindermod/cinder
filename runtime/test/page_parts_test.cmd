@echo off
rem Builds and runs test\page_parts_test.cpp (what a missing function switches off, ui\page_parts.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\page_parts_test.cpp /Fo:out\page_parts_test.obj /Fe:out\page_parts_test.exe >out\page_parts_test.log 2>&1 || (type out\page_parts_test.log & exit /b 1)
out\page_parts_test.exe
