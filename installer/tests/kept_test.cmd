@echo off
rem Builds and runs kept_test.cpp (Windows, Visual Studio's C++ tools). Nothing is installed or uninstalled.
rem It only makes a few empty folders in a temp folder and removes them again.
setlocal
call "%~dp0only_vm.cmd" || exit /b 2
rem A new folder for this run alone (mkdir fails when there is one). Only what this script put there is deleted.
set TRY=0
:pick
set /a TRY+=1
if %TRY% GTR 20 (echo could not make a folder in "%TEMP%" & exit /b 2)
set "OUT=%TEMP%\cinder-kept-test-%RANDOM%%RANDOM%%RANDOM%"
mkdir "%OUT%" 2>nul || goto pick
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do call "%%i\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d "%~dp0"
cl /nologo /W3 /MT /EHsc /std:c++20 /DUNICODE /D_UNICODE kept_test.cpp /Fe"%OUT%\kept_test.exe" /Fo"%OUT%\kept_test.obj"
if errorlevel 1 (set RC=1) else (
  "%OUT%\kept_test.exe" %1
  call set RC=%%ERRORLEVEL%%
)
del /q "%OUT%\kept_test.exe" "%OUT%\kept_test.obj" 2>nul
rmdir "%OUT%"
exit /b %RC%
