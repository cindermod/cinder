#pragma once
// The TypeScript of Cinder's own plugins, packed by tools/embed_js.py: a folder in the user's plugins folder that has only some
// files of one of them gets the others from here (core/user_plugins.h collect()). A plugin is unpacked when somebody replaces
// it, and only that one. No Phoenix and no JS in here: test/plugin_sources_test.cpp runs it.
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include "core/js_bundle.h"
#include "core/log.h"
#include "core/user_plugins.h"
#include "core/zip_read.h"

namespace userplugins {

class PluginSources {
public:
    explicit PluginSources(const EmbeddedJs* files) {
        for (const EmbeddedJs* e = files; e->path; e++) {
            if (strncmp(e->path, "sources/", 8) != 0) continue;
            const std::string rest = e->path + 8;
            const size_t slash = rest.find('/');
            if (slash == std::string::npos || e->size < 4) continue;
            by_folder_[lower(rest.substr(0, slash))] = by_name_[rest.substr(slash + 1)] = all_.size();
            all_.push_back({e, rest.substr(0, slash), rest.substr(slash + 1), nullptr});
        }
    }
    // By the name of its folder, in any case: a disk of Windows or macOS makes no difference between them either. Null: none.
    const Ours* in(const std::string& folder) { return get(by_folder_, lower(folder)); }
    const Ours* named(const std::string& plugin) { return get(by_name_, plugin); }
    size_t size() const { return all_.size(); }

private:
    struct One { const EmbeddedJs* packed; std::string folder, name; std::unique_ptr<Ours> files; };
    static std::string lower(std::string s) {
        for (char& c : s) if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
        return s;
    }
    const Ours* get(const std::map<std::string, size_t>& by, const std::string& what) {
        const auto it = by.find(what);
        if (it == by.end()) return nullptr;
        One& one = all_[it->second];
        if (!one.files) {
            one.files = std::make_unique<Ours>();
            one.files->folder = one.folder, one.files->name = one.name;
            if (!unpack(*one.packed, one.files->files)) {
                one.files->files.clear();
                vp_log("plugins: the source of one of Cinder's plugins can't be unpacked");
            }
        }
        return one.files->files.empty() ? nullptr : one.files.get();
    }
    static bool unpack(const EmbeddedJs& e, std::map<std::string, std::string>& out) {
        const auto* b = (const unsigned char*)e.data;
        std::string text;
        if (!inflate(std::string(e.data + 4, e.size - 4), (size_t)b[0] | (size_t)b[1] << 8 | (size_t)b[2] << 16 | (size_t)b[3] << 24, text)) return false;
        size_t at = 0;
        auto part = [&](std::string& to) {   // "<length>:<text>"
            const size_t colon = text.find(':', at);
            if (colon == std::string::npos) return false;
            const size_t n = strtoul(text.c_str() + at, nullptr, 10);
            if (n > text.size() - colon - 1) return false;
            to = text.substr(colon + 1, n);
            at = colon + 1 + n;
            return true;
        };
        while (at < text.size()) {
            std::string name, source;
            if (!part(name) || !part(source)) return false;
            out.emplace(std::move(name), std::move(source));
        }
        return true;
    }
    std::vector<One> all_;
    std::map<std::string, size_t> by_folder_, by_name_;
};

}  // namespace userplugins
