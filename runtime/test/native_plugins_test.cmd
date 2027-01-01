@echo off
rem Builds and runs test\native_plugins_test.cpp (core\native_plugins.cpp), once for each start of Discord it is about. MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W3 /I. /Ithird_party\json test\native_plugins_test.cpp core\native_plugins.cpp core\user_native.cpp core\run_tool.cpp core\plugins.cpp core\zip_read.cpp /Fo:out\ /Fe:out\native_plugins_test.exe /link shell32.lib ole32.lib advapi32.lib >out\native_plugins_test.log 2>&1 || (type out\native_plugins_test.log & exit /b 1)
set "NEW=out\native_plugins_%RANDOM%%RANDOM%"
mkdir "%NEW%" || exit /b 1
rem run ends as usual, crash doesn't: the start after it leaves the plugin out (cut).
rem Leave the loop before returning an error. cmd /c can otherwise report success after exit /b inside for.
set "checked=0"
for %%T in (1 off unused safe run link crash cut) do (
    out\native_plugins_test.exe "%CD%\%NEW%" %%T > "%NEW%\%%T.log" || (
        type "%NEW%\%%T.log"
        echo in the start "%%T"
        goto fail
    )
    type "%NEW%\%%T.log"
    if not "%%T"=="crash" (
        findstr /L /X /C:"ok   a look at the files while Discord closes" "%NEW%\%%T.log" >nul || (
            echo Missing exit check in the start "%%T"
            goto fail
        )
        set /a "checked+=1" >nul
    )
)
if not "%checked%"=="7" exit /b 1
echo %checked%/7 checks passed, exit marker on every normal start
exit /b 0
:fail
exit /b 1
