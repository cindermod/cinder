@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
cd /d "%~dp0"
set RT=..\..\..
cl /nologo /O2 /MT /EHsc /std:c++20 /I%RT% /I%RT%\third_party\json logger_test.cpp ..\logger.cpp ..\index.cpp %RT%\core\settings.cpp %RT%\core\plugins.cpp /Fe:logger_test.exe /Fo:%TEMP%\ || exit /b 1
echo built
