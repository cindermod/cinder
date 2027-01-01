#pragma once
// What is in the user plugins folder: the main files of the plugins, and the zips. core/user_plugins.h takes it from there.
// No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <algorithm>
#include <cstring>
#include <filesystem>
#include <functional>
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
    std::vector<std::string> zips;     // "name.zip"
};

// A link that leads to itself. Windows has an error of its own for it, which std::errc doesn't know.
inline bool leads_to_itself(const std::error_code& ec) {
#ifdef _WIN32
    if (ec == std::error_code(1921, std::system_category())) return true;   // ERROR_CANT_RESOLVE_FILENAME
#endif
    return ec == std::errc::too_many_symbolic_link_levels;
}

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

// Reads a file of the folder for collect(). dir: the user plugins folder.
// A plugin can write anything as a file's name. (A pipe somebody made there would hold up the start for good.)
inline bool read_from(const std::filesystem::path& dir, const std::string& name_of_dir, const std::string& path, const std::function<bool(const std::filesystem::path&, std::string&)>& read, std::string& out) {
    namespace fs = std::filesystem;
    try {
        auto from_utf8 = [](const std::string& s) { return fs::path(std::u8string(s.begin(), s.end())); };
        const bool text = text_file(path);
        const fs::path file = from_utf8(text ? path.substr(0, path.size() - strlen(kText)) : path);
        std::error_code ec;
        if (!fs::is_regular_file(file, ec)) return false;
        // The text can be anything, so a link must not lead it out of the plugin's own folder: somebody else's repository can
        // have one to a file of this computer. (The plugin's whole folder can be a link, as people do who work on one.)
        if (text) {
            if (path.compare(0, name_of_dir.size() + 1, name_of_dir + "/") != 0) return false;
            const std::string rest = path.substr(name_of_dir.size() + 1);
            const fs::path own = fs::canonical(dir / from_utf8(rest.substr(0, rest.find('/'))), ec);
            if (ec) return false;
            const fs::path real = fs::canonical(file, ec);
            if (ec || std::mismatch(own.begin(), own.end(), real.begin(), real.end()).first != own.end()) return false;
            if (fs::file_size(file, ec) > kMaxBytes || ec) return false;
        }
        return read(file, out);
    } catch (const std::exception&) { return false; }
}

}  // namespace userplugins
