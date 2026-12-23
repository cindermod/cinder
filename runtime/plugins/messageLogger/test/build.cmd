@echo off
if /i "%~1"=="run" (call "%~dp0..\..\..\..\installer\tests\only_vm.cmd" || exit /b 2)
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
cd /d "%~dp0"
set RT=..\..\..
cl /nologo /O2 /MT /EHsc /std:c++20 /I%RT% /I%RT%\third_party\json logger_test.cpp ..\logger.cpp %RT%\core\settings.cpp %RT%\core\plugins.cpp %RT%\core\deferred.cpp %RT%\core\platform_win.cpp user32.lib shell32.lib ole32.lib /Fe:logger_test.exe /Fo:%TEMP%\ || exit /b 1
echo built
rem "build.cmd run" runs it too. It deletes msglog_test.jsonl and settings_test.json in this folder first: only in a virtual machine for tests.
if /i "%~1"=="run" logger_test.exe
