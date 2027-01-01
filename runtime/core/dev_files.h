#pragma once
// Development mode: what Cinder writes for the editor of somebody who makes a plugin. The types of everything a plugin can
// import go to Cinder/plugin-types, beside the user plugins folder, and a tsconfig.json that points at them into that folder
// and into each plugin's own. No Phoenix and no JS in here: test/dev_files_test.cpp runs it.
#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "core/json_get.h"
#include "core/user_plugins.h"

namespace dev_files {
namespace fs = std::filesystem;

// The switch and a settings refresh can report the same transition on different threads.
class EditorMode {
    std::atomic<bool> enabled{false};
public:
    bool prepare(bool on) { return enabled.exchange(on) != on && on; }
};

struct File { std::string path, text; };   // path: "@utils/types.d.ts"
using Write = std::function<bool(const fs::path&, const std::string&)>;

inline fs::path from_utf8(const std::string& s) { return fs::path(std::u8string(s.begin(), s.end())); }
inline bool read(const fs::path& p, std::string& out) {
    std::error_code ec;
    if (!fs::is_regular_file(p, ec)) return false;
    std::ifstream f(p, std::ios::binary);
    out.assign(std::istreambuf_iterator<char>(f), {});
    return !f.bad();
}

// The first line of a file that Cinder may write again: the checksum of the rest. After any change it doesn't fit any more,
// and the file is the user's.
inline std::string sign(const std::string& text, const std::string& comment = "// ") {
    return comment + "Written by Cinder (" + userplugins::sha256(text).substr(0, 16) + "). If you change this file, Cinder leaves it alone.\n" + text;
}
inline bool still_ours(const std::string& file, const std::string& comment = "// ") {
    const size_t end = file.find('\n');
    return end != std::string::npos && file == sign(file.substr(end + 1), comment);
}

inline std::string replaced(std::string s, const std::string& from, const std::string& to) {
    for (size_t at = 0; (at = s.find(from, at)) != std::string::npos; at += to.size()) s.replace(at, from.size(), to);
    return s;
}
// tsconfig.json of the user plugins folder -> the one in a plugin's own folder: one folder deeper, with everything in it, and
// a library is a file beside the plugin's (core/user_plugins.h library()).
inline std::string for_folder(std::string s) {
    s = replaced(std::move(s), "\"../plugin-types/", "\"../../plugin-types/");
    for (const char* e : {"ts", "tsx", "js", "jsx"}) s = replaced(std::move(s), std::string("\"*.") + e + "\"", std::string("\"**/*.") + e + "\"");
    s = replaced(std::move(s), "It is for the plugins that are a single file in this folder.", "It is for the plugin in this folder.");
    return replaced(std::move(s), "\"paths\": {", "\"paths\": {\n            \"*\": [\"./*\"],");
}

// Writes it when it isn't there (unless renew) or still is what Cinder wrote.
inline bool put(const fs::path& p, const std::string& text, const Write& write, bool renew) {
    std::string now;
    std::error_code ec;
    if (!fs::exists(fs::symlink_status(p, ec))) return renew || write(p, sign(text));
    if (!read(p, now) || !still_ours(now) || now == sign(text)) return true;
    return write(p, sign(text));
}

inline bool relative_name(const std::string& s) {
    if (s.empty() || s[0] == '/' || s.find("..") != std::string::npos) return false;
    for (const char c : s) if (!(isalnum((unsigned char)c) || strchr("@/_-.", c))) return false;
    return true;
}

// A name from files.json, which anybody can have changed: a types file in the folder and nothing else.
inline bool types_name(const std::string& s) { return s.size() >= 6 && s.ends_with(".d.ts") && relative_name(s); }

inline bool header_name(const std::string& s) {
    return s.starts_with("native/") && (s.ends_with(".h") || s.ends_with(".hpp")) && relative_name(s);
}

// New Plugin can be the first editor action. Supply missing definitions without refreshing
// other projects, replacing definitions or removing old modules. Record only the files we add.
inline bool supply_types(const fs::path& cinder, const std::vector<File>& types, const Write& write) {
    if (cinder.empty() || types.empty()) return false;
    const auto dir = cinder / "plugin-types";
    std::error_code ec;
    auto ensure = [&](const fs::path& path) {
        return fs::create_directory(path, ec) || fs::symlink_status(path, ec).type() == fs::file_type::directory;
    };
    if (!ensure(dir)) return false;
    const auto manifest = dir / "files.json";
    const auto status = fs::symlink_status(manifest, ec).type();
    nlohmann::json names = nlohmann::json::array();
    if (status != fs::file_type::not_found) {
        std::string text;
        if (status != fs::file_type::regular || !read(manifest, text)) return false;
        names = json_file(text);
        if (!names.is_array()) return false;
    }
    const auto before = names.size();
    bool ok = true;
    for (const File& f : types) {
        if (!types_name(f.path) && !header_name(f.path)) continue;
        const auto relative = from_utf8(f.path);
        auto parent = dir;
        for (const auto& part : relative.parent_path()) {
            parent /= part;
            if (!ensure(parent)) { ok = false; break; }
        }
        if (!ok) break;
        const auto to = parent / relative.filename();
        const auto kind = fs::symlink_status(to, ec).type();
        if (kind == fs::file_type::regular) continue;
        if (kind != fs::file_type::not_found || !write(to, f.text)) { ok = false; break; }
        if (std::find(names.begin(), names.end(), f.path) == names.end()) names.push_back(f.path);
    }
    if (names.size() != before && !write(manifest, names.dump(1) + char(10))) return false;
    return ok;
}

// The types, into Cinder/plugin-types. files.json there: which ones Cinder wrote, so that those of a module that is gone go too.
inline bool write_types(const fs::path& cinder, const std::vector<File>& types, const Write& write) {
    // Refresh only files that Cinder supplied. An author may already have a
    // declaration with the same name when Development mode first comes on.
    if (!supply_types(cinder, types, write)) return false;
    const auto dir = cinder / "plugin-types";
    const auto manifest = dir / "files.json";
    std::string text;
    std::error_code ec;
    if (fs::symlink_status(manifest, ec).type() == fs::file_type::not_found) return true;
    if (!read(manifest, text)) return false;
    const auto was = json_file(text);
    if (!was.is_array()) return false;
    bool ok = true;
    nlohmann::json names = nlohmann::json::array();
    for (const File& f : types) {
        if (!types_name(f.path) && !header_name(f.path)) continue;
        if (std::find(was.begin(), was.end(), f.path) == was.end()) continue;
        names.push_back(f.path);
        const auto to = dir / from_utf8(f.path);
        std::string now;
        if (!read(to, now)) { ok = false; continue; }
        if (now != f.text) ok = write(to, f.text) && ok;
    }
    for (const auto& n : was) {
        if (!n.is_string() || !types_name(n.get<std::string>()) || std::find(names.begin(), names.end(), n) != names.end()) continue;
        const auto relative = from_utf8(n.get<std::string>());
        auto parent = dir;
        bool inside = true;
        for (const auto& part : relative.parent_path()) {
            parent /= part;
            if (fs::symlink_status(parent, ec).type() != fs::file_type::directory) { inside = false; break; }
        }
        const auto path = parent / relative.filename();
        if (inside && fs::symlink_status(path, ec).type() == fs::file_type::regular) fs::remove(path, ec);
    }
    if (was != names) ok = write(manifest, names.dump(1) + "\n") && ok;
    return ok;
}

// The folders in the user plugins folder that are a plugin. Not a link: what it leads to is somewhere else, where
// "../../plugin-types" means nothing.
inline std::vector<fs::path> plugin_folders(const fs::path& plugins) {
    std::vector<fs::path> out;
    std::error_code ec;
    fs::directory_iterator it(plugins, ec), end;
    for (; !ec && it != end; it.increment(ec)) {
        std::error_code ec2;
        if (fs::symlink_status(it->path(), ec2).type() != fs::file_type::directory) continue;
        for (const char* e : userplugins::kEndings)
            if (fs::is_regular_file(it->path() / (std::string("index") + e), ec2)) { out.push_back(it->path()); break; }
    }
    return out;
}

// On Windows the compiler check uses vcvars64.bat. Only give the editor
// an actual compiler from that installation, never the setup script.
inline fs::path editor_compiler(const fs::path& tool) {
    if (!tool.is_absolute()) return {};
    std::error_code ec;
#ifdef _WIN32
    const auto build = tool.parent_path();
    const auto file = build / "Microsoft.VCToolsVersion.default.txt";
    if (fs::file_size(file, ec) > 128 || ec) return {};
    std::string version;
    if (!(std::ifstream(file) >> version) || version.empty() || version.find_first_not_of("0123456789.") != std::string::npos ||
        version.front() == '.' || version.back() == '.' || version.find("..") != std::string::npos) return {};
    const auto path = build.parent_path().parent_path() / "Tools" / "MSVC" / version / "bin" / "Hostx64" / "x64" / "cl.exe";
#else
    const auto& path = tool;
#endif
    return fs::is_regular_file(path, ec) ? path : fs::path{};
}

// VS Code reads the first file, clangd the second. up: from the folder to plugin-types.
inline std::string cpp_properties(const std::string& up, const fs::path& compiler = {}) {
    std::string paths = "\"${workspaceFolder}/" + up + "plugin-types/native\"";
#ifdef __linux__
    paths += ", \"${workspaceFolder}/" + up + "plugin-types/native/linux\"";
#endif
    const auto file = compiler.generic_u8string();
    const auto exe = file.empty() ? "" : "        \"compilerPath\": " + nlohmann::json(std::string(file.begin(), file.end())).dump() + ",\n";
    return "{\n    \"version\": 4,\n    \"configurations\": [{\n        \"name\": \"Cinder\",\n        \"includePath\": [" + paths + "],\n" + exe + "        \"cppStandard\": \"c++20\"\n    }]\n}\n";
}
inline std::string compile_flags(const std::string& up) {
    std::string s = "-xc++\n-std=c++20\n-I" + up + "plugin-types/native\n";
#ifdef __linux__
    s += "-I" + up + "plugin-types/native/linux\n";
#endif
    return s;
}
inline bool has_cpp(const fs::path& folder) {
    std::error_code ec;
    if (fs::symlink_status(folder, ec).type() != fs::file_type::directory) return false;
    size_t seen = 0;
    for (fs::recursive_directory_iterator it(folder, ec), end; !ec && it != end && ++seen <= 5000; it.increment(ec)) {
        const auto kind = it->symlink_status(ec).type();
        if (ec) return false;
        if (kind == fs::file_type::directory) {
            const auto name = it->path().filename().u8string();
            if (it.depth() >= 8 || name.empty() || name.front() == '.' || name == u8"node_modules") it.disable_recursion_pending();
            continue;
        }
        if (kind != fs::file_type::regular) { it.disable_recursion_pending(); continue; }
        auto e = it->path().extension().u8string();
        for (auto& ch : e) if (ch >= 'A' && ch <= 'Z') ch += 32;
        if (e == u8".cpp" || e == u8".cc" || e == u8".cxx") return true;
    }
    return false;
}
inline bool put_cpp(const fs::path& folder, const std::string& up, const Write& write, bool renew, const fs::path& compiler = {}) {
    std::error_code ec;
    const fs::path code = folder / ".vscode", flags = folder / "compile_flags.txt";
    if (!renew && !fs::exists(fs::symlink_status(code, ec))) fs::create_directory(code, ec);
    bool ok = true;
    if (fs::symlink_status(code, ec).type() == fs::file_type::directory) {
        const auto config = code / "c_cpp_properties.json";
        const auto kind = fs::symlink_status(config, ec).type();
        // Renewal at startup can precede the compiler check. Keep its path
        // until there is another checked one to write.
        std::string before;
        const bool keep = compiler.empty() && kind == fs::file_type::regular && read(config, before) &&
                          before.find("\"compilerPath\"") != std::string::npos;
        if (!keep && (kind == fs::file_type::not_found || kind == fs::file_type::regular))
            ok = put(config, cpp_properties(up, compiler), write, renew);
    }
    // (it can't have a comment that says whose it is, so one that is there stays as it is)
    if (!renew && !fs::exists(fs::symlink_status(flags, ec))) ok = write(flags, compile_flags(up)) && ok;
    return ok;
}

// Enabling native code or adding C++ can happen after New Plugin. Only
// fill in missing headers and editor files for folders that now need them.
inline bool supply_cpp(const fs::path& cinder, const std::vector<File>& headers, const Write& write, const fs::path& compiler) {
    std::error_code ec;
    const auto plugins = cinder / "userplugins";
    if (cinder.empty() || fs::symlink_status(plugins, ec).type() != fs::file_type::directory) return false;
    auto folders = plugin_folders(plugins);
    std::erase_if(folders, [](const fs::path& p) { return !has_cpp(p); });
    if (folders.empty()) return true;
    if (!supply_types(cinder, headers, write)) return false;
    bool ok = put_cpp(plugins, "../", write, false, compiler);
    for (const auto& p : folders) ok = put_cpp(p, "../../", write, false, compiler) && ok;
    return ok;
}

// Only called with Development mode on. Restore the root config even on an upgrade from
// a version that only wrote it on Open Plugins Folder. Leave deliberately removed project
// files alone on a normal restart. Switching the mode back on asks for a full setup.
inline bool write_all(const fs::path& cinder, const std::vector<File>& types, const std::string& tsconfig, const Write& write, bool startup, const fs::path& compiler = {}) {
    std::error_code ec;
    if (cinder.empty()) return false;
    const bool renew = startup && fs::is_directory(cinder / "plugin-types", ec);
    const fs::path plugins = cinder / "userplugins";
    fs::create_directories(plugins, ec);
    if (ec) return false;
    bool ok = write_types(cinder, types, write);
    ok = put(plugins / "tsconfig.json", tsconfig, write, false) && ok;
    const bool cpp = std::any_of(types.begin(), types.end(), [](const File& f) { return f.path == "native/core/plugins.h"; });   // (not where plugins can't have C++)
    bool some = false;
    for (const fs::path& p : plugin_folders(plugins)) {
        ok = put(p / "tsconfig.json", for_folder(tsconfig), write, renew) && ok;
        if (!cpp || !has_cpp(p)) continue;
        some = true;
        ok = put_cpp(p, "../../", write, renew, compiler) && ok;
    }
    if (some) ok = put_cpp(plugins, "../", write, renew, compiler) && ok;
    return ok;
}

// A plugin to begin with: userplugins/MyPlugin/index.tsx, or MyPlugin2 and so on. Its name, or "".
inline std::string new_plugin(const fs::path& cinder, const std::string& source, const std::string& tsconfig, const Write& write) {
    const fs::path plugins = cinder / "userplugins";
    std::error_code ec;
    if (cinder.empty()) return "";
    fs::create_directories(plugins, ec);
    for (int i = 1; i < 100; i++) {
        const std::string name = "MyPlugin" + (i > 1 ? std::to_string(i) : "");
        bool taken = false;
        for (const char* e : {".tsx", ".ts", ".jsx", ".js", ".zip"}) taken = taken || fs::exists(plugins / (name + e), ec);
        if (taken || !fs::create_directory(plugins / name, ec)) continue;   // (there already)
        // The watcher sees an index file as a new plugin. Publish it last.
        if (!write(plugins / name / "tsconfig.json", sign(for_folder(tsconfig)))) return "";
        if (!write(plugins / name / "index.tsx", replaced(source, "NEW_PLUGIN", name))) return "";
        return name;
    }
    return "";
}

}  // namespace dev_files
