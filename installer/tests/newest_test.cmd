@echo off
rem Builds and runs newest_test.cpp (Windows, Visual Studio's C++ tools). Nothing is installed or downloaded.
rem "newest_test.cmd net" only asks GitHub what an installer that has just been opened would ask.
setlocal
call "%~dp0only_vm.cmd" || exit /b 2
rem A new folder for this run alone (mkdir fails when there is one). Only what this script put there is deleted.
set TRY=0
:pick
set /a TRY+=1
if %TRY% GTR 20 (echo could not make a folder in "%TEMP%" & exit /b 2)
set "OUT=%TEMP%\cinder-newest-test-%RANDOM%%RANDOM%%RANDOM%"
mkdir "%OUT%" 2>nul || goto pick
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do call "%%i\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d "%~dp0"
cl /nologo /W3 /MT /EHsc /std:c++20 /DUNICODE /D_UNICODE newest_test.cpp /Fe"%OUT%\newest_test.exe" /Fo"%OUT%\newest_test.obj"
if errorlevel 1 (set RC=1) else (
  "%OUT%\newest_test.exe" %1
  call set RC=%%ERRORLEVEL%%
)
del /q "%OUT%\newest_test.exe" "%OUT%\newest_test.obj" 2>nul
rmdir "%OUT%"
exit /b %RC%
