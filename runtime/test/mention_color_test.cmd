@echo off
rem Builds and runs test\mention_color_test.cpp (core\mention_color.h: the colour of user mentions). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\mention_color_test.cpp /Fo:out\mention_color_test.obj /Fe:out\mention_color_test.exe >out\mention_color_test.log 2>&1 || (type out\mention_color_test.log & exit /b 1)
out\mention_color_test.exe
