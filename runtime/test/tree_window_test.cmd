@echo off
rem Builds and runs test\tree_window_test.cpp (how high a plugin window may be and its background, ui\tree_window.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\tree_window_test.cpp /Fo:out\tree_window_test.obj /Fe:out\tree_window_test.exe >out\tree_window_test.log 2>&1 || (type out\tree_window_test.log & exit /b 1)
out\tree_window_test.exe
