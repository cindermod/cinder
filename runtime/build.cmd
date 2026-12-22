@echo off
rem Builds out\vpcore.dll from core\, ui\ and every plugins\<name>\ folder (tests excluded).
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
cd /d "%~dp0"
set MH=third_party\minhook
set QJ=third_party\quickjs
set CF=/nologo /O2 /MT /EHsc /std:c++20 /c /I. /I%MH%\include /Ithird_party\json /I%QJ%
if exist out\obj rmdir /s /q out\obj
rem QuickJS (C) is compiled into out\qjs and reused while its stamp (tools\qjs_stamp.py: the
rem submodule commit, its sources, the compiler, the flags) still matches; else built again.
set QF=/nologo /O2 /MT /c /std:c11 /experimental:c11atomics /W0 /DWIN32_LEAN_AND_MEAN /D_WIN32_WINNT=0x0601
python tools\qjs_stamp.py check out\qjs --ext .obj --compiler cl --flags "%QF%"
if errorlevel 2 exit /b 1
if errorlevel 1 (
  mkdir out\qjs 2>nul
  cl %QF% %QJ%\quickjs.c %QJ%\libregexp.c %QJ%\libunicode.c %QJ%\dtoa.c /Fo:out\qjs\ >out\qjs.log 2>&1 || (type out\qjs.log & exit /b 1)
  python tools\qjs_stamp.py write out\qjs --ext .obj --compiler cl --flags "%QF%" || exit /b 1
)
rem The QuickJS commit, for core\js.cpp's log line and tools\release.py's check.
python tools\qjs_stamp.py header out\gen\qjs_commit.h --objects out\qjs --ext .obj || exit /b 1
if not exist tools\node_modules\esbuild (pushd tools & call npm install --silent & popd)
node tools\build_plugins.mjs || exit /b 1
python tools\embed_js.py || exit /b 1
for %%d in (core ui) do call :compile %%d || exit /b 1
for /d %%p in (plugins\*) do call :compile %%p || exit /b 1
mkdir out\obj\gen
cl %CF% out\gen\js_bundle.cpp /Fo:out\obj\gen\ >out\obj\cl.log 2>&1 || (type out\obj\cl.log & exit /b 1)
mkdir out\obj\minhook
cl %CF% %MH%\src\buffer.c %MH%\src\hook.c %MH%\src\trampoline.c %MH%\src\hde\hde64.c /Fo:out\obj\minhook\ >out\obj\minhook.log 2>&1 || (type out\obj\minhook.log & exit /b 1)
set OBJS=
for /r out\obj %%f in (*.obj) do call set OBJS=%%OBJS%% "%%f"
set OBJS=%OBJS% out\qjs\quickjs.obj out\qjs\libregexp.obj out\qjs\libunicode.obj out\qjs\dtoa.obj
link /nologo /DLL /MAP:out\vpcore.map /OUT:out\vpcore.dll %OBJS% shell32.lib ole32.lib user32.lib winhttp.lib windowscodecs.lib >out\link.log 2>&1 || (type out\link.log & exit /b 1)
echo built out\vpcore.dll
exit /b 0

:compile
if not exist %1\*.cpp exit /b 0
mkdir out\obj\%1
cl %CF% %1\*.cpp /Fo:out\obj\%1\ > out\obj\cl.log 2>&1 || (type out\obj\cl.log & exit /b 1)
findstr /c:"warning" out\obj\cl.log
exit /b 0
