#pragma once
// A folder inside Cinder's data folder, spelled for the system: the Open ... Folder buttons hand it to
// Explorer or xdg-open. Cinder's own file calls take both separators on Linux (platform/linux/win32.cpp
// upath), but xdg-open does not: "<data>\themes" is one name there, of a file that doesn't exist.
#include <string>

#ifdef _WIN32
constexpr wchar_t kPathSep = L'\\';
#else
constexpr wchar_t kPathSep = L'/';
#endif

inline std::wstring data_folder(const std::wstring& data, const wchar_t* name) { return data + kPathSep + name; }
