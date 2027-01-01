@echo off
rem Builds and runs test\drawn_messages_test.cpp (core\drawn_messages.h: which messages were drawn last). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. test\drawn_messages_test.cpp /Fo:out\drawn_messages_test.obj /Fe:out\drawn_messages_test.exe >out\drawn_messages_test.log 2>&1 || (type out\drawn_messages_test.log & exit /b 1)
out\drawn_messages_test.exe
