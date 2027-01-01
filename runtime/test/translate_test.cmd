@echo off
rem Builds test\translate_test.exe against the QuickJS objects build.cmd made (out\qjs) and runs it:
rem every plugin as one of the user's own, translated by Cinder. Run build.cmd first.
setlocal
cd /d "%~dp0.."
if not exist out\qjs\quickjs.obj (echo run build.cmd first & exit /b 2)
python tools\qjs_stamp.py current out\qjs --ext .obj || exit /b 2
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out\translate_test mkdir out\translate_test
cl /nologo /O1 /MT /EHsc /std:c++20 /W0 /I. /Ithird_party\quickjs /Ithird_party\json test\translate_test.cpp core\zip_read.cpp out\gen\js_bundle.cpp out\qjs\quickjs.obj out\qjs\libregexp.obj out\qjs\libunicode.obj out\qjs\dtoa.obj /Fo:out\translate_test\ /Fe:out\translate_test.exe >out\translate_test.log 2>&1 || (type out\translate_test.log & exit /b 1)
out\translate_test.exe .
