@echo off
rem Builds and runs test\symbols_reloc_test.cpp (core\symbols.cpp's head check on a data symbol with pointers the
rem loader moved, in this test's own exe). MSVC, x64.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /W4 /I. /Ithird_party\json /Ithird_party\minhook\include test\symbols_reloc_test.cpp core\symbols.cpp /Fo:out\ /Fe:out\symbols_reloc_test.exe >out\symbols_reloc_test.log 2>&1 || (type out\symbols_reloc_test.log & exit /b 1)
out\symbols_reloc_test.exe
