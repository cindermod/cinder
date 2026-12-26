@echo off
rem Builds and runs test\user_native_test.cpp (core\user_native.cpp: user plugins with C++, with this computer's compiler). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\user_native_test.cpp core\user_native.cpp core\run_tool.cpp core\plugins.cpp /Fo:out\ /Fe:out\user_native_test.exe /link shell32.lib ole32.lib advapi32.lib >out\user_native_test.log 2>&1 || (type out\user_native_test.log & exit /b 1)
set "NEW=out\user_native_%RANDOM%%RANDOM%"
mkdir "%NEW%" || exit /b 1
out\user_native_test.exe . "%CD%\%NEW%"
