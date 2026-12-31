@echo off
rem Uses the same QuickJS objects as the runtime. Run build.cmd first.
setlocal
cd /d "%~dp0.."
if not exist out\qjs\quickjs.obj (echo run build.cmd first & exit /b 2)
python tools\qjs_stamp.py current out\qjs --ext .obj || exit /b 2
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\quickjs test\js_timezone_test.cpp out\qjs\quickjs.obj out\qjs\libregexp.obj out\qjs\libunicode.obj out\qjs\dtoa.obj advapi32.lib /Fo:out\js_timezone_test.obj /Fe:out\js_timezone_test.exe >out\js_timezone_test.log 2>&1 || (type out\js_timezone_test.log & exit /b 1)
out\js_timezone_test.exe
