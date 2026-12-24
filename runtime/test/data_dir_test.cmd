@echo off
rem Builds and runs test\data_dir_test.cpp (core\data_dir.h). MSVC.
setlocal
call "%~dp0..\..\installer\tests\only_vm.cmd" || exit /b 2
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\data_dir_test.cpp /Fo:out\data_dir_test.obj /Fe:out\data_dir_test.exe >out\data_dir_test.log 2>&1 || (type out\data_dir_test.log & exit /b 1)
out\data_dir_test.exe
