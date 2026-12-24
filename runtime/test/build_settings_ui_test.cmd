@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1
cd /d "%~dp0"
cl /nologo /O2 /MT /EHsc /std:c++20 /I.. /I..\third_party\json settings_ui_test.cpp ..\ui\settings_ui.cpp ..\core\settings.cpp ..\core\plugins.cpp ..\core\platform_win.cpp ole32.lib /Fe:settings_ui_test.exe || exit /b 1
echo built
