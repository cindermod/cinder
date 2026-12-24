@echo off
rem Builds and runs test\menu_items_test.cpp (core\menu_items.h: plugin menu items from JSON). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\menu_items_test.cpp /Fo:out\menu_items_test.obj /Fe:out\menu_items_test.exe >out\menu_items_test.log 2>&1 || (type out\menu_items_test.log & exit /b 1)
out\menu_items_test.exe
