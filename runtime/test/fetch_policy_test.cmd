@echo off
rem Builds and runs test\fetch_policy_test.cpp (core\fetch.h: which requests may follow a redirect). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\fetch_policy_test.cpp /Fo:out\fetch_policy_test.obj /Fe:out\fetch_policy_test.exe >out\fetch_policy_test.log 2>&1 || (type out\fetch_policy_test.log & exit /b 1)
out\fetch_policy_test.exe
