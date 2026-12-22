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
    int parts = 0;   // (counted here: the rest of \\?\C:\ is a path with a root of its own)
    for (const auto& p : d) parts += !p.empty() && p != d.root_name() && p != d.root_directory();
#ifdef _WIN32
    // \\server\share and \\?\C:\ are roots as well: their first part still belongs to the root.
    if (d.root_name().native().starts_with(L"\\\\")) parts--;
#endif
    return parts > 0;
}

#ifdef _WIN32
// The folder CINDER_DATA_DIR names, made if missing, or empty when Cinder cannot keep its files there.
inline std::filesystem::path usable_data_dir(const std::filesystem::path& wanted) {
    namespace fs = std::filesystem;
    if (!safe_base(wanted)) return {};
    std::error_code ec;
    fs::create_directories(wanted, ec);
    if (!fs::is_directory(wanted, ec)) return {};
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
