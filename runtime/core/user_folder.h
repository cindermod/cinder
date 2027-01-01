#pragma once
// What is in the user plugins folder: the main files of the plugins, and the zips. core/user_plugins.h takes it from there.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <filesystem>
#include <functional>
#include <set>
#include <string>
#include <system_error>
#include <vector>
#include "core/log.h"
#include "core/user_plugins.h"
#include "core/user_zips.h"

namespace userplugins {

struct Folder {
    bool listed = true;                // false: not all of it could be looked at, so nothing in it is taken for gone
    std::vector<std::string> unseen;   // names that say nothing now (Disk::unseen): the others go on without them
    std::vector<Broken> away, shut;    // ... for their cards: links to what isn't there; to themselves, and what nobody may look into
    int left_out = 0;                  // plugins with a name that can't be used
    std::vector<std::string> files;    // "<folder>/name.tsx", "<folder>/name/index.tsx"
    std::set<std::string> parts;       // "name/index.tsx" of those folders that have only other files of a plugin of Cinder's
    std::vector<std::string> zips;     // "name.zip"
};

// A link that leads to itself. Windows has an error of its own for it, which std::errc doesn't know.
inline bool leads_to_itself(const std::error_code& ec) {
#ifdef _WIN32
    if (ec == std::error_code(1921, std::system_category())) return true;   // ERROR_CANT_RESOLVE_FILENAME
#endif
    return ec == std::errc::too_many_symbolic_link_levels;
}

// Whether there is code of the user's in this folder or in one of its own, not too deep and not in what npm puts there.
inline bool has_code(const std::filesystem::path& dir) {
    namespace fs = std::filesystem;
    std::error_code ec;
    int left = 2000;
    for (fs::recursive_directory_iterator it(dir, ec), end; !ec && it != end && left-- > 0; it.increment(ec)) {
        std::error_code ec2;
        const auto u = it->path().filename().u8string();
        const std::string name(u.begin(), u.end());
        if (it->is_directory(ec2)) {
            if (name == "node_modules" || name[0] == '.' || it.depth() > 4) it.disable_recursion_pending();
        } else if (plugin_file(name) && it->is_regular_file(ec2)) return true;
    }
    return false;
}

// name: dir in UTF-8, for the paths in files. ours: Cinder's plugin whose folder has this name, or null (core/plugin_sources.h).
inline Folder look_into(const std::filesystem::path& dir, const std::string& name_of_dir, const std::function<const Ours*(const std::string&)>& ours = nullptr) {
    namespace fs = std::filesystem;
    Folder out;
    std::error_code ec;
    if (!fs::exists(dir, ec) && !ec) return out;
    ec.clear();
    fs::directory_iterator it(dir, ec), end;
    for (; !ec && it != end; it.increment(ec)) try {
        std::error_code ec2;
        const fs::path& p = it->path();
        const auto u = p.filename().u8string();
        const std::string name(u.begin(), u.end());
        auto unseen = [&](std::vector<Broken>* say, const char* why) {
            out.unseen.push_back(name);
            if (say && name[0] != '.' && name != "node_modules" && good_name(name))
                say->push_back({name, (zip_file(name) ? name.substr(0, name.size() - 4) : name) + "/", why, false});
            if (zip_file(name)) out.unseen.push_back(name.substr(0, name.size() - 4));   // (what its plugin's key starts with)
        };
        const auto kind = it->status(ec2).type();
        // A link that leads nowhere, or to itself, or to where nobody may look: a folder that was moved, a disk that isn't
        // there now, or the ".#name.tsx" that Emacs makes beside a file while somebody types in it.
        if (kind == fs::file_type::not_found || ec2) {
            std::error_code ec3;
            const bool gone = kind == fs::file_type::not_found, round = leads_to_itself(ec2);
            if (it->is_symlink(ec3))
                unseen(gone ? &out.away : &out.shut, round ? "This link leads to itself. Make it again with the full path of the folder or file." :
                       gone ? "This link leads to something that isn't there. If that is on another disk, connect it and restart Discord." :
                       "Cinder can't get to what this link leads to. Check the permissions there.");
            else if (ec2) out.listed = false;   // (else it went away just now)
            continue;
        }
        const bool folder_of_one = kind == fs::file_type::directory;
        std::string index;
        if (folder_of_one) {
            for (const char* e : kEndings) {
                const bool found = fs::exists(p / (std::string("index") + e), ec2);
                if (leads_to_itself(ec2)) continue;   // (a link to itself is as good as none)
                // An inaccessible entry may take precedence over a later one.
                if (ec2) { unseen(&out.shut, "Cinder can't look into this folder. Check its permissions."); break; }
                if (found) { index = std::string("/index") + e; break; }
            }
            if (index.empty()) {   // single files for one of Cinder's: its index file is Cinder's
                if (!good_name(name) || name[0] == '.' || (!out.unseen.empty() && out.unseen.back() == name) || !ours) continue;
                const Ours* theirs = ours(name);
                if (!theirs || !has_code(p)) continue;
                for (const char* e : kEndings) if (index.empty() && theirs->files.count(std::string("index") + e)) index = std::string("/index") + e;
                if (index.empty()) continue;
                out.parts.insert(name + index);
            }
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
