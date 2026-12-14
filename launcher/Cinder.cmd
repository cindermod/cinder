@echo off
rem Start Discord Phoenix with Cinder (patches after Discord updates, then starts it).
rem Runs the launcher with pythonw so no console stays open. Arguments are passed through.
rem Log: %LOCALAPPDATA%\Cinder\launcher.log
where pythonw >nul 2>nul && (start "" pythonw "%~dp0cinder.py" %*) || (start "" pyw -3 "%~dp0cinder.py" %*)
