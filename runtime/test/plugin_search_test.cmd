@echo off
rem Builds and runs test\plugin_search_test.cpp (which plugins the search on the Plugins page shows, and in what order: ui\plugin_search.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\plugin_search_test.cpp /Fo:out\plugin_search_test.obj /Fe:out\plugin_search_test.exe >out\plugin_search_test.log 2>&1 || (type out\plugin_search_test.log & exit /b 1)
out\plugin_search_test.exe
