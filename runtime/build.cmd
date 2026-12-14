@echo off
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
cd /d "%~dp0"
if not exist out mkdir out
set MH=third_party\minhook
cl /nologo /O2 /MT /EHsc /std:c++20 /LD /I%MH%\include /Ithird_party\json vpcore.cpp msglog.cpp settings.cpp settings_ui.cpp plugins.cpp probe.cpp prehook.cpp render.cpp %MH%\src\buffer.c %MH%\src\hook.c %MH%\src\trampoline.c %MH%\src\hde\hde64.c /Fe:out\vpcore.dll /Fo:out\ /link shell32.lib ole32.lib || exit /b 1
echo built out\vpcore.dll
