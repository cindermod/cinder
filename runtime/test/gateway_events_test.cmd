@echo off
rem Builds and runs test\gateway_events_test.cpp (core\gateway_events.cpp). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\gateway_events_test.cpp core\gateway_events.cpp /Fo:out\ /Fe:out\gateway_events_test.exe >out\gateway_events_test.log 2>&1 || (type out\gateway_events_test.log & exit /b 1)
out\gateway_events_test.exe
