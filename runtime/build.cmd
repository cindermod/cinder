@echo off
rem Builds out\vpcore.dll from core\, ui\ and every plugins\<name>\ folder (tests excluded).
rem   build.cmd           x64, hooks through MinHook (third_party\minhook)
rem   build.cmd arm64     Windows on ARM64: out\arm64\vpcore.dll, hooks through Microsoft Detours
rem                       behind MinHook's API (platform\win_arm64). Needs the Visual Studio
rem                       component "MSVC Build Tools for ARM64/ARM64EC (Latest)"
rem                       (Microsoft.VisualStudio.Component.VC.Tools.ARM64); see docs\building.md.
rem   build.cmd x64-detours   x64 with the ARM64 build's hook layer: out\x64-detours\vpcore.dll, to
rem                       check that layer builds and links on an x64 machine (not shipped).
setlocal
set VC=C:\Program Files\Microsoft Visual Studio\18\Community\VC
set TARGET=%~1
if "%TARGET%"=="" set TARGET=x64
set O=out& set HOOKS=minhook& set VCV=vcvars64.bat& set MACHINE=x64
if /i "%TARGET%"=="x64" goto target_ok
set O=out\x64-detours& set HOOKS=detours
if /i "%TARGET%"=="x64-detours" goto target_ok
set O=out\arm64& set MACHINE=ARM64
rem an ARM64 machine builds natively, an x64 one cross-compiles
set VCV=vcvarsamd64_arm64.bat
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set VCV=vcvarsarm64.bat
if /i "%TARGET%"=="arm64" goto target_ok
echo usage: build.cmd [x64^|arm64^|x64-detours]
exit /b 2
:target_ok
rem CINDER_MSVC_ARM64: an ARM64 MSVC folder outside Visual Studio (bin\Hostx64\arm64, lib\arm64, of
rem the same MSVC version as the installed x64 tools), used with vcvars64's headers and SDK.
if /i "%MACHINE%"=="ARM64" if defined CINDER_MSVC_ARM64 if /i not "%PROCESSOR_ARCHITECTURE%"=="ARM64" goto own_arm64
if not exist "%VC%\Auxiliary\Build\%VCV%" goto no_tools
call "%VC%\Auxiliary\Build\%VCV%" >nul 2>&1
goto tools_set
:own_arm64
if not exist "%CINDER_MSVC_ARM64%\bin\Hostx64\arm64\cl.exe" (echo CINDER_MSVC_ARM64=%CINDER_MSVC_ARM64% has no bin\Hostx64\arm64\cl.exe & exit /b 1)
if not exist "%VC%\Auxiliary\Build\vcvars64.bat" goto no_tools
call "%VC%\Auxiliary\Build\vcvars64.bat" >nul 2>&1
set "PATH=%CINDER_MSVC_ARM64%\bin\Hostx64\arm64;%PATH%"
set "LIB=%CINDER_MSVC_ARM64%\lib\arm64;%WindowsSdkDir%Lib\%WindowsSDKLibVersion%ucrt\arm64;%WindowsSdkDir%Lib\%WindowsSDKLibVersion%um\arm64"
set "LIBPATH=%CINDER_MSVC_ARM64%\lib\arm64"
set "VCToolsInstallDir=%CINDER_MSVC_ARM64%\"
:tools_set
where cl >nul 2>&1 || goto no_tools
cl 2>&1 | findstr /i /c:" for %MACHINE%" >nul
if errorlevel 1 goto no_tools
if /i "%MACHINE%"=="ARM64" if not exist "%VCToolsInstallDir%lib\arm64\libcmt.lib" goto no_tools
cd /d "%~dp0"
set MH=third_party\minhook
set DT=third_party\detours\src
set QJ=third_party\quickjs
if %HOOKS%==minhook (set HI=/I%MH%\include) else (set HI=/Iplatform\win_arm64\include /I%DT%)
if %HOOKS%==detours if not exist %DT%\detours.cpp (echo third_party\detours is missing: git submodule update --init & exit /b 1)
set CF=/nologo /O2 /MT /EHsc /std:c++20 /c /I. %HI% /Ithird_party\json /I%QJ%
if exist %O%\obj rmdir /s /q %O%\obj
rem QuickJS (C) is compiled once into %O%\qjs; delete that folder after updating the submodule.
if not exist %O%\qjs\quickjs.obj (
  mkdir %O%\qjs 2>nul
  cl /nologo /O2 /MT /c /std:c11 /experimental:c11atomics /W0 /DWIN32_LEAN_AND_MEAN /D_WIN32_WINNT=0x0601 %QJ%\quickjs.c %QJ%\libregexp.c %QJ%\libunicode.c %QJ%\dtoa.c /Fo:%O%\qjs\ >%O%\qjs.log 2>&1 || (type %O%\qjs.log & exit /b 1)
)
if not exist tools\node_modules\esbuild (pushd tools & call npm install --silent & popd)
node tools\build_plugins.mjs || exit /b 1
python tools\embed_js.py || exit /b 1
for %%d in (core ui) do call :compile %%d || exit /b 1
for /d %%p in (plugins\*) do call :compile %%p || exit /b 1
mkdir %O%\obj\gen
cl %CF% out\gen\js_bundle.cpp /Fo:%O%\obj\gen\ >%O%\obj\cl.log 2>&1 || (type %O%\obj\cl.log & exit /b 1)
mkdir %O%\obj\hooks
if %HOOKS%==minhook (
  cl %CF% %MH%\src\buffer.c %MH%\src\hook.c %MH%\src\trampoline.c %MH%\src\hde\hde64.c /Fo:%O%\obj\hooks\ >%O%\obj\hooks.log 2>&1 || (type %O%\obj\hooks.log & exit /b 1)
) else (
  cl %CF% platform\win_arm64\minhook_detours.cpp %DT%\detours.cpp %DT%\modules.cpp %DT%\disasm.cpp %DT%\image.cpp %DT%\creatwth.cpp %DT%\disolx86.cpp %DT%\disolx64.cpp %DT%\disolia64.cpp %DT%\disolarm.cpp %DT%\disolarm64.cpp /Fo:%O%\obj\hooks\ >%O%\obj\hooks.log 2>&1 || (type %O%\obj\hooks.log & exit /b 1)
)
set OBJS=
for /r %O%\obj %%f in (*.obj) do call set OBJS=%%OBJS%% "%%f"
for %%f in (%O%\qjs\*.obj) do call set OBJS=%%OBJS%% "%%f"
link /nologo /DLL /MACHINE:%MACHINE% /MAP:%O%\vpcore.map /OUT:%O%\vpcore.dll %OBJS% shell32.lib ole32.lib user32.lib winhttp.lib windowscodecs.lib >%O%\link.log 2>&1 || (type %O%\link.log & exit /b 1)
echo built %O%\vpcore.dll
exit /b 0

:no_tools
echo The MSVC %MACHINE% build tools were not found (%VCV%).
if /i "%MACHINE%"=="ARM64" echo Install the Visual Studio component "MSVC Build Tools for ARM64/ARM64EC (Latest)" (Microsoft.VisualStudio.Component.VC.Tools.ARM64), e.g. in an admin terminal: "C:\Program Files (x86)\Microsoft Visual Studio\Installer\setup.exe" modify --installPath "C:\Program Files\Microsoft Visual Studio\18\Community" --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --quiet --norestart
exit /b 1

:compile
if not exist %1\*.cpp exit /b 0
mkdir %O%\obj\%1
cl %CF% %1\*.cpp /Fo:%O%\obj\%1\ > %O%\obj\cl.log 2>&1 || (type %O%\obj\cl.log & exit /b 1)
findstr /c:"warning" %O%\obj\cl.log
exit /b 0
