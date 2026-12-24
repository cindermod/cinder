@echo off
rem Builds and runs test\hook_batch_test.cpp (core\hook_batch.h's batches, against a stand-in hook library). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\minhook\include test\hook_batch_test.cpp /Fo:out\hook_batch_test.obj /Fe:out\hook_batch_test.exe >out\hook_batch_test.log 2>&1 || (type out\hook_batch_test.log & exit /b 1)
out\hook_batch_test.exe
