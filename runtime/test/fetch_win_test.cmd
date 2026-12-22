@echo off
rem Builds and runs test\fetch_win_test.cpp (core\fetch.cpp against a local server). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\fetch_win_test.cpp /Fo:out\fetch_win_test.obj /Fe:out\fetch_win_test.exe winhttp.lib ws2_32.lib >out\fetch_win_test.log 2>&1 || (type out\fetch_win_test.log & exit /b 1)
out\fetch_win_test.exe %*
