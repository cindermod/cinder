@echo off
rem Builds and runs test\inline_images_test.cpp (pictures' places, core\inline_icons.cpp). MSVC.
setlocal
cd /d "%~dp0.."
call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>&1 || exit /b 1
if not exist out mkdir out
cl /nologo /O1 /MT /EHsc /std:c++20 /I. /Ithird_party\minhook\include /Ithird_party\json /DNOMINMAX %CINDER_TEST_INCLUDE% /DCINDER_IMAGE_TEST_CLOCK=TestClock /FItest\inline_images_test_clock.h test\inline_images_test.cpp core\inline_icons.cpp ui\page_picture.cpp /Fo:out\ /Fe:out\inline_images_test.exe >out\inline_images_test.log 2>&1 || (type out\inline_images_test.log & exit /b 1)
out\inline_images_test.exe
