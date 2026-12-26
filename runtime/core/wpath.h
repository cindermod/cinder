#pragma once
// A std::wstring path as the standard file streams take it: unchanged on Windows; on Linux UTF-8
// with "\\" (from code joining Windows paths) as "/". There the way back is cinder_wide(path.native()): path.wstring() and
// path(std::wstring) throw for every letter outside ASCII in a release, whose compiler is g++ 11 (test/wide_paths_test.mjs).
#include <string>
#ifdef _WIN32
inline const std::wstring& wpath(const std::wstring& p) { return p; }
#else
#include <windows.h>
inline std::string wpath(const std::wstring& p) {
    std::string s = cinder_utf8(p);
    for (char& c : s) if (c == '\\') c = '/';
    return s;
}
#endif
