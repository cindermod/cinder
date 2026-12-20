@echo off
rem Builds and runs minhook_detours_test.exe: platform\win_arm64\minhook_detours.cpp (MinHook's API on
rem Detours) for this host's arch. Needs: git submodule update --init (third_party\detours).
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
cd /d "%~dp0"
set D=..\third_party\detours\src
if not exist %D%\detours.cpp (echo third_party\detours is missing: git submodule update --init & exit /b 1)
if not exist out\mhd mkdir out\mhd
cl /nologo /O2 /MT /EHsc /std:c++20 /W3 /I..\platform\win_arm64\include /I%D% /Fo:out\mhd\ /Fe:out\mhd\minhook_detours_test.exe ^
  minhook_detours_test.cpp ..\platform\win_arm64\minhook_detours.cpp ^
  %D%\detours.cpp %D%\modules.cpp %D%\disasm.cpp %D%\image.cpp %D%\creatwth.cpp ^
  %D%\disolx86.cpp %D%\disolx64.cpp %D%\disolia64.cpp %D%\disolarm.cpp %D%\disolarm64.cpp >out\mhd\cl.log 2>&1 || (type out\mhd\cl.log & exit /b 1)
out\mhd\minhook_detours_test.exe
