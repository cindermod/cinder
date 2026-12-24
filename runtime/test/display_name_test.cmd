@echo off
rem Builds and runs test\display_name_test.cpp (ui\display_name.cpp, with stand-ins for Phoenix). MSVC.
setlocal
rem It deletes the temporary folder it made: only in a virtual machine for tests.
call "%~dp0..\..\installer\tests\only_vm.cmd" || exit /b 2
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\minhook\include test\display_name_test.cpp /Fo:out\display_name_test.obj /Fe:out\display_name_test.exe >out\display_name_test.log 2>&1 || (type out\display_name_test.log & exit /b 1)
out\display_name_test.exe
