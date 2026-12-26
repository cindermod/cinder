@echo off
rem Builds and runs test\composer_picker_test.cpp (Enter in the command picker, ui\composer.cpp). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\minhook\include %CINDER_TEST_INCLUDE% test\composer_picker_test.cpp ui\composer.cpp /Fo:out\ /Fe:out\composer_picker_test.exe >out\composer_picker_test.log 2>&1 || (type out\composer_picker_test.log & exit /b 1)
out\composer_picker_test.exe
