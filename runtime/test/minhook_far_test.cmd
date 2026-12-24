@echo off
rem Builds minhook_far_test.exe for ARM64 (platform\win_arm64\minhook_detours.cpp's far patch) and
rem runs it on an ARM64 machine; an x64 one only builds out\mhf-arm64\minhook_far_test.exe.
rem Needs: git submodule update --init (third_party\detours).
setlocal
set VCB=C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build
set O=out\mhf-arm64& set VCV=vcvarsamd64_arm64.bat& set RUN=0
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" (set VCV=vcvarsarm64.bat& set RUN=1)
if not exist "%VCB%\%VCV%" (echo %VCV% not found: the MSVC build tools for ARM64 are missing, see docs\building.md & exit /b 1)
call "%VCB%\%VCV%" >nul 2>&1
where cl >nul 2>&1 || (echo %VCV% did not set up cl, see docs\building.md & exit /b 1)
cd /d "%~dp0"
set D=..\third_party\detours\src
if not exist %D%\detours.cpp (echo third_party\detours is missing: git submodule update --init & exit /b 1)
if not exist %O% mkdir %O%
cl /nologo /O2 /MT /EHsc /std:c++20 /W3 /I..\platform\win_arm64\include /I%D% /Fo:%O%\ /Fe:%O%\minhook_far_test.exe ^
  minhook_far_test.cpp ..\platform\win_arm64\minhook_detours.cpp ^
  %D%\detours.cpp %D%\modules.cpp %D%\disasm.cpp %D%\image.cpp %D%\creatwth.cpp ^
  %D%\disolx86.cpp %D%\disolx64.cpp %D%\disolia64.cpp %D%\disolarm.cpp %D%\disolarm64.cpp >%O%\cl.log 2>&1 || (type %O%\cl.log & exit /b 1)
if %RUN%==0 (echo built %O%\minhook_far_test.exe: run it on an ARM64 machine & exit /b 0)
%O%\minhook_far_test.exe
