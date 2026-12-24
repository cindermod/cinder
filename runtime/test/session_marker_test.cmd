@echo off
rem Builds and runs test\session_marker_test.cpp (core\session_marker.h: the marks Cinder puts into text). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\session_marker_test.cpp /Fo:out\session_marker_test.obj /Fe:out\session_marker_test.exe >out\session_marker_test.log 2>&1 || (type out\session_marker_test.log & exit /b 1)
out\session_marker_test.exe
