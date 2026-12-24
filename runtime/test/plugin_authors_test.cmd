@echo off
rem Builds and runs test\plugin_authors_test.cpp (core\plugin_authors.h: the Discord ids of a plugin's authors). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /utf-8 /W4 /I. /Ithird_party\json test\plugin_authors_test.cpp /Fo:out\plugin_authors_test.obj /Fe:out\plugin_authors_test.exe >out\plugin_authors_test.log 2>&1 || (type out\plugin_authors_test.log & exit /b 1)
out\plugin_authors_test.exe
