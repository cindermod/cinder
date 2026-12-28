#pragma once
// "Remove" on a user plugin's page: its file, folder or zip moves out of the plugins folder. Nothing is ever deleted.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <filesystem>
#include <string>

namespace user_remove {
namespace fs = std::filesystem;

// item: its name in userplugins, in UTF-8. True: it is in userplugins-removed now, where it gets a number if the name is taken.
// A link is moved itself, never what it leads to. Another drive or a program that has a file open: false, and all stays.
inline bool move_away(const fs::path& cinder, const std::string& item) {
    if (cinder.empty() || item.empty() || item == "." || item == ".." || item.find_first_of("/\\:") != std::string::npos || item.find('\0') != std::string::npos) return false;
    const fs::path name{std::u8string(item.begin(), item.end())};
    const fs::path from = cinder / "userplugins" / name, to = cinder / "userplugins-removed";
    std::error_code ec;
    if (!fs::exists(fs::symlink_status(from, ec))) return false;
    fs::create_directories(to, ec);
    for (int i = 1; i < 1000; i++) {
        fs::path as = name;
        if (i > 1) as = name.stem(), as += " (" + std::to_string(i) + ")", as += name.extension();
        std::error_code there, moved;
        if (fs::symlink_status(to / as, there).type() != fs::file_type::not_found) continue;
        fs::rename(from, to / as, moved);
        return !moved;
    }
    return false;
}

}  // namespace user_remove
