@echo off
rem For GitHub's Windows on ARM machine (nightly.yml, before-release.yml), before patcher\requirements-test.txt is
rem installed. capstone has no ready wheel for Windows ARM64, so pip builds it from its source with CMake and NMake, and
rem they need the compiler's environment, which only vcvarsarm64.bat sets up. Python, capstone and every test stay
rem ARM64; the step after this one finds them installed.
setlocal
cd /d "%~dp0.."
set "VS="
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.ARM64 -property installationPath`) do set "VS=%%i"
if not defined VS (echo no Visual Studio with the ARM64 C++ tools& exit /b 1)
call "%VS%\VC\Auxiliary\Build\vcvarsarm64.bat" >nul || exit /b 1
where cl nmake || exit /b 1
python -m pip install --disable-pip-version-check -r patcher/requirements-test.txt || exit /b 1
python -c "import capstone, platform; print('capstone', capstone.__version__, 'on', platform.machine())" || exit /b 1
