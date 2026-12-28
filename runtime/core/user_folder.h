#pragma once
// What is in the user plugins folder: the main files of the plugins, and the zips. core/user_plugins.h takes it from there.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <filesystem>
#include <string>
#include <vector>
#include "core/log.h"
#include "core/user_plugins.h"
#include "core/user_zips.h"

namespace userplugins {

struct Folder {
    bool listed = true;                // false: not all of it could be looked at, so nothing in it is taken for gone
    int left_out = 0;                  // plugins with a name that can't be used
    std::vector<std::string> files;    // "<folder>/name.tsx", "<folder>/name/index.tsx"
    std::vector<std::string> zips;     // "name.zip"
};

// name: dir in UTF-8, for the paths in files.
inline Folder look_into(const std::filesystem::path& dir, const std::string& name_of_dir) {
    namespace fs = std::filesystem;
    Folder out;
    std::error_code ec;
    if (!fs::exists(dir, ec) && !ec) return out;
    ec.clear();
    fs::directory_iterator it(dir, ec), end;
    for (; !ec && it != end; it.increment(ec)) try {
        std::error_code ec2;
        const fs::path& p = it->path();
        const auto kind = it->status(ec2).type();
        // A link that leads nowhere is no plugin, and the others go on without it: one to a folder that was moved, or the
        // ".#name.tsx" that Emacs makes beside a file while somebody types in it.
        if (kind == fs::file_type::not_found) continue;
        if (ec2) { out.listed = false; continue; }
        const auto u = p.filename().u8string();
        const std::string name(u.begin(), u.end());
        const bool folder_of_one = kind == fs::file_type::directory;
        std::string index;
        if (folder_of_one) {
            for (const char* e : kEndings) {
                const bool found = fs::exists(p / (std::string("index") + e), ec2);
                // An inaccessible entry may take precedence over a later one.
                if (ec2) { out.listed = false; break; }
                if (found) { index = std::string("/index") + e; break; }
            }
            if (index.empty()) continue;
        } else if (!plugin_file(name) && !zip_file(name)) continue;
        if (!good_name(name)) {
            out.left_out++;
            vp_log("js: a user plugin was left out, its file's name has a control character");
            continue;
        }
        if (!folder_of_one && zip_file(name)) out.zips.push_back(name);
        else out.files.push_back(name_of_dir + "/" + name + index);
    } catch (const std::exception&) {   // a name that can't be written as UTF-8 (never what(): it has the whole path)
        out.left_out++;
        out.listed = false;
        vp_log("js: a user plugin was left out");
    }
    if (ec) out.listed = false;
    return out;
}

}  // namespace userplugins
