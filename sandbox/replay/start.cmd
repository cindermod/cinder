@echo off
rem The one command for a run in the test VM. The results are in the folder "results" beside this file.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0replay\guest\start.ps1" -Kit "%~dp0."
exit /b %ERRORLEVEL%
