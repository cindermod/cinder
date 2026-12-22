@echo off
rem Builds and runs phoenix_test.cpp (Windows, Visual Studio's C++ tools). Nothing is installed.
setlocal
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -property installationPath`) do call "%%i\VC\Auxiliary\Build\vcvars64.bat" >nul
set OUT=%TEMP%\cinder-installer-test
if not exist "%OUT%" mkdir "%OUT%"
cd /d "%~dp0"
cl /nologo /MT /EHsc /std:c++20 /DUNICODE /D_UNICODE phoenix_test.cpp /Fe"%OUT%\phoenix_test.exe" /Fo"%OUT%\phoenix_test.obj" || exit /b 1
"%OUT%\phoenix_test.exe"
set RC=%ERRORLEVEL%
rmdir /s /q "%OUT%"
exit /b %RC%
