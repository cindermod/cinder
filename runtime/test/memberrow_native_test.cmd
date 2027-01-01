@echo off
rem Builds and runs test\memberrow_native_test.cpp (ui\member_row.cpp, with stand-ins for Phoenix). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\minhook\include /Ithird_party\json test\memberrow_native_test.cpp ui\member_row.cpp /Fo:out\ /Fe:out\memberrow_native_test.exe >out\memberrow_native_test.log 2>&1 || (type out\memberrow_native_test.log & exit /b 1)
out\memberrow_native_test.exe || exit /b 1
out\memberrow_native_test.exe wide
