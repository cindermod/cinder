@echo off
rem Builds and runs test\stand_ins_test.cpp (core\stand_ins.h: the parts of Vencord that a plugin imports and Cinder lacks). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\stand_ins_test.cpp /Fo:out\stand_ins_test.obj /Fe:out\stand_ins_test.exe >out\stand_ins_test.log 2>&1 || (type out\stand_ins_test.log & exit /b 1)
out\stand_ins_test.exe
