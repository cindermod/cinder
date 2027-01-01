@echo off
rem Builds and runs test\first_events_win_test.cpp with the objects build.cmd made (out\obj, out\qjs), all but the
rem JavaScript in them. Run build.cmd first. It writes into out\first_events_win_test.
setlocal
cd /d "%~dp0.."
if not exist out\obj\objs.rsp (echo run build.cmd first & exit /b 2)
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
set O=out\first_events_win_test
if not exist %O% mkdir %O%
findstr /v /c:"js_bundle.obj" out\obj\objs.rsp >%O%\objs.rsp || exit /b 1
set QJ=out\qjs\quickjs.obj out\qjs\libregexp.obj out\qjs\libunicode.obj out\qjs\dtoa.obj
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\first_events_win_test.cpp @%O%\objs.rsp %QJ% /Fo:%O%\ /Fe:%O%.exe /link shell32.lib ole32.lib user32.lib winhttp.lib windowscodecs.lib >%O%\build.log 2>&1 || (type %O%\build.log & exit /b 1)
%O%.exe middle %O% || exit /b 1
%O%.exe flood %O%
