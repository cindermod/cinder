@echo off
rem Builds and runs test\mention_color_test.cpp and test\header_color_test.cpp (core\mention_color.h, core\header_color.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
set BAD=0
for %%t in (mention_color header_color) do call :one %%t
exit /b %BAD%
:one
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\%1_test.cpp /Fo:out\%1_test.obj /Fe:out\%1_test.exe >out\%1_test.log 2>&1 || (type out\%1_test.log & set BAD=1& exit /b)
out\%1_test.exe || set BAD=1
exit /b
