@echo off
rem Builds and runs test\gateway_frame_test.cpp (platform\win_arm64\gateway_frame.h: what the ARM64 send hook does with a frame). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json test\gateway_frame_test.cpp /Fo:out\gateway_frame_test.obj /Fe:out\gateway_frame_test.exe >out\gateway_frame_test.log 2>&1 || (type out\gateway_frame_test.log & exit /b 1)
out\gateway_frame_test.exe
