@echo off
rem Builds and runs test\user_plugins_test.cpp (core\user_plugins.h: which user plugins may run). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\user_plugins_test.cpp /Fo:out\user_plugins_test.obj /Fe:out\user_plugins_test.exe >out\user_plugins_test.log 2>&1 || (type out\user_plugins_test.log & exit /b 1)
out\user_plugins_test.exe
