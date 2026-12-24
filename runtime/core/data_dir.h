#pragma once
// Which folder may be Cinder's own (platform_win.cpp, platform_linux.cpp; test/data_dir_test.cpp).
#include <filesystem>
#include <string>
#ifdef _WIN32
#include <windows.h>
#endif

namespace plat {

// A full path below a drive, a share or "/", and none of these itself. Everything Cinder writes or
// deletes is named from this folder: from an empty one that is the root of the drive, and from a
// relative one another folder each time Discord changes its working directory.
inline bool safe_base(const std::filesystem::path& dir) {
    const std::filesystem::path d = dir.lexically_normal();
    if (!d.is_absolute()) return false;
    int parts = 0;   // below the root name: "C:", "\\\\server" or "\\\\?"
    std::filesystem::path first;
    for (const auto& p : d) {
        if (p.empty() || p == d.root_name() || p == d.root_directory()) continue;
        if (!parts++) first = p;
    }
#ifdef _WIN32
    // Of \\server\share, \\?\C:\ and \\?\UNC\server\share the first parts still belong to the root.
    const std::wstring name = d.root_name().native(), next = first.native();
    if (name == L"\\\\?") {
        if (_wcsicmp(next.c_str(), L"UNC") == 0) parts -= 3;
        else if (next.size() == 2 && next[1] == L':') parts -= 1;
        else return false;   // volumes by number, devices
    } else if (name.size() != 2 || name[1] != L':') {
        if (!name.starts_with(L"\\\\") || name == L"\\\\.") return false;
        parts -= 1;
    }
#endif
    return parts > 0;
}

// The same for where the folder really is, all links followed: one of them may lead to a root, and ".." behind a link
// leaves another folder than its spelling says.
inline bool safe_target(const std::filesystem::path& real) {
#ifdef _WIN32
    // A disk without a letter: \\?\GLOBALROOT\Device\HarddiskVolume5\folder.
    const std::wstring disk = L"\\\\?\\GLOBALROOT\\Device\\";
    if (const std::wstring& s = real.native(); s.starts_with(disk)) {
        const size_t slash = s.find(L'\\', disk.size());
        return slash != s.npos && slash + 1 < s.size();
    }
#endif
    return safe_base(real);
}
// For a folder that is there. False too when nobody can say where it is.
inline bool safe_resolved(const std::filesystem::path& dir) {
    std::error_code ec;
    const std::filesystem::path real = std::filesystem::canonical(dir, ec);
    return !ec && safe_target(real);
}

#ifdef _WIN32
// CINDER_DATA_DIR as it is now, or empty. A copy: what _wgetenv points to is gone once somebody changes the variable.
inline std::wstring data_dir_setting() {
    std::wstring s(260, L'\0');
    for (;;) {
        const DWORD n = GetEnvironmentVariableW(L"CINDER_DATA_DIR", s.data(), (DWORD)s.size());
        const bool fits = n < s.size();
        s.resize(n);
        if (fits) return s;
    }
}

// The normal folder, made if missing, or empty when there is something else at that place, such as a file.
inline std::filesystem::path normal_data_dir(const std::filesystem::path& dir) {
    if (!safe_base(dir)) return {};
    CreateDirectoryW(dir.c_str(), nullptr);
    std::error_code ec;
    return std::filesystem::is_directory(dir, ec) && safe_resolved(dir) ? dir : std::filesystem::path();
}

// The folder CINDER_DATA_DIR names, made if missing, or empty when Cinder cannot keep its files there.
inline std::filesystem::path usable_data_dir(const std::filesystem::path& wanted) {
    namespace fs = std::filesystem;
    if (!safe_base(wanted)) return {};
    std::error_code ec;
    fs::create_directories(wanted, ec);
    if (!fs::is_directory(wanted, ec) || !safe_resolved(wanted)) return {};   // (before anything is written there)
    // Read-only media and folders of other accounts are only told apart by writing. Windows deletes
    // the file as it is closed.
    fs::path probe = wanted / (L".cinder-write-test-" + std::to_wstring(GetCurrentProcessId()) + L"-" + std::to_wstring(GetCurrentThreadId()));
    HANDLE h = CreateFileW(probe.c_str(), GENERIC_WRITE | DELETE, 0, nullptr, CREATE_NEW,
                           FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    CloseHandle(h);
    return wanted;
}
#endif

}  // namespace plat
