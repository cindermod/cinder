@echo off
rem Builds test\qjs_smoke.exe against the QuickJS objects build.cmd made (out\qjs) and runs it:
rem every built plugin is loaded in Cinder's real JS engine. Run build.cmd first.
setlocal
cd /d "%~dp0.."
if not exist out\qjs\quickjs.obj (echo run build.cmd first & exit /b 2)
python tools\qjs_stamp.py current out\qjs --ext .obj || exit /b 2
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
cl /nologo /O1 /MT /EHsc /std:c++20 /W0 /I. /Ithird_party\quickjs test\qjs_smoke.cpp out\qjs\quickjs.obj out\qjs\libregexp.obj out\qjs\libunicode.obj out\qjs\dtoa.obj /Fo:out\qjs_smoke.obj /Fe:out\qjs_smoke.exe >out\qjs_smoke.log 2>&1 || (type out\qjs_smoke.log & exit /b 1)
out\qjs_smoke.exe .
