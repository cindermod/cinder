@echo off
rem Builds and runs test\starts_win_test.cpp: core\starts.cpp with real processes that crash, are
rem ended or quit. Its files are in a temp folder; no window opens. MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out\starts_test mkdir out\starts_test
set CF=/nologo /O1 /MT /EHsc /std:c++20 /W3 /D_CRT_SECURE_NO_WARNINGS /I. /Ithird_party\json /Fo:out\starts_test\
cl %CF% /LD /DCINDER_LIB /DCINDER_STARTS_TEST /DCINDER_STARTS_GOOD_MS=1000 test\starts_win_test.cpp core\starts.cpp core\platform_win.cpp /Fe:out\starts_test\starts_lib.dll shell32.lib ole32.lib user32.lib windowscodecs.lib advapi32.lib >out\starts_test\cl.log 2>&1 || (type out\starts_test\cl.log & exit /b 1)
cl %CF% test\starts_win_test.cpp /Fe:out\starts_test\starts_win_test.exe >out\starts_test\cl.log 2>&1 || (type out\starts_test\cl.log & exit /b 1)
out\starts_test\starts_win_test.exe
