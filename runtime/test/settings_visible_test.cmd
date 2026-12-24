@echo off
rem Builds and runs test\settings_visible_test.cpp (which callers of settings_page_visible get Cinder's yes, core\settings_visible.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\settings_visible_test.cpp /Fo:out\settings_visible_test.obj /Fe:out\settings_visible_test.exe >out\settings_visible_test.log 2>&1 || (type out\settings_visible_test.log & exit /b 1)
out\settings_visible_test.exe
