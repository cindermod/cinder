#pragma once
// Which folder CINDER_DATA_DIR may name on Windows (platform_win.cpp; tested by test/data_dir_test.cpp).
#include <windows.h>
#include <filesystem>
#include <string>

namespace plat {

// The folder, made if missing, or empty when Cinder cannot keep its files there. Only an absolute path
// counts: a relative one would mean another folder once Discord changes its working directory.
inline std::filesystem::path usable_data_dir(const std::filesystem::path& wanted) {
    namespace fs = std::filesystem;
    if (!wanted.is_absolute()) return {};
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

}  // namespace plat
