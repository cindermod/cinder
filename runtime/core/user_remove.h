#pragma once
// "Remove" on a user plugin's page: its file, folder or zip moves out of the plugins folder. Nothing is ever deleted.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <filesystem>
#include <functional>
#include <string>

namespace user_remove {
namespace fs = std::filesystem;

// What to look at when something can't be moved. Only on Windows does a program that has it open stand in the way: its text
// is the one given here.
inline const char* stuck([[maybe_unused]] const char* windows) {
#ifdef _WIN32
    return windows;
#else
    return "Check the permissions of Cinder's folder. If userplugins is a link, it has to stay on the same disk.";
#endif
}

// item: its name in userplugins, in UTF-8. True: it is in userplugins-removed now, where it gets a number if the name is taken.
// A link is moved itself, never what it leads to. Another drive or a program that has a file open: false, and all stays.
// went: where it is now.
inline bool move_away(const fs::path& cinder, const std::string& item, fs::path* went = nullptr, const std::function<bool()>& before_folder = {}) {
    if (cinder.empty() || item.empty() || item == "." || item == ".." || item.find_first_of("/\\:") != std::string::npos || item.find('\0') != std::string::npos) return false;
    const fs::path name{std::u8string(item.begin(), item.end())};
    const fs::path from = cinder / "userplugins" / name, to = cinder / "userplugins-removed";
    std::error_code ec;
    const auto kind = fs::symlink_status(from, ec);
    if (ec || !fs::exists(kind)) return false;
    fs::create_directories(to, ec);
    if (ec) return false;
    for (int i = 1; i < 1000; i++) {
        fs::path as = name;
        if (i > 1) as = name.stem(), as += " (" + std::to_string(i) + ")", as += name.extension();
        std::error_code there, moved;
        if (fs::symlink_status(to / as, there).type() != fs::file_type::not_found) continue;
        if (fs::is_directory(kind) && before_folder && !before_folder()) return false;
        fs::rename(from, to / as, moved);
        if (!moved && went) *went = to / as;
        return !moved;
    }
    return false;
}

}  // namespace user_remove
