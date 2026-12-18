// The few Win32 calls logger_test.cpp makes, for building it on Linux (logger_test.sh).
#include <chrono>
#include <cstdio>
#include <string>
#include <thread>
#include <unistd.h>
static std::string utf8(const wchar_t* w) { std::string s; while (*w) s += (char)*w++; return s; }   // ASCII names only
FILE* _wfopen(const wchar_t* path, const wchar_t* mode) { return fopen(utf8(path).c_str(), utf8(mode).c_str()); }
void Sleep(unsigned ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
int DeleteFileW(const wchar_t* path) { return unlink(utf8(path).c_str()) == 0; }
