// Included before a source file by a native test that runs on Linux, to test the file's Windows side:
// what it does without __linux__ (channelclick_native_test.sh, overrideforumdefaults_native_test.sh).
#pragma once
#undef __linux__
#define WINDOWS_GATE 1
