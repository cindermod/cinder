@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
cd /d "%~dp0"
cl /nologo /O2 /MT /EHsc /std:c++20 /I..\third_party\json msglog_test.cpp ..\msglog.cpp ..\settings.cpp ..\plugins.cpp /Fe:msglog_test.exe || exit /b 1
echo built
