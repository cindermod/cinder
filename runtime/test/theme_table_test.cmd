@echo off
rem Builds and runs test\theme_table_test.cpp (ui\theme_table.h: colour tables of themes). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\theme_table_test.cpp /Fo:out\theme_table_test.obj /Fe:out\theme_table_test.exe >out\theme_table_test.log 2>&1 || (type out\theme_table_test.log & exit /b 1)
out\theme_table_test.exe
