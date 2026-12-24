@echo off
rem Builds and runs minhook_detours_test.exe: platform\win_arm64\minhook_detours.cpp (MinHook's API on
rem Detours). Needs: git submodule update --init (third_party\detours).
rem   minhook_detours_test.cmd          x64 (on this machine)
rem   minhook_detours_test.cmd arm64    ARM64 (the gate's ARM64 encoding): runs on an ARM64 machine;
rem                                     an x64 one only builds out\mhd-arm64\minhook_detours_test.exe
setlocal
rem (not for arm64: a real ARM64 machine is no virtual machine for tests)
if /i not "%~1"=="arm64" (call "%~dp0..\..\installer\tests\only_vm.cmd" || exit /b 2)
set VCB=C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build
set O=out\mhd& set VCV=vcvars64.bat& set RUN=1
if /i "%~1"=="arm64" (
  set O=out\mhd-arm64& set VCV=vcvarsamd64_arm64.bat& set RUN=0
  if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" (set VCV=vcvarsarm64.bat& set RUN=1)
)
if not exist "%VCB%\%VCV%" (echo %VCV% not found: the MSVC build tools for this target are missing, see docs\building.md & exit /b 1)
call "%VCB%\%VCV%" >nul 2>&1
where cl >nul 2>&1 || (echo %VCV% did not set up cl, see docs\building.md & exit /b 1)
cd /d "%~dp0"
set D=..\third_party\detours\src
if not exist %D%\detours.cpp (echo third_party\detours is missing: git submodule update --init & exit /b 1)
if not exist %O% mkdir %O%
cl /nologo /O2 /MT /EHsc /std:c++20 /W3 /I..\platform\win_arm64\include /I%D% /Fo:%O%\ /Fe:%O%\minhook_detours_test.exe ^
  minhook_detours_test.cpp ..\platform\win_arm64\minhook_detours.cpp ^
  %D%\detours.cpp %D%\modules.cpp %D%\disasm.cpp %D%\image.cpp %D%\creatwth.cpp ^
  %D%\disolx86.cpp %D%\disolx64.cpp %D%\disolia64.cpp %D%\disolarm.cpp %D%\disolarm64.cpp >%O%\cl.log 2>&1 || (type %O%\cl.log & exit /b 1)
if %RUN%==0 (echo built %O%\minhook_detours_test.exe: run it on an ARM64 machine & exit /b 0)
%O%\minhook_detours_test.exe
