@echo off
rem Builds and runs test\hook_names_test.cpp (core\symbols.cpp's names for hooks, with a stand-in for MinHook). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json /Ithird_party\minhook\include test\hook_names_test.cpp core\symbols.cpp /Fo:out\ /Fe:out\hook_names_test.exe >out\hook_names_test.log 2>&1 || (type out\hook_names_test.log & exit /b 1)
out\hook_names_test.exe
