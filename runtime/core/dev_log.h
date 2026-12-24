#pragma once
// plugin-dev.log, next to cindercore.log: what a plugin logs and what goes wrong in it, in full, for whoever writes one. Only
// with CINDER_PLUGIN_DEV=1 or CINDER_JS_DIR, and never collected by anything: cindercore.log is the one that people share, and it
// has neither the text of an error nor what a plugin got from Discord (core/error_log.h). A new one at every start, for
// this user only (0600); a start without deletes it. `cinder-plugin dev` (tools/cinder-plugin.mjs) reads it as it grows: an
// entry is "<level> <text>", its other lines are indented. The file of a user plugin has its number, as in cindercore.log, and a
// "load" entry says which one that is.
// A place in a bundled plugin is given in its source: out/gen/plugins/<name>/index.js.map, which tools/build_plugins.mjs
// makes. No Phoenix and no JS in here: test/dev_log_test.cpp runs it.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <mutex>
#include <regex>
#include <string>
#include <vector>
#ifndef _WIN32
#include <fcntl.h>
#include <unistd.h>
#endif
#include "json.hpp"

// A source map: which line of which file a place in the bundle came from.
class SourceMap {
public:
    explicit SourceMap(const std::string& text) {
        const nlohmann::json j = nlohmann::json::parse(text, nullptr, false);
        if (!j.is_object() || !j.contains("sources") || !j["sources"].is_array() || !j.contains("mappings") || !j["mappings"].is_string()) return;
        for (const nlohmann::json& s : j["sources"]) {
            std::string file = s.is_string() ? s.get<std::string>() : std::string();
            while (file.rfind("../", 0) == 0) file.erase(0, 3);   // from out/gen/plugins/<name>/ to runtime/
            sources_.push_back(std::move(file));
        }
        long source = 0, line = 0, col = 0;
        lines_.emplace_back();
        const std::string& m = j["mappings"].get_ref<const std::string&>();
        for (size_t i = 0; i < m.size();) {
            if (m[i] == ';') { lines_.emplace_back(); col = 0; i++; continue; }
            if (m[i] == ',') { i++; continue; }
            long v[5] = {};
            int n = 0;
            for (; n < 5 && i < m.size() && m[i] != ',' && m[i] != ';'; n++) if (!number(m, i, v[n])) { lines_.clear(); return; }
            if (!n) { lines_.clear(); return; }
            col += v[0];
            if (n >= 4) source += v[1], line += v[2], lines_.back().push_back({col, source, line});
        }
    }
    // "plugins/x/index.tsx:12" for a place in the bundle (from 1), or "": it is in no source.
    std::string place(long line, long col) const {
        if (line < 1 || (size_t)line > lines_.size()) return {};
        const Part* best = nullptr;
        for (const Part& p : lines_[line - 1]) if (!best || p.col <= col - 1) best = &p;
        if (!best || best->source < 0 || (size_t)best->source >= sources_.size()) return {};
        return sources_[best->source] + ":" + std::to_string(best->line + 1);
    }

private:
    struct Part { long col, source, line; };
    static bool number(const std::string& m, size_t& i, long& out) {
        static const char kDigits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        unsigned long v = 0;
        for (int shift = 0; i < m.size() && shift < 31; shift += 5) {
            const char* p = m[i] ? strchr(kDigits, m[i]) : nullptr;
            if (!p) return false;
            i++;
            const unsigned long d = (unsigned long)(p - kDigits);
            v |= (d & 31) << shift;
            if (!(d & 32)) { out = v & 1 ? -(long)(v >> 1) : (long)(v >> 1); return true; }
        }
        return false;
    }
    std::vector<std::string> sources_;
    std::vector<std::vector<Part>> lines_;
};

class DevLog {
public:
    static constexpr size_t kMaxBytes = 4 << 20;

    // js_dir: CINDER_JS_DIR, for the source maps; may be empty.
    bool open(const std::filesystem::path& file, const std::filesystem::path& js_dir) {
        std::lock_guard<std::mutex> lk(mu_);
#ifndef _WIN32
        // A file of its own that takes the name of the last one: never written through a link, and a reader of the old one
        // can tell them apart.
        std::filesystem::path made = file;
        made += ".tmp";
        ::unlink(made.c_str());
        const int fd = ::open(made.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
        if (fd < 0) return false;
        if (::rename(made.c_str(), file.c_str()) != 0) { ::close(fd); ::unlink(made.c_str()); return false; }
        out_ = fdopen(fd, "w");
#else
        out_ = _wfopen(file.c_str(), L"wb");
#endif
        js_dir_ = js_dir;
        written_ = 0;
        if (!out_) return false;
        fputs("plugin-dev.log: for whoever writes a plugin. DON'T SHARE IT: errors are in it with their full text.\n", out_);
        fflush(out_);
        return true;
    }
    bool on() const { return out_ != nullptr; }

    void write(const std::string& level, const std::string& text) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!out_ || written_ >= kMaxBytes) return;
        std::string entry = level + " ";
        for (const char c : places(text)) { entry += c; if (c == '\n') entry += "  "; }
        if ((written_ += entry.size() + 1) >= kMaxBytes) entry = "log plugin-dev.log is full, the rest is left out until Discord starts again";
        entry += "\n";
        fwrite(entry.data(), 1, entry.size(), out_);   // in one piece: somebody may be reading
        fflush(out_);
    }

private:
    // The places in text as whoever wrote the code knows them.
    std::string places(const std::string& text) {
        // (a bounded name: std::regex takes stack for every character of one, and a plugin may log megabytes)
        static const std::regex place(R"((plugins/[\w.-]{1,64}/index\.js)(?:\?reload=\d{1,9})?:(\d{1,7}):(\d{1,7}))");
        std::string out;
        auto at = text.cbegin();
        for (std::sregex_iterator it(text.begin(), text.end(), place), end; it != end; ++it) {
            const std::smatch& m = *it;
            out.append(at, m[0].first);
            const std::string is = source(m[1], std::stol(m[2]), std::stol(m[3]));
            out += is.empty() ? m[0].str() : is;
            at = m[0].second;
        }
        return out.append(at, text.cend());
    }
    // Read again for each place: the plugin may have been rebuilt since (--only), and this is for errors.
    std::string source(const std::string& file, long line, long col) const {
        if (js_dir_.empty()) return {};
        std::ifstream f(js_dir_ / "out" / "gen" / (file + ".map"), std::ios::binary);
        if (!f) return {};
        return SourceMap(std::string(std::istreambuf_iterator<char>(f), {})).place(line, col);
    }

    std::mutex mu_;
    FILE* out_ = nullptr;
    std::filesystem::path js_dir_;
    size_t written_ = 0;
};
