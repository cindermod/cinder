@echo off
rem Builds and runs test\nounblocktojump_check_test.cpp (NoUnblockToJump's answer, plugins\noUnblockToJump\check.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\nounblocktojump_check_test.cpp /Fo:out\nounblocktojump_check_test.obj /Fe:out\nounblocktojump_check_test.exe >out\nounblocktojump_check_test.log 2>&1 || (type out\nounblocktojump_check_test.log & exit /b 1)
out\nounblocktojump_check_test.exe
