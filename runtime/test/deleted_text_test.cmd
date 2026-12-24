@echo off
rem Builds and runs test\deleted_text_test.cpp (MessageLogger's marks in a message's text, painted and copied). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out\deleted_text_test mkdir out\deleted_text_test
cl /nologo /O1 /MT /EHsc /std:c++20 /utf-8 /DNOMINMAX /I. /Ithird_party\json /Ithird_party\minhook\include test\deleted_text_test.cpp plugins\messageLogger\logger.cpp core\deferred.cpp /Fo:out\deleted_text_test\ /Fe:out\deleted_text_test.exe >out\deleted_text_test.log 2>&1 || (type out\deleted_text_test.log & exit /b 1)
out\deleted_text_test.exe
