@echo off
rem Uses the embedded plugin bundle and the objects from the x64 build.
setlocal
cd /d "%~dp0.." || exit /b 1
if not exist out\obj\objs.rsp (echo run build.cmd first & exit /b 2)
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
set "O=out\user_await_test"
if not exist "%O%" mkdir "%O%" || exit /b 1
set "QJ=out\qjs\quickjs.obj out\qjs\libregexp.obj out\qjs\libunicode.obj out\qjs\dtoa.obj"
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\user_await_test.cpp @out\obj\objs.rsp %QJ% /Fo:%O%\ /Fe:%O%.exe /link shell32.lib ole32.lib user32.lib winhttp.lib windowscodecs.lib >%O%\build.log 2>&1 || (type %O%\build.log & exit /b 1)
%O%.exe %O% >"%O%\result.log" || (type "%O%\result.log" & exit /b 1)
type "%O%\result.log"
findstr /L /X /C:"11/11 checks passed, user plugin await" "%O%\result.log" >nul || (echo Missing final await check & exit /b 1)
exit /b 0
