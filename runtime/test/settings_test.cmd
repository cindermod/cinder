@echo off
rem Builds and runs test\settings_test.cpp on Windows, in a new folder under runtime\out that stays. MSVC.
rem   settings_test.cmd            (settings_test.sh has more: a full disk and a read-only folder)
setlocal
call "%~dp0..\..\installer\tests\only_vm.cmd" || exit /b 2
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /I. /Ithird_party\json /Ithird_party\minhook\include test\settings_test.cpp core\settings.cpp core\platform_win.cpp ^
    /Fo:out\ /Fe:out\settings_test.exe shell32.lib ole32.lib user32.lib advapi32.lib >out\settings_test.log 2>&1 || (type out\settings_test.log & exit /b 1)
set D=
for /f %%g in ('powershell -NoProfile -Command "[Guid]::NewGuid().ToString()"') do set D=out\settings-test-%%g
if not defined D exit /b 1
mkdir "%D%" || exit /b 1
for %%s in (snapshot broken notice restored) do out\settings_test.exe "%D%\persistent" %%s || exit /b 1
for %%s in (snapshot broken dismissed) do out\settings_test.exe "%D%\dismissed" %%s || exit /b 1
for %%s in (snapshot gone "gone again") do out\settings_test.exe "%D%\gone" %%s || exit /b 1
for %%s in ("no room" "no room again") do out\settings_test.exe "%D%\room" %%s || exit /b 1
out\settings_test.exe "%D%\held" held || exit /b 1
out\settings_test.exe "%D%\held-flush" "held flush" || exit /b 1
out\settings_test.exe "%D%\held-import" "held import" || exit /b 1
for %%s in (unsaved unsaved) do out\settings_test.exe "%D%\unsaved" %%s || exit /b 1
for %%s in (mixed missing linked hardlink collision stays unsafe guard odd) do out\settings_test.exe "%D%\%%s" %%s || exit /b 1
for %%s in (named "named again") do out\settings_test.exe "%D%\named" %%s || exit /b 1
for %%s in (truncated again) do out\settings_test.exe "%D%\recovery" %%s || exit /b 1
out\settings_test.exe "%D%\deep" deep || exit /b 1
for %%s in (backups restart) do out\settings_test.exe "%D%\backups" %%s || exit /b 1
out\settings_test.exe "%D%\basic" || exit /b 1
rem "Delete all data" goes by exact names: install.ps1 has to know every one that was really written here.
powershell -NoProfile -ExecutionPolicy Bypass -File ..\install\tests\test_uninstall_names.ps1 "%D%\recovery" "%D%\persistent" || exit /b 1
echo The names it wrote are in %D%
