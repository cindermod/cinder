@echo off
rem Builds out\vpcore.dll from core\, ui\ and every plugins\<name>\ folder (tests excluded).
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
cd /d "%~dp0"
set MH=third_party\minhook
set CF=/nologo /O2 /MT /EHsc /std:c++20 /c /I. /I%MH%\include /Ithird_party\json
if exist out\obj rmdir /s /q out\obj
for %%d in (core ui) do call :compile %%d || exit /b 1
for /d %%p in (plugins\*) do call :compile %%p || exit /b 1
mkdir out\obj\minhook
cl %CF% %MH%\src\buffer.c %MH%\src\hook.c %MH%\src\trampoline.c %MH%\src\hde\hde64.c /Fo:out\obj\minhook\ >nul || exit /b 1
set OBJS=
for /r out\obj %%f in (*.obj) do call set OBJS=%%OBJS%% "%%f"
link /nologo /DLL /OUT:out\vpcore.dll %OBJS% shell32.lib ole32.lib >nul || exit /b 1
echo built out\vpcore.dll
exit /b 0

:compile
mkdir out\obj\%1
cl %CF% %1\*.cpp /Fo:out\obj\%1\ > out\obj\cl.log 2>&1 || (type out\obj\cl.log & exit /b 1)
findstr /c:"warning" out\obj\cl.log
exit /b 0
