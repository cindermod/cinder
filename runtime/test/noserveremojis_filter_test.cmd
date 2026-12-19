@echo off
rem Builds and runs test\noserveremojis_filter_test.cpp (NoServerEmojis' row filter, plugins\noServerEmojis\filter.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\noserveremojis_filter_test.cpp /Fo:out\noserveremojis_filter_test.obj /Fe:out\noserveremojis_filter_test.exe >out\noserveremojis_filter_test.log 2>&1 || (type out\noserveremojis_filter_test.log & exit /b 1)
out\noserveremojis_filter_test.exe
