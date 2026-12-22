@echo off
rem Builds and runs test\experiment_override_test.cpp (Experiment overrides' logic, core\experiment_override.h). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\experiment_override_test.cpp /Fo:out\experiment_override_test.obj /Fe:out\experiment_override_test.exe >out\experiment_override_test.log 2>&1 || (type out\experiment_override_test.log & exit /b 1)
out\experiment_override_test.exe
