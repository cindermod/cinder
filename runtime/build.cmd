@echo off
rem Builds out\cindercore.dll from core\, ui\ and every plugins\<name>\ folder (tests excluded).
rem   build.cmd           x64, hooks through MinHook (third_party\minhook)
rem   build.cmd arm64     Windows on ARM64: out\arm64\cindercore.dll, hooks through Microsoft Detours
rem                       behind MinHook's API (platform\win_arm64). Needs the Visual Studio
rem                       component "MSVC Build Tools for ARM64/ARM64EC (Latest)"
rem                       (Microsoft.VisualStudio.Component.VC.Tools.ARM64); see docs\building.md.
rem   build.cmd x64-detours   x64 with the ARM64 build's hook layer: out\x64-detours\cindercore.dll, to
rem                       check that layer builds and links on an x64 machine (not shipped).
rem   build.cmd probes    x64 with the research probes (core\probe.cpp): out\probes\cindercore.dll. Never shipped:
rem                       installer\build.py and tools\release.py refuse it.
rem   ... dev             (after the target, or alone for x64) keeps the objects and compiles only
rem                       files whose source or headers changed; without it every file is compiled
rem                       (releases), in parallel (tools\cl_build.py)
rem   CINDER_JOBS=N       number of parallel cl processes (default: cores, capped by free memory)
setlocal
set "VC=C:\Program Files\Microsoft Visual Studio\18\Community\VC"
if exist "%VC%\Auxiliary\Build\vcvarsall.bat" goto studio_known
rem another edition, or only the Build Tools
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if exist "%VSWHERE%" for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VC=%%i\VC"
:studio_known
set TARGET=x64
set DEVARG=
:args
if "%~1"=="" goto args_done
if /i "%~1"=="dev" (set DEVARG=1) else (set TARGET=%~1)
rem /1 keeps the name of this file in place, for the cd to its folder below: a plain shift moves it too
shift /1
goto args
:args_done
rem the name the launcher and the entry loader know: patcher\buildinfo.py RUNTIME_DLL
set DLL=cindercore.dll
set O=out& set HOOKS=minhook& set VCV=vcvars64.bat& set MACHINE=x64& set DEFS=
if /i "%TARGET%"=="x64" goto target_ok
if /i "%TARGET%"=="probes" (set O=out\probes& set DEFS= /DCINDER_PROBES& goto target_ok)
set O=out\x64-detours& set HOOKS=detours
if /i "%TARGET%"=="x64-detours" goto target_ok
set O=out\arm64& set MACHINE=ARM64
rem an ARM64 machine builds natively, an x64 one cross-compiles
set VCV=vcvarsamd64_arm64.bat
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set VCV=vcvarsarm64.bat
if /i "%TARGET%"=="arm64" goto target_ok
echo usage: build.cmd [x64^|arm64^|x64-detours^|probes] [dev]
exit /b 2
:target_ok
rem CINDER_MSVC_ARM64: an ARM64 MSVC folder outside Visual Studio (bin\Hostx64\arm64, lib\arm64, of
rem the same MSVC version as the installed x64 tools), used with vcvars64's headers and SDK.
if /i "%MACHINE%"=="ARM64" if defined CINDER_MSVC_ARM64 if /i not "%PROCESSOR_ARCHITECTURE%"=="ARM64" goto own_arm64
if not exist "%VC%\Auxiliary\Build\%VCV%" goto no_tools
call "%VC%\Auxiliary\Build\%VCV%" >nul 2>&1
goto tools_set
:own_arm64
rem Paths are only used quoted, outside ( ) blocks: "Program Files (x86)", spaces and & stay intact.
set "MISSING="
for %%i in ("%CINDER_MSVC_ARM64%") do set "OWN=%%~fi"
if "%OWN:~-1%"=="\" set "OWN=%OWN:~0,-1%"
for %%t in (cl.exe link.exe lib.exe) do if not exist "%OWN%\bin\Hostx64\arm64\%%t" set "MISSING=bin\Hostx64\arm64\%%t"
if not exist "%OWN%\lib\arm64\libcmt.lib" set "MISSING=lib\arm64\libcmt.lib"
if defined MISSING goto own_incomplete
if not exist "%VC%\Auxiliary\Build\vcvars64.bat" goto no_tools
call "%VC%\Auxiliary\Build\vcvars64.bat" >nul 2>&1
if errorlevel 1 goto vcvars_failed
if not defined WindowsSdkDir goto vcvars_failed
if not exist "%WindowsSdkDir%Lib\%WindowsSDKLibVersion%um\arm64\kernel32.lib" goto no_sdk_arm64
if not exist "%WindowsSdkDir%Lib\%WindowsSDKLibVersion%ucrt\arm64\libucrt.lib" goto no_sdk_arm64
set "PATH=%OWN%\bin\Hostx64\arm64;%PATH%"
set "LIB=%OWN%\lib\arm64;%WindowsSdkDir%Lib\%WindowsSDKLibVersion%ucrt\arm64;%WindowsSdkDir%Lib\%WindowsSDKLibVersion%um\arm64"
set "LIBPATH=%OWN%\lib\arm64"
set "VCToolsInstallDir=%OWN%\"
rem cl, link and lib must now come from that folder, not from another toolset on PATH
for %%t in (cl.exe link.exe lib.exe) do if /i not "%%~$PATH:t"=="%OWN%\bin\Hostx64\arm64\%%t" set "MISSING=%%t (found elsewhere on PATH)"
if defined MISSING goto own_incomplete
:tools_set
where cl >nul 2>&1 || goto no_tools
rem the banner names the target arch as a word in every language, not always after " for "
cl 2>&1 | findstr /i /r /c:"\<%MACHINE%\>" >nul
if errorlevel 1 goto no_tools
if /i "%MACHINE%"=="ARM64" if not exist "%VCToolsInstallDir%lib\arm64\libcmt.lib" goto no_tools
cd /d "%~dp0"
set MH=third_party\minhook
set DT=third_party\detours\src
set QJ=third_party\quickjs
if %HOOKS%==minhook (set HI=/I%MH%\include) else (set HI=/Iplatform\win_arm64\include /I%DT%)
if %HOOKS%==detours if not exist %DT%\detours.cpp (echo third_party\detours is missing: git submodule update --init & exit /b 1)
set CF=/nologo /O2 /MT /EHsc /std:c++20 /c /I. %HI% /Ithird_party\json /I%QJ%%DEFS%
set DEV=
if defined DEVARG (set DEV=--dev) else if exist %O%\obj rmdir /s /q %O%\obj
rem QuickJS (C) is compiled into %O%\qjs and reused while its stamp (tools\qjs_stamp.py: the
rem submodule commit, its sources, the compiler, the flags) still matches; else built again.
set QF=/nologo /O2 /MT /c /std:c11 /experimental:c11atomics /W0 /DWIN32_LEAN_AND_MEAN /D_WIN32_WINNT=0x0601
rem Windows ARM64: __FILE__ (QuickJS's asserts) without this folder's path, so the DLL holds no
rem build path. No trailing backslash: the flags are passed on quoted (cl_build.py, qjs_stamp.py);
rem outside a ( ) block, so a ")" in the folder's path stays intact.
if /i not "%MACHINE%"=="ARM64" goto trim_done
set "CF=%CF% /d1trimfile:%CD%"
set "QF=%QF% /d1trimfile:%CD%"
:trim_done
python tools\qjs_stamp.py check %O%\qjs --ext .obj --compiler cl --flags "%QF%"
if errorlevel 2 exit /b 1
if errorlevel 1 (
  mkdir %O%\qjs 2>nul
  cl %QF% %QJ%\quickjs.c %QJ%\libregexp.c %QJ%\libunicode.c %QJ%\dtoa.c /Fo:%O%\qjs\ >%O%\qjs.log 2>&1 || (type %O%\qjs.log & exit /b 1)
  python tools\qjs_stamp.py write %O%\qjs --ext .obj --compiler cl --flags "%QF%" || exit /b 1
)
rem The QuickJS commit, for core\js.cpp's log line and tools\release.py's check.
python tools\qjs_stamp.py header out\gen\qjs_commit.h --objects %O%\qjs --ext .obj || exit /b 1
set NEEDNPM=
for %%m in (esbuild sucrase fflate) do if not exist tools\node_modules\%%m set NEEDNPM=1
if defined NEEDNPM (pushd tools & call npm install --silent & popd)
node tools\build_plugins.mjs || exit /b 1
python tools\embed_js.py || exit /b 1
if %HOOKS%==minhook (
  set HS=%MH%\src\buffer.c %MH%\src\hook.c %MH%\src\trampoline.c %MH%\src\hde\hde64.c
) else (
  set HS=platform\win_arm64\minhook_detours.cpp %DT%\detours.cpp %DT%\modules.cpp %DT%\disasm.cpp %DT%\image.cpp %DT%\creatwth.cpp %DT%\disolx86.cpp %DT%\disolx64.cpp %DT%\disolia64.cpp %DT%\disolarm.cpp %DT%\disolarm64.cpp
)
rem Windows ARM64's ported Phoenix hooks (compiled with the rest) and their call thunks
rem (armasm64: no inline assembly there). The thunks' object stays out of %O%\obj, which
rem cl_build.py keeps to its own objects.
set AOBJ=
if /i "%MACHINE%"=="ARM64" (
  set HS=%HS% platform\win_arm64\abi_arm64.cpp platform\win_arm64\gateway_arm64.cpp platform\win_arm64\http_arm64.cpp platform\win_arm64\rest_arm64.cpp platform\win_arm64\settings_entry_arm64.cpp
  mkdir %O%\asm 2>nul
  armasm64 -nologo platform\win_arm64\abi_arm64.asm -o %O%\asm\abi_arm64.obj >%O%\asm.log 2>&1 || (type %O%\asm.log & exit /b 1)
  set AOBJ= %O%\asm\abi_arm64.obj
)
python tools\cl_build.py %DEV% --obj %O%\obj --rsp %O%\obj\objs.rsp --flags "%CF%" core\*.cpp ui\*.cpp plugins\*\*.cpp out\gen\js_bundle.cpp %HS% || exit /b 1
set OBJS=%O%\qjs\quickjs.obj %O%\qjs\libregexp.obj %O%\qjs\libunicode.obj %O%\qjs\dtoa.obj%AOBJ%
rem x64 links as before (no /MACHINE); ARM64 says so, to fail early on a stray x64 object
set LM=
if not %MACHINE%==x64 set LM= /MACHINE:%MACHINE%
link /nologo /DLL%LM% /MAP:%O%\vpcore.map /OUT:%O%\%DLL% @%O%\obj\objs.rsp %OBJS% shell32.lib ole32.lib user32.lib winhttp.lib windowscodecs.lib >%O%\link.log 2>&1 || (type %O%\link.log & exit /b 1)
echo built %O%\%DLL%
exit /b 0

:own_incomplete
echo CINDER_MSVC_ARM64 is not a complete ARM64 MSVC folder: no %MISSING%
echo   "%OWN%"
exit /b 1
:vcvars_failed
echo vcvars64.bat failed, so the headers and Windows SDK for CINDER_MSVC_ARM64 are not set up:
echo   "%VC%\Auxiliary\Build\vcvars64.bat"
exit /b 1
:no_sdk_arm64
echo The Windows SDK has no ARM64 libraries (um\arm64\kernel32.lib, ucrt\arm64\libucrt.lib):
echo   "%WindowsSdkDir%Lib\%WindowsSDKLibVersion%"
exit /b 1

:no_tools
echo The MSVC %MACHINE% build tools were not found (%VCV%).
if /i "%MACHINE%"=="ARM64" echo Install the Visual Studio component "MSVC Build Tools for ARM64/ARM64EC (Latest)" (Microsoft.VisualStudio.Component.VC.Tools.ARM64), e.g. in an admin terminal: "C:\Program Files (x86)\Microsoft Visual Studio\Installer\setup.exe" modify --installPath "C:\Program Files\Microsoft Visual Studio\18\Community" --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --quiet --norestart
exit /b 1
