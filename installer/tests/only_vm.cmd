@echo off
rem For the tests here, which delete what they made: 0 on GitHub's own runners, and in a virtual machine made for this whose
rem user is called "cinder". Anything else is refused, whatever is set there. The same rule as launcher/tests/only_vm.py.
if /i "%GITHUB_ACTIONS%"=="true" if /i "%RUNNER_ENVIRONMENT%"=="github-hosted" if /i "%USERNAME%"=="runneradmin" exit /b 0
if /i not "%USERNAME%"=="cinder" goto refused
powershell -NoProfile -Command "if ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine') { exit 1 }"
if not errorlevel 1 exit /b 0
:refused
echo refused: only on GitHub Actions, or in a virtual machine for tests with the user "cinder"
exit /b 2
