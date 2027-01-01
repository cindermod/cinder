@echo off
rem Builds and runs test\character_counter_test.cpp. MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /utf-8 /I. /Ithird_party\json /Ithird_party\minhook\include %CINDER_TEST_INCLUDE% test\character_counter_test.cpp /Fo:out\ /Fe:out\character_counter_test.exe >out\character_counter_test.log 2>&1 || (type out\character_counter_test.log & exit /b 1)
out\character_counter_test.exe
