#pragma once
// The user plugins folder: which files a plugin is made of, and whether the user has allowed them.
// core/js.cpp runs a user plugin only when user-plugins.json says yes to exactly these files, and
// only while the plugin is on. A plugin's code can do anything the user can do in Discord, so a file
// that turns up in the folder, or changes there, is asked about first, on Cinder's own page (core/user_questions.h).
// No Phoenix and no JS in here: test/user_plugins_test.cpp runs it.
#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <functional>
#include <iterator>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "core/json_get.h"
#include "core/log.h"
#include "core/plugin_notes.h"

namespace userplugins {

inline std::string sha256(const std::string& data) {
    static constexpr uint32_t K[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
        0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
        0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
        0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
        0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
    uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    auto rot = [](uint32_t x, int n) { return (x >> n) | (x << (32 - n)); };
    std::string m = data;
    m += '\x80';
    while (m.size() % 64 != 56) m += (char)0;
    for (int i = 7; i >= 0; i--) m += (char)(((uint64_t)data.size() * 8) >> (i * 8));
    for (size_t at = 0; at < m.size(); at += 64) {
        uint32_t w[64], v[8];
        for (int i = 0; i < 16; i++) {
            const auto* b = (const unsigned char*)m.data() + at + i * 4;
            w[i] = (uint32_t)b[0] << 24 | (uint32_t)b[1] << 16 | (uint32_t)b[2] << 8 | b[3];
        }
        for (int i = 16; i < 64; i++)
            w[i] = w[i - 16] + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >> 3)) + w[i - 7] +
                   (rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >> 10));
        memcpy(v, h, sizeof v);
        for (int i = 0; i < 64; i++) {
            uint32_t a = v[7] + (rot(v[4], 6) ^ rot(v[4], 11) ^ rot(v[4], 25)) + ((v[4] & v[5]) ^ (~v[4] & v[6])) + K[i] + w[i];
            uint32_t b = (rot(v[0], 2) ^ rot(v[0], 13) ^ rot(v[0], 22)) + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
            for (int k = 7; k > 0; k--) v[k] = v[k - 1];
            v[4] += a;
            v[0] = a + b;
        }
        for (int i = 0; i < 8; i++) h[i] += v[i];
    }
    std::string out;
    for (uint32_t x : h) for (int i = 28; i >= 0; i -= 4) out += "0123456789abcdef"[(x >> i) & 15];
    return out;
}

// "a/b/../c.js" -> "a/c.js", for the names QuickJS asks for ("<folder of the importer>/" + "./x"). What a path starts with stays:
// "/", "C:" or the "//computer/folder" of a network drive. "" for a path whose ".." go further than that.
inline std::string collapse(const std::string& p) {
    const bool network = p.compare(0, 2, "//") == 0;
    std::vector<std::string> parts;
    for (size_t i = network ? 2 : 0; i <= p.size();) {
        size_t j = std::min(p.find('/', i), p.size());
        std::string seg = p.substr(i, j - i);
        if (seg == "..") {
            const size_t start = network ? 2 : !parts.empty() && (parts[0].empty() || parts[0].back() == ':') ? 1 : 0;
            if (parts.size() <= start) return "";
            parts.pop_back();
        } else if (seg != "." && !(seg.empty() && (network || !parts.empty()))) parts.push_back(seg);
        i = j + 1;
    }
    std::string out = network ? "//" : "";
    for (size_t k = 0; k < parts.size(); k++) out += (k ? "/" : "") + parts[k];
    return out;
}

// What a plugin's file can end in, in the order esbuild looks for them (tools/build_plugins.mjs): a plugin finds the
// same files here as in runtime/plugins.
inline constexpr const char* kEndings[] = {".tsx", ".ts", ".jsx", ".js"};
inline std::string ending_of(const std::string& path) {
    for (const char* e : kEndings)
        if (const size_t n = strlen(e); path.size() > n && path.compare(path.size() - n, n, e) == 0) return e;
    return "";
}
// A file of the folder that is a plugin of its own. (name.d.ts only has types in it)
inline bool plugin_file(const std::string& name) {
    return !ending_of(name).empty() && !(name.size() > 5 && name.compare(name.size() - 5, 5, ".d.ts") == 0);
}

// The file that an import of `path` ("<folder>/x", collapsed) means, or "": the file itself, its TypeScript when it says
// ".js", the name with an ending, or the index file of the folder. path "": an import that means none, and is_file isn't asked.
inline std::string resolve(const std::string& path, const std::function<bool(const std::string&)>& is_file) {
    if (path.empty()) return "";
    const std::string e = ending_of(path);
    if (!e.empty() && is_file(path)) return path;
    if (e == ".js" || e == ".jsx")
        for (const char* ts : {".ts", ".tsx"})
            if (std::string p = path.substr(0, path.size() - e.size()) + ts; (e == ".js" || !strcmp(ts, ".tsx")) && is_file(p)) return p;
    for (const char* add : {"", "/index"})
        for (const char* x : kEndings)
            if (std::string p = path + add + x; is_file(p)) return p;
    return "";
}

// "./x", "../x", "." and "..": a file's own neighbours. Every other name is a module of Cinder's or a library.
inline bool relative(const std::string& name) {
    return name == "." || name == ".." || name.compare(0, 2, "./") == 0 || name.compare(0, 3, "../") == 0;
}
// An import is written with "/" on every system. With a "\\" or a ":" it is no path next to the plugin.
inline bool plain_import(const std::string& name) { return name.find_first_of("\\:") == std::string::npos; }
// The path of such a name in a file of `dir` (with its slash), for resolve(). One that ends in a folder means its index file.
// "" for one that is left out: it is no path next to the plugin.
inline std::string neighbour(const std::string& dir, const std::string& name) {
    if (!plain_import(name)) return "";
    const std::string last = name.substr(name.rfind('/') + 1);
    return collapse(dir + name + (last.empty() || last == "." || last == ".." ? "/index" : ""));
}

// Every "./x", "../x", "." or ".." in quotes: what the file may import. Too many is harmless (a name that is no
// file is left out), one too few is an import that fails.
inline std::vector<std::string> relative_names(const std::string& src) {
    std::vector<std::string> out;
    for (size_t i = 0; i + 2 < src.size(); i++) {
        char q = src[i];
        if ((q != '"' && q != '\'' && q != '`') || src[i + 1] != '.') continue;
        size_t e = src.find_first_of(std::string("\n") + q, i + 1);
        if (e == std::string::npos || src[e] != q || e - i > 1024) continue;
        if (std::string name = src.substr(i + 1, e - i - 1); relative(name)) out.push_back(std::move(name));
    }
    return out;
}

// The names of the libraries it imports: `from "x"`, `import "x"` and `import("x")`, no "./x". Cinder's own modules are
// named like that too ("@utils/types").
inline std::vector<std::string> library_names(const std::string& src) {
    std::vector<std::string> out;
    auto word_before = [&](size_t end, const char* word) {
        const size_t n = strlen(word);
        if (end < n || src.compare(end - n, n, word) != 0) return false;
        const char c = end > n ? src[end - n - 1] : ' ';
        return !(isalnum((unsigned char)c) || c == '_' || c == '$' || c == '.');
    };
    auto trimmed = [&](size_t end) { while (end && isspace((unsigned char)src[end - 1])) end--; return end; };
    for (size_t i = 0; i + 2 < src.size(); i++) {
        const char q = src[i];
        if ((q != '"' && q != '\'') || src[i + 1] == '.' || src[i + 1] == '/' || src[i + 1] == q) continue;
        size_t b = trimmed(i);
        if (b && src[b - 1] == '(') { if (!word_before(trimmed(b - 1), "import")) continue; }
        else if (!word_before(b, "from") && !word_before(b, "import")) continue;
        const size_t e = src.find_first_of(std::string("\n") + q, i + 1);
        if (e == std::string::npos || src[e] != q || e - i > 200) continue;
        out.push_back(src.substr(i + 1, e - i - 1));
    }
    return out;
}

// The folder of a plugin that has one ("<folder>/name" of "<folder>/name/index.tsx"), else "". entry: its main file. One
// directly in the user plugins folder is a plugin in a single file, also when it is called index.tsx.
inline std::string own_folder(const std::string& folder, const std::string& entry) {
    const size_t slash = entry.rfind('/');
    if (slash == std::string::npos || entry.substr(0, slash) == folder) return "";
    const std::string file = entry.substr(slash + 1);
    return "index" + ending_of(file) == file && file != "index" ? entry.substr(0, slash) : "";
}
// The file of a library that a plugin imports by its name, or "": it lies beside the plugin's index file, as gifenc.js or
// gifenc/index.js. Cinder has none of its own for people's plugins. (tools/plugin_syntax.mjs does the same for the build)
inline std::string library(const std::string& own, const std::string& name, const std::function<bool(const std::string&)>& is_file) {
    if (own.empty() || name.empty() || !plain_import(name)) return "";
    const std::string path = collapse(own + "/" + name);
    return path.rfind(own + "/", 0) == 0 ? resolve(path, is_file) : "";
}
// What the names of Node's and Electron's modules let a program do, for a plugin's native.ts: Cinder has none of them, except
// a small "electron" (js/cinder/electron.js). "" for any other name.
inline std::string node_module(std::string name) {
    if (name.compare(0, 5, "node:") == 0) name.erase(0, 5);
    const std::string first = name.substr(0, name.find('/'));
    auto wants = [](const char* what) { return std::string("This plugin wants to ") + what + ". Cinder doesn't allow that."; };
    if (first == "child_process" || first == "cluster" || first == "worker_threads" || first == "vm") return wants("start programs");
    if (first == "fs" || first == "original-fs") return wants("read and write any file on this computer") + " A plugin can keep files of its own with \"cinder/native\".";
    if (first == "net" || first == "dgram" || first == "tls" || first == "dns") return wants("talk to other programs and computers directly");
    if (first == "http" || first == "https" || first == "http2") return "This plugin uses Node's \"" + name + "\", which Cinder doesn't have. fetch() does the same.";
    for (const char* n : {"path", "os", "url", "util", "crypto", "buffer", "events", "stream", "zlib", "process", "querystring", "readline", "assert", "module", "timers"})
        if (first == n) return "This plugin uses Node's \"" + name + "\", which Cinder doesn't have.";
    return "";
}
// For the plugin's page, when neighbour() leaves an import out.
inline std::string left_out(const std::string& name) {
    return plugin_notes::short_name(name.substr(name.find_last_of("/\\") + 1)) + " can't be imported like this. Use a path next to the plugin, as \"./x\".";
}
inline std::string library_missing(const std::string& own, const std::string& name) {
    if (std::string why = node_module(name); !why.empty()) return why;
    if (!plain_import(name)) return left_out(name);
    return "it needs the library \"" + name + "\", which isn't there. " +
        (own.empty() ? "Make a folder for the plugin with its file as index.tsx, and put the library's file beside it as "
                     : "Put the library's file into the plugin's folder as ") + name + ".js";
}

using Reader = std::function<bool(const std::string& path, std::string& out)>;
using Size = std::function<uint64_t(const std::string& path)>;   // in bytes, 0 for no file

// The TypeScript of one of Cinder's own plugins (core/plugin_sources.h): path in its folder -> text.
struct Ours {
    std::string folder, name;
    std::map<std::string, std::string> files;
};
// The file of Cinder's that one of the user's with this path stands in for, also with another ending, or "".
inline std::string stands_in_for(const Ours& ours, const std::string& path) {
    if (ours.files.count(path)) return path;
    const std::string stem = path.substr(0, path.size() - ending_of(path).size());
    for (const char* e : kEndings) if (ours.files.count(stem + e)) return stem + e;
    return "";
}
// The same text, whatever an editor or git did to the ends of its lines.
inline bool same_text(const std::string& a, const std::string& b) {
    if (a == b) return true;
    auto plain = [](std::string s) { s.erase(std::remove(s.begin(), s.end(), '\r'), s.end()); return s; };
    return plain(a) == plain(b);
}

struct Plugin {
    std::string key;     // "name.tsx" or "name/index.tsx" (or .ts, .jsx, .js): its place in the folder
    std::string entry;   // the path of that file, "/" between folders
    std::map<std::string, std::string> files;   // path -> contents: the entry and everything it imports
    std::string hash;    // over all of them, "" when it has more files than are looked at
    int number = 0;      // its place in the folder, as core/user_modules.h counts
    std::map<std::string, std::string> replaces;   // the plugins of Cinder's that it replaces, with its version of them
    std::vector<std::string> before;   // run in place of its files from before: the plugins those defined
    bool zip = false;
    std::string item;    // the file, folder or zip in the plugins folder that it is
    std::string native;  // the path of its native.ts, or ""
    const Ours* ours = nullptr;     // its folder is called like this one's of Cinder's, which gives it the files that it doesn't have
    std::set<std::string> filled;   // ... those, by their path in the folder. None: a plugin of its own, or a whole copy
    bool cpp = false;               // it has a native.cpp of its own
    std::string big{};              // the path of a file that is too big for a plugin all by itself: then there is no hash
};
// The path of one of its files as seen from the plugin's folder: "ui/Button.tsx", and "../lib/utils.ts" for one outside of it.
// No two files have the same: a path has no ".." in it (collapse()), so nothing inside the folder is ever called "../...".
inline std::string path_in(const Plugin& p, const std::string& path) {
    const std::string dir = p.entry.substr(0, p.entry.rfind('/') + 1);
    size_t same = 0;   // the folders that both are in
    for (size_t i = 0; i < dir.size() && i < path.size() && dir[i] == path[i]; i++) if (dir[i] == '/') same = i + 1;
    std::string up;
    for (size_t i = same; i < dir.size(); i++) if (dir[i] == '/') up += "../";
    return up + path.substr(same);
}
inline bool outside(const std::string& path_in_folder) { return path_in_folder.compare(0, 3, "../") == 0; }
// The same for the user to read. From outside of the plugins folder only the file's name: the path can have the user's in it.
inline std::string shown_path(const Plugin& p, const std::string& path) {
    const std::string name = path_in(p, path);
    size_t up = 0;
    while (name.compare(up * 3, 3, "../") == 0) up++;
    return up <= (size_t)std::count(p.key.begin(), p.key.end(), '/') ? name : path.substr(path.rfind('/') + 1) + " (not in the plugins folder)";
}

// A plugin that a file defines, as far as it stands there as plain text: definePlugin({ name: "Text", version: "1.2.0", ... }).
struct Written { std::string name, version; };
// Goes through the object's own fields only. An expression used for the name or version isn't plain text.
inline std::vector<Written> written_plugins(const std::string& src) {
    std::vector<Written> out;
    const size_t n = src.size();
    auto word = [](char c) { return isalnum((unsigned char)c) || c == '_' || c == '$'; };
    // Past white space, comments and nothing else.
    auto skip = [&](size_t i) {
        for (;;) {
            while (i < n && isspace((unsigned char)src[i])) i++;
            if (src.compare(i, 2, "//") == 0) i = std::min(src.find('\n', i), n);
            else if (src.compare(i, 2, "/*") == 0) { const size_t e = src.find("*/", i + 2); i = e == std::string::npos ? n : e + 2; }
            else return i;
        }
    };
    // The end of the text that starts at i. One in ' or " ends in its line: else it is an apostrophe between two JSX tags, and
    // only that one is skipped.
    size_t open_to[2] = {0, 0};   // for ' and ": up to here none of them has an end, so a long line is looked through once
    auto quoted = [&](size_t i) {
        const size_t start = i;
        const char q = src[i++];
        size_t* open = q == '`' ? nullptr : &open_to[q == '"'];
        if (open && start < *open) return start + 1;
        while (i < n && src[i] != q && (q == '`' || src[i] != '\n')) i += src[i] == '\\' ? 2 : 1;
        if (i < n && src[i] == q) return i + 1;
        if (!open) return n;
        *open = i;
        return start + 1;
    };
    // At the start of an expression a slash can open a pattern. Skip its
    // quotes, brackets and commas without swallowing division after a value.
    bool operand = true;
    auto before_value = [&](size_t i) {
        if (src[i] == '!') return operand;   // prefix negation or a TypeScript non-null assertion
        return strchr("=(:,;?[&|{", src[i]) || (src[i] == '>' && i && src[i - 1] == '=');
    };
    auto keyword = [&](size_t i, size_t end) {
        return src.compare(i, end - i, "return") == 0 || src.compare(i, end - i, "throw") == 0 ||
               src.compare(i, end - i, "case") == 0;
    };
    auto pattern = [&](size_t& i) {
        if (!operand || src[i] != '/') return false;
        bool in_class = false;
        operand = false;
        for (i++; i < n;) {
            const char c = src[i++];
            if (c == '\n' || c == '\r') break;
            if (c == '\\') { if (i < n) i++; continue; }
            if (c == '[') in_class = true;
            if (c == ']') in_class = false;
            if (c == '/' && !in_class) {
                while (i < n && word(src[i])) i++;   // flags
                break;
            }
        }
        return true;
    };
    static const std::string kCall = "definePlugin";
    for (size_t i = 0; i < n && out.size() < 100;) {
        i = skip(i);
        if (i >= n) break;
        if (src[i] == '"' || src[i] == '\'' || src[i] == '`') { i = quoted(i); operand = false; continue; }
        if (pattern(i)) continue;
        if (!word(src[i])) { operand = before_value(i); i++; continue; }
        size_t e = i;
        while (e < n && word(src[e])) e++;
        operand = keyword(i, e);
        const bool call = src.compare(i, e - i, kCall) == 0;
        i = e;
        if (!call || (e = skip(e)) >= n || src[e] != '(' || (e = skip(e + 1)) >= n || src[e] != '{') continue;
        Written w;
        std::string field;
        int depth = 1;
        operand = true;
        for (i = e + 1; i < n && depth > 0;) {
            i = skip(i);
            if (i >= n) break;
            if (pattern(i)) { if (depth == 1) field = "?"; continue; }
            operand = before_value(i);
            const char c = src[i];
            if (c == '"' || c == '\'' || c == '`') {
                const size_t end = quoted(i);
                if (end < i + 2) { i = end; continue; }
                const std::string text = src.substr(i + 1, end - i - 2);
                i = skip(end);
                if (depth != 1) continue;
                if (field.empty()) { if (i < n && src[i] == ':') { field = text; i++; operand = true; } continue; }
                if (i < n && (src[i] == ',' || src[i] == '}') && text.find_first_of("\\$\n") == std::string::npos) {
                    if (field == "name" && w.name.empty()) w.name = text;
                    if (field == "version" && w.version.empty()) w.version = text;
                }
                field = "?";
                continue;
            }
            if (word(c)) {
                size_t end = i;
                while (end < n && word(src[end])) end++;
                const std::string text = src.substr(i, end - i);
                operand = keyword(i, end);
                i = skip(end);
                if (depth == 1 && field.empty() && i < n && src[i] == ':') { field = text; i++; operand = true; }
                else if (depth == 1) field = "?";
                continue;
            }
            if (c == '{' || c == '(' || c == '[') depth++;
            else if (c == '}' || c == ')' || c == ']') depth--;
            if (depth == 1 && c == ',') field.clear();
            else if (field.empty() || depth == 1) field = "?";
            i++;
        }
        operand = false;
        if (!w.name.empty()) out.push_back(std::move(w));
    }
    return out;
}

// "1.2.0": numbers with dots between them, at most 4. Empty when it is something else.
inline std::vector<long> version_of(const std::string& s) {
    std::vector<long> out;
    for (size_t i = 0; i <= s.size();) {
        const size_t e = std::min(s.find('.', i), s.size());
        if (e == i || e - i > 9 || out.size() == 4) return {};
        for (size_t k = i; k < e; k++) if (s[k] < '0' || s[k] > '9') return {};
        out.push_back(strtol(s.substr(i, e - i).c_str(), nullptr, 10));
        i = e + 1;
    }
    return out;
}
// Whether version a is higher than b, number by number. One without a version is never.
inline bool higher(const std::string& a, const std::string& b) {
    std::vector<long> x = version_of(a), y = version_of(b);
    if (x.empty()) return false;
    x.resize(4); y.resize(4);
    return x > y;
}

inline constexpr size_t kMaxFiles = 4000, kMaxBytes = 64u << 20;

// Reads the plugin's files once. They run from here and not from the disk again: what was hashed is
// what runs. ours: the plugin of Cinder's with the same folder name. A file that isn't in the user's folder comes from there, and
// the user's always goes first, whatever it ends in. The hash is only over the user's: an update of Cinder's others asks nothing.
// part: the user has no index file, so that one is Cinder's. size: asked before a file is read. What is over the limits isn't
// read, and nothing after it, so a plugin that is too big takes no more memory than one that fits.
inline Plugin collect(const std::string& folder, const std::string& key, const Reader& read, const Ours* ours = nullptr, bool part = false, const Size& size = nullptr) {
    Plugin p{key, folder + "/" + key, {}, ""};
    const std::string own = own_folder(folder, p.entry);
    if (own.empty()) ours = nullptr;
    p.ours = ours;
    std::vector<std::string> todo;
    std::map<std::string, std::string> found;   // read, and not in p.files yet
    std::set<std::string> gone;
    size_t bytes = 0;
    bool full = false;
    // Whether the plugin can have one more file with so many bytes.
    auto fits = [&](const std::string& path, uint64_t more) {
        if (more > kMaxBytes) p.big = path;
        return !(full = full || more > kMaxBytes - bytes || p.files.size() + found.size() >= kMaxFiles);
    };
    auto is_file = [&](const std::string& path) {
        if (p.files.count(path) || found.count(path)) return true;
        if (full || gone.count(path) || (size && !fits(path, size(path)))) return false;
        std::string src;
        if (!read(path, src)) { gone.insert(path); return false; }
        if (!fits(path, src.size())) return false;
        bytes += src.size();
        found.emplace(path, std::move(src));
        todo.push_back(path);
        return true;
    };
    auto cinders = [&](const std::string& path) {
        if (!ours || path.compare(0, own.size() + 1, own + "/") != 0) return false;
        const std::string name = path.substr(own.size() + 1);
        const auto it = ours->files.find(name);
        if (it == ours->files.end()) return false;
        if (p.files.count(path) || found.count(path)) return true;
        if (!fits(path, it->second.size())) return false;
        bytes += it->second.size();
        found.emplace(path, it->second);
        todo.push_back(path);
        p.filled.insert(name);
        return true;
    };
    auto look = [&](const std::string& path) { if (resolve(path, is_file).empty() && ours) resolve(path, cinders); };
    if (part) cinders(p.entry); else is_file(p.entry);
    // Vencord's name for the part that index.tsx reaches with VencordNative.pluginHelpers: nothing has to import it.
    // A native/index.ts folder is an ordinary import, not a second entry.
    if (!own.empty())
        for (const auto& there : {std::function<bool(const std::string&)>(is_file), std::function<bool(const std::string&)>(cinders)})
            for (const char* e : kEndings)
                if (const auto path = own + "/native" + e; p.native.empty() && there(path)) p.native = path;
    while (!full && !todo.empty()) {
        std::string path = todo.back();
        todo.pop_back();
        std::string src = std::move(found[path]);
        found.erase(path);
        std::string dir = path.substr(0, path.rfind('/') + 1);
        const std::vector<std::string> names = relative_names(src), libraries = library_names(src);
        p.files.emplace(path, std::move(src));
        for (const std::string& n : names) look(neighbour(dir, n));
        for (const std::string& n : libraries) if (library(own, n, is_file).empty() && ours) library(own, n, cinders);
    }
    p.files.merge(found);   // (only when it is full: what was read is still shown)
    if (full || !p.files.count(p.entry)) return p;
    std::string all;
    for (const auto& [path, src] : p.files) {
        if (!p.filled.empty() && p.filled.count(path_in(p, path))) continue;
        std::string name = path.rfind(folder + "/", 0) == 0 ? path.substr(folder.size() + 1) : path;
        all += std::to_string(name.size()) + ":" + name + std::to_string(src.size()) + ":" + src;
    }
    p.hash = sha256(all);
    return p;
}

// The lines around the place that an error names ("ui/Button.tsx, line 12: ..."), the line itself with a ">", or "".
inline std::string lines_around(const Plugin& p, const std::string& problem) {
    const size_t at = problem.find(", line ");
    if (at == std::string::npos) return "";
    const std::string name = problem.substr(0, at);
    const long line = strtol(problem.c_str() + at + 7, nullptr, 10);
    auto it = std::find_if(p.files.begin(), p.files.end(), [&](const auto& f) {
        return f.first.size() > name.size() && f.first.compare(f.first.size() - name.size(), name.size(), name) == 0 && f.first[f.first.size() - name.size() - 1] == '/';
    });
    if (line < 1 || it == p.files.end()) return "";
    const std::string& src = it->second;
    std::string out;
    size_t from = 0;
    for (long n = 1; from <= src.size() && n <= line + 2; n++) {
        const size_t end = std::min(src.find('\n', from), src.size());
        if (n >= line - 2) {
            std::string text = src.substr(from, std::min<size_t>(end - from, 160));
            while (!text.empty() && (text.back() == '\r' || text.back() == ' ')) text.pop_back();
            out += std::string("\n") + (n == line ? "> " : "   ") + std::to_string(n) + "  " + text;
        }
        from = end + 1;
    }
    return out;
}

// The user's own of its files: path in the folder -> checksum.
inline std::map<std::string, std::string> own_files(const Plugin& p) {
    std::map<std::string, std::string> out;
    for (const auto& [path, src] : p.files) if (const std::string name = path_in(p, path); !p.filled.count(name)) out[name] = sha256(src);
    return out;
}
// Nothing in it differs from Cinder's own.
inline bool unchanged(const Plugin& p) {
    return p.ours && p.files.size() > p.filled.size() && std::all_of(p.files.begin(), p.files.end(), [&](const auto& f) {
        const auto it = p.ours->files.find(path_in(p, f.first));
        return it != p.ours->files.end() && same_text(it->second, f.second);
    });
}

// What a file calls of its plugin's C++ and can't do without: the fn of `VencordNative.pluginHelpers.<plugin>.fn(` and, after
// `const Native = VencordNative.pluginHelpers.<plugin>`, of `Native.fn(`. One that the file asks for first (`Native?.fn`,
// `Native.fn?.(`, `if (Native.fn)`) isn't one of them. A name that is put together while it runs can't be seen here.
inline std::set<std::string> helper_calls(const std::string& src, const std::string& plugin) {
    std::set<std::string> calls, tested, objects;
    const size_t n = src.size();
    auto word = [](char c) { return isalnum((unsigned char)c) || c == '_' || c == '$'; };
    auto skip = [&](size_t i) { while (i < n && isspace((unsigned char)src[i])) i++; return i; };
    auto name_at = [&](size_t& i) { const size_t from = i; while (i < n && word(src[i])) i++; return src.substr(from, i - from); };
    // After the object: "!", ")" and then ".fn" or "?.fn".
    auto member = [&](size_t i) {
        for (i = skip(i); i < n && (src[i] == '!' || src[i] == ')'); i = skip(i)) i++;
        bool optional = false;
        if (i < n && src[i] == '?' && src.compare(i, 2, "?.") == 0) optional = true, i++;
        if (i >= n || src[i] != '.') return false;
        i = skip(i + 1);
        const std::string fn = name_at(i);
        if (fn.empty()) return true;
        i = skip(i);
        if (i < n && src[i] == '!') i = skip(i + 1);
        (optional || i >= n || src[i] != '(' ? tested : calls).insert(fn);
        return true;
    };
    static const std::string kHelpers = "pluginHelpers";
    for (size_t at = 0; (at = src.find(kHelpers, at)) != std::string::npos;) {
        const size_t start = at;
        size_t i = skip(at += kHelpers.size());
        std::string which;
        if (i < n && src[i] == '.') { i = skip(i + 1); which = name_at(i); }
        else if (i + 1 < n && src[i] == '[' && (src[i + 1] == '"' || src[i + 1] == '\'')) {
            const size_t end = src.find(src[i + 1], i + 2);
            if (end == std::string::npos) break;
            which = src.substr(i + 2, end - i - 2);
            i = src.find(']', end);
            if (i == std::string::npos) break;
            i++;
        }
        if (which != plugin || member(i)) continue;
        // const Native = VencordNative.pluginHelpers.X
        size_t b = start;
        auto back = [&] { while (b && isspace((unsigned char)src[b - 1])) b--; };
        if (!b || src[b - 1] != '.') continue;
        for (b--, back(); b && word(src[b - 1]);) b--;
        for (back(); b && src[b - 1] == '('; back()) b--;
        if (!b || src[b - 1] != '=') continue;
        b--, back();
        const size_t end = b;
        while (b && word(src[b - 1])) b--;
        if (b < end) objects.insert(src.substr(b, end - b));
    }
    // Where each of those is used: one way through the text for all of them.
    for (size_t o = 0; !objects.empty() && o < n;) {
        if (!word(src[o])) { o++; continue; }
        const size_t from = o;
        if (const std::string name = name_at(o); (!from || src[from - 1] != '.') && objects.count(name)) member(o);
    }
    for (const std::string& t : tested) calls.erase(t);
    return calls;
}

// ---- user-plugins.json: { "format": 1, "plugins": { "<key>": { "sha256", "allowed", ... } } }
//   allowed  the user's answer for these files
//   fresh    allowed by an answer, but not run yet: its plugins are switched on when it first runs
//   turnOn   they had a switch that was off, and turning it on with the answer could not be saved
//   keepOff  existing switches to leave alone when applying that answer to a file with several plugins
//   about    the plugins it defined when it last ran (cinder.js describe()), so a plugin that is off
//            has its place on the Plugins page without its code being loaded
//   big      it has more files than Cinder looks at, and the user has been told
//   cut      the plugins of it that Cinder switched off, by name: { "why": "errors" | "start" | "soon", "text" }
//   replaces the plugins of Cinder's that the user allowed it to replace
//   files    the user's files of a folder that is called like one of Cinder's, with their checksums: each of them is allowed by
//            itself, so one that goes, or that Cinder's plugin doesn't use any more, is no new question
//   base     the files of Cinder's that the user's stand in for, as they were at the answer: "<folder>/<file>" -> checksum
//   ours     the user chose Cinder's plugin on the page. The answer for the files stays
//   quiet    Discord ran for 30 seconds with these files and didn't crash
enum class Load {
    Run,       // allowed, and on or not known yet
    Off,       // allowed, and off: not loaded
    Ask,       // new or changed: asked about now
    Waiting,   // refused, or changed while it is off: asked about when it is switched on
    Held,      // allowed, but Cinder's list of what this version of Discord broke (core/broken.h) has a plugin of it: nothing of it runs
};

struct Record {
    nlohmann::json plugins = nlohmann::json::object();
};

// A plugin's name: some text without control characters. The settings and the page know it as a C string, which a NUL
// would end early. js/cinder.js (definePlugin) refuses the same.
inline bool good_name(const std::string& s) {
    for (size_t i = 0; i < s.size(); i++) {
        unsigned char c = (unsigned char)s[i], next = i + 1 < s.size() ? (unsigned char)s[i + 1] : 0;
        if (c < 0x20 || c == 0x7f || (c == 0xc2 && next >= 0x80 && next < 0xa0)) return false;
    }
    return !s.empty();
}

// Whether what cinder.js said about a plugin (describe()) still has the types that core/js.cpp reads.
inline bool valid_about(const nlohmann::json& a) {
    using nlohmann::json;
    if (!a.is_object() || !a.contains("name") || !a["name"].is_string() || !good_name(a["name"].get_ref<const std::string&>())) return false;
    auto is = [](const json& o, const char* k, bool (json::*type)() const noexcept) { return !o.contains(k) || (o[k].*type)(); };
    auto texts = [&](const char* k) {
        return !a.contains(k) || (a[k].is_array() && std::all_of(a[k].begin(), a[k].end(), [](const json& x) { return x.is_string(); }));
    };
    for (const char* k : {"enabledByDefault", "required", "hidden", "protects", "patches"}) if (!is(a, k, &json::is_boolean)) return false;
    for (const char* k : {"authors", "authorIds", "menus", "flux", "gateway", "privacy", "security"}) if (!texts(k)) return false;
    if (!is(a, "version", &json::is_string) || !is(a, "description", &json::is_string) || !is(a, "options", &json::is_array)) return false;
    if (a.contains("options")) for (const json& o : a["options"]) {
        if (!o.is_object() || !is(o, "type", &json::is_number_integer) || !is(o, "key", &json::is_string) || !is(o, "description", &json::is_string) ||
            !is(o, "unavailable", &json::is_boolean)) return false;
        if (o.contains("options") && o["options"].is_array())
            for (const json& c : o["options"]) if (!c.is_object() || !is(c, "label", &json::is_string)) return false;
    }
    return true;
}
// An entry with something of another type was not written by Cinder like that.
inline bool valid_entry(const nlohmann::json& e) {
    if (!e.is_object() || (e.contains("sha256") && !e["sha256"].is_string())) return false;
    for (const char* k : {"allowed", "fresh", "turnOn", "big", "quiet", "ours"}) if (e.contains(k) && !e[k].is_boolean()) return false;
    if (e.contains("live") && !e["live"].is_number()) return false;
    if (e.contains("link") && !e["link"].is_string()) return false;
    for (const char* k : {"replaces", "keepOff"})
        if (e.contains(k) && (!e[k].is_array() || !std::all_of(e[k].begin(), e[k].end(), [](const nlohmann::json& x) { return x.is_string(); }))) return false;
    if (e.contains("cut")) {
        if (!e["cut"].is_object()) return false;
        for (const auto& [name, c] : e["cut"].items())
            if (!c.is_object() || !c.contains("why") || !c["why"].is_string() || (c.contains("text") && !c["text"].is_string())) return false;
    }
    return !e.contains("about") || (e["about"].is_array() && std::all_of(e["about"].begin(), e["about"].end(), valid_about));
}

// "files" and "base" are checksums by name. Anything else in their place counts as not there: the answer itself is for "sha256".
inline void drop_odd_sums(nlohmann::json& e) {
    if (!e.is_object()) return;
    for (const char* k : {"files", "base"})
        if (e.contains(k) && (!e[k].is_object() || !std::all_of(e[k].begin(), e[k].end(), [](const nlohmann::json& x) { return x.is_string(); }))) e.erase(k);
}

// A damaged entry is left out: its file is asked about again.
inline Record parse(const std::string& text) {
    Record r;
    nlohmann::json j = json_file(text);
    if (!j.is_object() || !j.contains("plugins") || !j["plugins"].is_object()) return r;
    for (auto& [key, e] : j["plugins"].items()) if (drop_odd_sums(e); valid_entry(e)) r.plugins[key] = std::move(e);
    return r;
}

inline std::string dump(const Record& r) {
    return nlohmann::json{{"format", 1}, {"plugins", r.plugins}}.dump(1, ' ', false, nlohmann::json::error_handler_t::replace) + "\n";
}

inline std::string text_of(const nlohmann::json& e, const char* key) {
    return e.is_object() && e.contains(key) && e[key].is_string() ? e[key].get<std::string>() : "";
}
inline bool flag_of(const nlohmann::json& e, const char* key) {
    return e.is_object() && e.contains(key) && e[key].is_boolean() && e[key].get<bool>();
}
inline nlohmann::json entry_of(const Record& r, const std::string& key) {
    return r.plugins.contains(key) ? r.plugins[key] : nlohmann::json();
}
// The plugins this file defined when it last ran.
inline std::vector<std::string> names_of(const nlohmann::json& e) {
    std::vector<std::string> out;
    if (e.is_object() && e.contains("about") && e["about"].is_array())
        for (const auto& a : e["about"]) if (std::string n = text_of(a, "name"); !n.empty()) out.push_back(n);
    return out;
}

// Why Cinder switched off this plugin of the file, or null.
inline nlohmann::json cut_of(const nlohmann::json& e, const std::string& name) {
    return e.is_object() && e.contains("cut") && e["cut"].contains(name) ? e["cut"][name] : nlohmann::json();
}
inline void uncut(nlohmann::json& e, const std::string& name) {
    if (!e.is_object() || !e.contains("cut")) return;
    e["cut"].erase(name);
    if (e["cut"].empty()) e.erase("cut");
}

// ---- user-plugins-running.json, only there while a crash of Discord could be a user plugin's doing: { "running": "<key>",
// "recent": ["<key>", ...] }. running: its code runs now. recent: started less than kQuiet seconds ago. Nobody takes it
// away when Discord crashes, so the next start finds it.
inline constexpr double kQuiet = 30;
struct Suspects {
    std::vector<std::string> keys;
    bool certain = false;   // it crashed while this one's code was running
};
inline Suspects suspects(const std::string& note, const Record& r) {
    Suspects s;
    const nlohmann::json j = json_file(note);
    if (!j.is_object()) return s;
    if (std::string k = text_of(j, "running"); !k.empty()) return {{k}, true};
    if (!j.contains("recent") || !j["recent"].is_array()) return s;
    for (const auto& k : j["recent"]) if (k.is_string()) s.keys.push_back(k.get<std::string>());
    // Those that have been quiet with the same files before are only suspects when nobody else is.
    std::vector<std::string> untried;
    for (const std::string& k : s.keys) if (!flag_of(entry_of(r, k), "quiet")) untried.push_back(k);
    if (!untried.empty()) s.keys = std::move(untried);
    return s;
}

// A file that ran and named no plugin: its card has the file's name, and its switch is the file's.
inline nlohmann::json file_card(const std::string& key) {
    return {{"name", key}, {"fileName", true}, {"authors", nlohmann::json::array()},
            {"description", "A file in your plugins folder that doesn't say what it is. Switched off, it stays off from the next start."}};
}
inline bool only_file_card(const nlohmann::json& e) {
    return e.is_object() && e.contains("about") && e["about"].is_array() && e["about"].size() == 1 && flag_of(e["about"][0], "fileName");
}

// The user's answer was for these files, or for more than these.
inline bool same_files(const nlohmann::json& e, const Plugin& p) {
    if (p.hash.empty()) return false;
    const auto mine = p.ours ? own_files(p) : std::map<std::string, std::string>();
    // A file outside of such a folder has to be in the list by its path. Without that the entry may be from a Cinder that only
    // wrote down the file's name, and doesn't say which file it was for.
    const bool listed = e.is_object() && e.contains("files");
    for (const auto& [name, sha] : mine) if (outside(name) && !(listed && text_of(e["files"], name.c_str()) == sha)) return false;
    if (text_of(e, "sha256") == p.hash) return true;
    if (!p.ours || !listed || p.files.size() == p.filled.size()) return false;
    return std::all_of(mine.begin(), mine.end(), [&](const auto& f) { return text_of(e["files"], f.first.c_str()) == f.second; });
}
// From now on the entry is about these files.
inline void now_about(nlohmann::json& e, const Plugin& p) {
    e["sha256"] = p.hash;
    if (p.ours) e["files"] = own_files(p); else e.erase("files");
}

// What to do with a plugin at start. on(name): whether the user has that plugin switched on.
inline Load decide(const Record& r, const Plugin& p, const std::function<bool(const std::string&)>& on) {
    const nlohmann::json e = entry_of(r, p.key);
    if (p.hash.empty()) return flag_of(e, "big") ? Load::Waiting : Load::Ask;
    std::vector<std::string> names = names_of(e);
    bool any_on = std::any_of(names.begin(), names.end(), on);
    bool same = same_files(e, p);
    if (same && flag_of(e, "allowed") && names.empty() && e.contains("cut") && !on(p.key)) return Load::Off;   // crashed in its first run
    if (same && flag_of(e, "allowed")) return names.empty() || flag_of(e, "fresh") || any_on ? Load::Run : Load::Off;
    if (same) return Load::Waiting;
    return !names.empty() && !any_on ? Load::Waiting : Load::Ask;
}

// The user's answer for these files.
inline void answer(Record& r, const std::string& key, const std::string& hash, bool yes) {
    nlohmann::json& e = r.plugins[key];
    if (!e.is_object()) e = nlohmann::json::object();
    e["sha256"] = hash;
    e["allowed"] = yes;
    e["fresh"] = yes;
    for (const char* k : {"turnOn", "keepOff", "cut", "quiet", "replaces", "files", "base", "ours"}) e.erase(k);
}

// It ran: what it defined, for the next start.
inline void ran(Record& r, const Plugin& p, nlohmann::json about) {
    const nlohmann::json was = entry_of(r, p.key);
    nlohmann::json now = {{"sha256", p.hash}, {"allowed", true}, {"about", std::move(about)}};
    if (text_of(was, "sha256") == p.hash) for (const char* k : {"cut", "quiet", "replaces", "files", "base", "ours"}) if (was.contains(k)) now[k] = was[k];
    if (p.ours && !now.contains("files")) now["files"] = own_files(p);
    for (const char* k : {"live", "link"}) if (was.is_object() && was.contains(k)) now[k] = was[k];
    r.plugins[p.key] = std::move(now);
}

// A zip that can't be used (core/user_zips.h), a main file that can't be read, or a folder or link that can't be looked into.
struct Broken {
    std::string name;     // "name.zip"; the file's key; the folder's name
    std::string folder;   // "name/": what the keys of its plugin start with; the file's key
    std::string why;      // for the page
    bool zip = true;
    int number = 0;       // of the file
};

// Whether the plugin with this key is one of these files or in one of these folders.
inline bool under(const std::vector<std::string>& names, const std::string& key) {
    return std::any_of(names.begin(), names.end(), [&](const std::string& n) { return key == n || key.compare(0, n.size() + 1, n + "/") == 0; });
}
// A file that is gone is forgotten: one that turns up in its place later is new. A zip that can't be read now isn't gone, and
// neither is what can't be looked at (Disk::unseen).
inline void forget_missing(Record& r, const std::vector<std::string>& keys, const std::vector<Broken>& broken = {}, const std::vector<std::string>& unseen = {}) {
    for (auto it = r.plugins.begin(); it != r.plugins.end();) {
        const bool there = std::find(keys.begin(), keys.end(), it.key()) != keys.end() || under(unseen, it.key()) ||
            std::any_of(broken.begin(), broken.end(), [&](const Broken& b) { return it.key().compare(0, b.folder.size(), b.folder) == 0; });
        it = there ? std::next(it) : r.plugins.erase(it);
    }
}

// ---- live reload, only in development mode: "live" in a plugin's entry is the time (Unix, seconds) of the last change. Its
// changed files run without a question until there was none for two weeks.
inline constexpr double kLive = 14 * 86400.0;
inline bool may_live(const Plugin& p, const nlohmann::json& e) {
    if (p.key.find('/') == std::string::npos || p.zip || !e.is_object() || e.contains("link")) return false;
    const auto slash = p.entry.rfind('/');
    if (slash == std::string::npos || !p.files.count(p.entry)) return false;
    const std::string folder = p.entry.substr(0, slash + 1);
    return std::all_of(p.files.begin(), p.files.end(), [&](const auto& file) {
        return file.first.compare(0, folder.size(), folder) == 0;
    });
}

// The files that a plugin has after a change get paths of their own, "<folder>\x01<n>/...": the JavaScript engine keeps a
// module for good, so the same path would be the old code again.
inline Plugin moved(Plugin p, const std::string& folder, int n) {
    const std::string to = folder + '\x01' + std::to_string(n);
    auto move = [&](const std::string& path) { return path.compare(0, folder.size() + 1, folder + "/") == 0 ? to + path.substr(folder.size()) : path; };
    p.entry = move(p.entry);
    p.native = move(p.native);
    std::map<std::string, std::string> files;
    for (auto& [path, src] : p.files) files.emplace(move(path), std::move(src));
    p.files = std::move(files);
    return p;
}

// ... and with the paths from before.
inline Plugin unmoved(Plugin p, const std::string& folder) {
    const size_t slash = p.entry.compare(0, folder.size() + 1, folder + '\x01') == 0 ? p.entry.find('/', folder.size()) : std::string::npos;
    if (slash == std::string::npos) return p;
    const std::string from = p.entry.substr(0, slash + 1);
    auto move = [&](const std::string& path) { return path.compare(0, from.size(), from) == 0 ? folder + "/" + path.substr(from.size()) : path; };
    p.entry = move(p.entry);
    p.native = move(p.native);
    std::map<std::string, std::string> files;
    for (auto& [path, src] : p.files) files.emplace(move(path), std::move(src));
    p.files = std::move(files);
    return p;
}

// What a start finds on the disk.
struct Disk {
    std::string folder;
    bool listed = true;                // false: the folder is there, but could not be read (to its end)
    std::vector<std::string> keys;     // in the order they load
    // Names of files and folders that can't be looked at now: a link whose disk isn't there, a folder without permission. What
    // is known of them stays as it is.
    std::vector<std::string> unseen;
    std::vector<Broken> away;          // those of them that are links to what isn't there now
    bool record_exists = false;        // also when it can't be read: then record is ""
    std::string record;
    std::string note;                  // user-plugins-running.json, "" when there is none
    bool note_unreadable = false;
    bool ask = true;                   // false: Cinder's own JavaScript is being worked on (CINDER_JS_DIR)
    Reader read;
    Size size;                         // of what read would read, null: not known before
    std::function<const Ours*(const std::string& folder)> ours;   // Cinder's plugin whose folder has this name, or null
    std::set<std::string> parts;       // the keys of folders like that without an index file of their own
    std::vector<Broken> broken;
    std::map<std::string, std::string> notes;   // key -> a sentence for its page
    // After an entry was read: the zip it is in and what is wrong with that, or nothing.
    std::function<std::pair<std::string, std::string>(const std::string& entry)> problem;
};

struct Start {
    Record record;
    std::vector<std::pair<Plugin, Load>> plugins;
    std::vector<Broken> broken;
    bool keep = false;       // the record may be written again after the plugins ran
};

// Before any user plugin runs. Only an answer in the record lets one run: without a record everything
// in the folder is asked about, whenever it got there.
inline Start begin(const Disk& d, const std::function<bool(const std::string&)>& on) {
    Start s;
    s.record = parse(d.record);
    s.broken = d.broken;
    int number = 0;
    for (const std::string& key : d.keys) {
        const bool folder = key.find('/') != std::string::npos, zip = folder && d.problem && !d.problem(d.folder + "/" + key).first.empty();
        Plugin p = collect(d.folder, key, d.read, folder && !zip && d.ours ? d.ours(key.substr(0, key.find('/'))) : nullptr, d.parts.count(key) > 0, d.size);
        if (std::string unused; folder && !zip) p.cpp = d.read(d.folder + "/" + key.substr(0, key.find('/')) + "/native.cpp", unused);
        p.number = ++number;   // (a file that can't be read has one too)
        if (d.problem) {
            auto [zip, why] = d.problem(p.entry);
            p.zip = !zip.empty();
            p.item = zip;
            if (!why.empty()) {
                s.broken.push_back({zip, key.substr(0, key.find('/') + 1), why});
                continue;
            }
        }
        if (p.item.empty()) p.item = key.substr(0, key.find('/'));
        if (!p.files.count(p.entry)) {
            s.broken.push_back({key, key, !p.big.empty() ? "This file is too big." : "Cinder can't read this file. Check its permissions.", false, p.number});
            continue;
        }
        Load what = decide(s.record, p, on);
        if (what == Load::Ask && !d.ask && !p.hash.empty()) what = Load::Run;
        s.plugins.push_back({std::move(p), what});
    }
    if (d.listed) forget_missing(s.record, d.keys, s.broken, d.unseen);
    // A damaged record stays as it is until there is an answer to write: maybe it can be read next time.
    s.keep = d.ask && (!d.record_exists || json_file(d.record).is_object());
    return s;
}

// When a plugin that doesn't run is asked about: at the start, and each time the user switches it on.
struct Question {
    bool open = false;
    int count = 0;     // how often it was asked: the window shows each one once
    bool on = false;   // the switch, when it was last looked at
    void ask() { open = true; count++; }
    // The switch now. True when the user has just switched it on.
    bool looked(bool now) { bool was = std::exchange(on, now); return now && !was; }
};

// The names that the plugin's code gives plugins, as far as they stand there as name: "Text". A plugin that
// has not run has no other names yet.
inline std::vector<std::string> written_names(const Plugin& p) {
    std::vector<std::string> out;
    for (const auto& [path, src] : p.files)
        for (size_t at = src.find("name"); at != std::string::npos; at = src.find("name", at + 4)) {
            auto skip = [&](size_t i) { return std::min(src.find_first_not_of(" \t\r\n", i), src.size()); };
            size_t i = at + 4;
            if (i < src.size() && (src[i] == '"' || src[i] == '\'')) i++;   // "name": "Text"
            i = skip(i);
            if (i >= src.size() || src[i] != ':') continue;
            i = skip(i + 1);
            if (i >= src.size() || (src[i] != '"' && src[i] != '\'' && src[i] != '`')) continue;
            size_t e = src.find(src[i], i + 1);
            if (e != std::string::npos && e - i <= 200) out.push_back(src.substr(i + 1, e - i - 1));
        }
    return out;
}

// What the loader needs from Cinder (core/js.cpp; a stand-in in the test).
struct Host {
    // Runs the code. about: what describe() says of what it defined; problem: why it can't start, for the plugin's page.
    std::function<bool(const Plugin&, nlohmann::json& about, std::string& problem)> run;
    std::function<void(const std::string& name)> loaded;             // that plugin's code has run
    std::function<bool(const std::string& name)> on, has_switch;     // switched on; switched on or off by anybody
    std::function<bool(const std::string& name, bool on)> set_switch;   // false: can't be saved now
    std::function<bool()> flush;                                     // the settings are on the disk. False: they aren't
    std::function<void(const std::string& name)> drop;               // forget a plugin's settings
    std::function<bool(const std::string& name)> blocked;            // on Cinder's list of what this version of Discord broke
    std::function<std::string(const std::string& name)> why;         // ... and the reason, or ""
    std::function<bool(const std::string& text)> write_record;
    std::function<void()> changed;                                   // questions() has something new
    std::function<void(const std::vector<std::string>& names)> unload;   // stop these plugins of the user's and take them away
    std::function<void()> work;                                      // step() has something to do
    std::function<double()> clock;                                   // Unix time, seconds
    std::function<bool(const std::string& text)> write_note;         // user-plugins-running.json; "" takes it away. None: no notes
    std::function<double()> now;                                     // seconds, for that note
    std::function<bool()> dev;                                       // development mode: errors with the lines around them
    bool safe = false;                                               // every plugin is off for this start (core/safe_mode.h)
    std::function<unsigned(const std::string& name)> offs;           // how often it has been switched off. None: not counted
    std::function<bool(const std::string& name)> saved_on;           // ... and what its switch says: on isn't asked then
    std::function<const Ours*(const std::string& name)> ours;        // the files of Cinder's plugin with this name, or null
    std::function<bool(const std::string& name, const std::string& fn)> helper;   // ... whether its C++ has this function here
    std::function<bool(const std::string& name)> may_be_off;         // it, or a feature it can need, is off in this version of Discord
};

// Which user plugins run, what the user is asked, and what is remembered. Used on the JS thread or, before it
// starts, at startup.
class Loader {
public:
    struct Item {
        Plugin files;
        Load what;
        Question question;
        bool ran = false, allowed_now = false;   // allowed_now: in this session, so it runs from the next start
        std::set<std::string> defined;           // the plugins its code defined in this session
        std::string broken;                      // a zip that can't be used, a file that can't be read: why
        bool broken_zip = false;
        std::string loses;                       // Cinder has that plugin itself, and its own is used: why
        bool replacing = false;                  // the user allowed files.replaces
        // Why the files of a plugin that replaces one of Cinder's are left alone, and Cinder's is used. Same: nothing in them
        // differs from it. Choice: the user said so on its page. Misfit: they can't be used, `why` says what is missing.
        enum class Aside { No, Same, Choice, Misfit } aside = Aside::No;
        std::string why;
        bool left_out = false;                   // after a crash, still on: it doesn't run before its switch was off once
        std::string crashed;                     // Discord crashed with it, and the user is told: "start" or "soon"
        std::string problem;                     // why its code didn't get to its end, for its page only: it can have names in it
        bool gone = false;                       // its files are away, or newer ones run: it stays in the list, so the others keep their places
        bool go = false, live = false;           // step() runs it; without a question
        size_t old = kNone;                      // the same plugin with its files from before, which runs until this one does
        size_t source_change = 0;                // a folder and its zip can have the very same files
    };
    static constexpr size_t kNone = (size_t)-1;
    Loader() = default;
    explicit Loader(Host h) : host(std::move(h)) {}
    Host host;
    Record record;
    std::vector<Item> items;
    nlohmann::json stubs = nlohmann::json::array();   // describe()-like entries of the plugins that are not loaded
    std::vector<size_t> stub_of;                      // ... and whose they are
    std::map<std::string, size_t> by_name;            // the name on the Plugins page -> items
    std::set<std::string> seen_on;                    // the plugins that were on when their switch was last looked at
    std::map<std::string, unsigned> offs_seen;        // ... and how often they had been switched off
    std::map<std::string, std::string> notes;         // Disk::notes
    std::set<std::string> own;                        // the names of Cinder's own plugins, from before any file here ran
    std::map<std::string, std::string> own_versions;  // ... their versions, where they have one
    std::set<std::string> fixed{"Settings", "Updater", "NoTrack"};   // ... those that nothing can replace
    std::string own_version(const std::string& name) const {
        auto it = own_versions.find(name);
        return it == own_versions.end() || version_of(it->second).empty() ? "1.0.0" : it->second;
    }
    // Cinder's own plugin of this name is the one that is used: there is none of the user's in its place.
    bool is_own(const std::string& name) const {
        return own.count(name) && std::none_of(items.begin(), items.end(), [&](const Item& u) { return in_place(u, name); });
    }

    void load(const Disk& d, int& loaded, int& failed) {
        if (!d.listed) vp_log("js: the user plugins folder could not be read to its end");
        if (!d.unseen.empty()) vp_log("js: links that lead nowhere or folders without permission in the user plugins folder: %d", (int)d.unseen.size());
        Start s = begin(d, host.on);
        record = std::move(s.record);
        // (one that nobody has heard of isn't worth a word: Emacs makes such a link beside every file)
        for (const Broken& b : d.away) if (known(b)) s.broken.push_back(b);
        root = d.folder;
        asks = d.ask;
        bool revoked = false;
        if (!host.safe && host.dev && !host.dev())
            for (auto& entry : record.plugins) if (entry.is_object() && entry.erase("live")) revoked = true;
        notes = d.notes;
        for (auto& [files, what] : s.plugins) items.push_back({std::move(files), what, {}});
        for (size_t i = 0; i < s.broken.size(); i++) {
            items.push_back(unusable(s.broken[i], s.broken[i].number ? s.broken[i].number : (int)(d.keys.size() + i + 1)));
        }
        // A second plugin must not overwrite the only evidence of a crash when
        // recovery could not be saved. Retry from the original note next start.
        if (!host.safe && (d.note_unreadable || !d.note.empty())) {
            recovery_pending = d.note_unreadable || !d.listed || (d.ask && d.record_exists && !s.keep) || !leave_out(suspects(d.note, record), d.unseen);
            if (recovery_pending) {
                host.safe = true;
                vp_log("js: JS user plugins are off for this start because crash recovery is incomplete");
            }
        }
        for (Item& u : items) { adopt(u.files); look_live(u); look_for_ours(u, d.ask); }
        if (d.ask && s.keep && !host.safe) for (const Item& u : items) look_for_update(u);
        for (Item& u : items) {
            number_of[u.files.key] = number(u);
            next_number = std::max(next_number, number(u) + 1);
            if (host.safe) u.what = Load::Held;   // none runs, none is asked about, and nothing is written about them
            if ((u.what == Load::Run || u.what == Load::Off) && !held_by(u).empty()) u.what = Load::Held;
            if (u.what == Load::Run || u.what == Load::Off) restore_off(u);
            if (u.loses.empty() && u.broken.empty() && u.what == Load::Run) { (run(u) ? loaded : failed)++; continue; }
            if (!u.broken.empty()) failed++;
            card(u);
        }
        idle();
        if (revoked && s.keep) save_revocation();
        else if (!host.safe && s.keep && dump(record) != d.record) save();
        keeps = s.keep;
    }

    // The folder has changed while Discord runs. s: begin() of what is there now, whose files were read ahead. True: page()
    // has something new. Files that changed run after an answer, and until then those from before do: step() has the turn.
    bool refresh(Start s, const Disk& d) {
        if (host.safe || !d.listed) return false;
        keeps = keeps || s.keep;
        const std::string was = dump(record);
        bool news = false;
        std::set<std::string> there;
        for (const auto& [p, what] : s.plugins) there.insert(p.key);
        for (const Broken& b : s.broken) there.insert(b.name);
        // (what runs goes on when its link leads nowhere, and stops when it has a card that says why)
        auto still = [&](const std::string& key) {
            return there.count(key) || (under(d.unseen, key) && std::none_of(s.broken.begin(), s.broken.end(), [&](const Broken& b) { return key.compare(0, b.folder.size(), b.folder) == 0; }));
        };
        for (size_t i = 0; i < items.size(); i++)
            if (!items[i].gone && !still(items[i].files.key)) { vp_log("js: user plugin %d: its files are gone", number(items[i])); take_away(i); news = true; }
        forget_missing(record, d.keys, s.broken, d.unseen);
        if (notes != d.notes) { notes = d.notes; news = true; }
        for (const Broken& b : s.broken) {
            const size_t i = find(b.name);
            if (i != kNone && items[i].broken == b.why) continue;
            for (size_t k = 0; k < items.size(); k++) if (!items[k].gone && items[k].files.key == b.name) take_away(k);   // (and a change of it that waits)
            items.push_back(unusable(b, number_for(b.name)));
            card(items.back());
            news = true;
        }
        for (auto& [p, unused] : s.plugins) {
            size_t i = find(p.key), newer = kNone;
            for (size_t k = 0; k < items.size(); k++) if (i != kNone && !items[k].gone && items[k].old == i) newer = k;
            // The folder wins over a zip. Keep the current target for Remove even
            // while a change waits for approval or the files are identical.
            for (const size_t at : {i, newer}) if (at != kNone) {
                Item& u = items[at];
                if (u.files.item == p.item && u.files.zip == p.zip) continue;
                u.files.item = p.item;
                u.files.zip = p.zip;
                u.source_change++;
                news = true;
            }
            // (too big to be checked: it has no hash, and is asked about once)
            if (i != kNone && items[newer == kNone ? i : newer].files.hash == p.hash) continue;
            if (newer != kNone) {
                // A failed live edit left the former code running. On an exact
                // undo, keep the checksum of that already approved code, too.
                const Item& edit = items[newer];
                if (edit.live && !edit.ran && !edit.question.open && !edit.problem.empty() &&
                    items[i].files.hash == p.hash && !p.hash.empty()) {
                    auto& e = record.plugins[p.key];
                    if (flag_of(e, "allowed") && !flag_of(e, "fresh") && text_of(e, "sha256") == edit.files.hash)
                        now_about(e, p);
                }
                take_away(newer);
            }
            news = true;
            if (i != kNone && items[i].files.hash == p.hash) continue;   // as it was before
            p.number = number_for(p.key);
            put(std::move(p), i);
        }
        if (keeps && dump(record) != was) save();
        if (news) host.changed();   // removing or reverting a file can close its question
        return news;
    }

    // Files that came or changed while Discord runs. old: the same plugin with its files from before, or kNone.
    void put(Plugin p, size_t old) {
        Item u{moved(std::move(p), root, ++version), Load::Waiting, {}};
        u.what = decide(record, u.files, host.on);
        if (u.what == Load::Ask && !asks && !u.files.hash.empty()) u.what = Load::Run;
        adopt(u.files);
        look_live(u);
        look_for_ours(u, asks);
        if ((u.what == Load::Run || u.what == Load::Off) && !held_by(u).empty()) u.what = Load::Held;
        const bool runs = old != kNone && items[old].ran && (u.what == Load::Ask || u.what == Load::Run) &&
            std::any_of(items[old].defined.begin(), items[old].defined.end(), host.on);
        if (runs) u.old = old;
        else if (old != kNone) take_away(old);
        items.push_back(std::move(u));
        Item& now = items.back();
        if (now.what == Load::Run) {
            vp_log("js: user plugin %d %s, running it", number(now), now.live ? "changed" : "is there");
            now.go = true;
            wake();
        } else if (runs) ask(now);
        else card(now);
    }

    // ---- a plugin of Cinder's that the user's files replace, in whole or in part. One rule: what the user said yes to is used,
    // everything else is Cinder's.
    struct Swap {
        std::string says, button, details;   // for its page: a sentence, what the button does ("" without one), the rest in lines
        bool mine = false;                   // the user's runs
    };
    Swap swap_of(const std::string& name) const {
        Swap s;
        size_t i = replacer(name);
        if (i == kNone || host.safe) return s;
        s.mine = !is_own(name);
        if (s.mine) for (size_t k = 0; k < items.size(); k++) if (in_place(items[k], name)) i = k;
        const Item& u = items[i];
        if (u.aside == Item::Aside::Same) return s;
        const bool parts = !u.files.filled.empty();
        s.says = s.mine ? parts ? "You changed parts of this plugin. Everything else is Cinder's." : "You replaced this plugin. Yours is used."
               : u.aside == Item::Aside::Misfit ? "Your version can't be used right now. Cinder's is used instead." : "Cinder's is used. Your files are still there.";
        if (s.mine || u.aside != Item::Aside::Misfit) s.button = s.mine ? "Use Cinder's" : "Use Mine";
        std::string yours, cinders;
        for (const auto& [path, src] : u.files.files) {
            std::string& to = u.files.filled.count(path_in(u.files, path)) ? cinders : yours;
            to += (to.empty() ? "" : ", ") + plugin_notes::short_name(shown_path(u.files, path));
        }
        auto line = [&](const std::string& text) { if (!text.empty()) s.details += (s.details.empty() ? "" : "\n") + text; };
        line(u.why);
        if (!yours.empty()) line("Your files: " + plugin_notes::short_text(yours, 400, 0));
        if (!cinders.empty()) line("Cinder's files: " + plugin_notes::short_text(cinders, 400, 0));
        const auto theirs = own_versions.find(name);
        const std::string version = u.files.replaces.at(name);
        if (!parts && !version.empty()) line("Your version: " + plugin_notes::short_name(version) + (theirs == own_versions.end() || theirs->second.empty() ? "" : ". Cinder's: " + theirs->second));
        if (u.files.cpp) line("Its C++ changes when you restart Discord.");
        return s;
    }
    // "Use Mine" and "Use Cinder's" on its page. Files that the user hasn't allowed are asked about first. False: it can't be saved.
    bool use(const std::string& name, bool mine) {
        const size_t i = replacer(name);
        if (i == kNone || host.safe) return false;
        const std::string key = items[i].files.key;
        Record before = record;
        nlohmann::json& e = record.plugins[key];
        if (!e.is_object()) e = nlohmann::json::object();
        if (mine) e.erase("ours"); else e["ours"] = true;
        if (mine && names_of(e).empty()) e.erase("cut");   // (tried again after a crash)
        if (!save()) { record = std::move(before); return false; }
        Plugin p = unmoved(items[i].files, root);
        for (size_t k = 0; k < items.size(); k++) if (!items[k].gone && items[k].files.key == key) take_away(k);
        put(std::move(p), kNone);
        if (Item& now = items.back(); mine && now.what == Load::Waiting) {
            now.what = Load::Ask;
            ask(now);
        }
        host.changed();
        refreshed = true;
        wake();
        return true;
    }

    // One that may run now and hasn't had its turn: its files, to translate them ahead. Else nullptr.
    const Plugin* waits() const {
        for (const Item& u : items) if (u.go && !u.gone) return &u.files;
        return nullptr;
    }
    struct Step {
        bool any = false, ok = false, live = false, kept = false;   // kept: the files from before still run
        std::string name, problem;
        std::vector<std::string> names;                             // the plugins to start
    };
    // Runs that one. Afterwards page() has something new.
    Step step() {
        Step s;
        for (size_t i = 0; i < items.size() && !s.any; i++) {
            Item& u = items[i];
            if (!u.go || u.gone) continue;
            u.go = false;
            s.any = true;   // (or it has a card that says why not)
            if (u.live && !u.allowed_now && !live_now(u.files)) {
                u.live = false;
                u.what = Load::Ask;
                auto& entry = record.plugins[u.files.key];
                entry.erase("live");
                entry["allowed"] = false;
                save_revocation();
                ask(u);
                continue;
            }
            u.what = Load::Run;
            look_for_ours(u, asks);   // (the answer says what it may replace)
            if (u.what == Load::Run && !held_by(u).empty()) u.what = Load::Held;
            if (u.what != Load::Run) {
                if (u.old != kNone) take_away(u.old);
                drop_card(i);
                card(u);
                continue;
            }
            s.live = u.live;
            const size_t old = u.old;
            if (old != kNone) u.files.before.assign(items[old].defined.begin(), items[old].defined.end());
            else drop_card(i);
            const std::vector<std::string> names = names_of(entry_of(record, u.files.key));
            s.name = plugin_notes::short_name(!names.empty() ? names[0] : u.files.key.substr(0, u.files.key.find('/')));
            s.ok = run(u);
            idle();
            s.kept = !s.ok && old != kNone;
            s.problem = u.problem;
            u.allowed_now = false;
            for (const auto& [n, k] : by_name) if (k == i) { s.names.push_back(n); begun.erase(n); }
            if (s.ok && !s.names.empty()) s.name = plugin_notes::short_name(s.names[0]);
            save();
        }
        return s;
    }

    // Live reload: whether this plugin of the user's can have it, whether it does, and the switch.
    // What of the plugins folder that plugin is, or "", and the others in it.
    std::string item_of(const std::string& name) const {
        const size_t i = index_of(name);
        return i == kNone ? "" : items[i].files.item;
    }
    std::vector<std::string> beside(const std::string& name) const {
        std::vector<std::string> out;
        const std::string item = item_of(name);
        if (!item.empty()) for (const auto& [n, i] : by_name) if (n != name && items[i].files.item == item) out.push_back(n);
        return out;
    }
    // A name alone can refer to a different file by the time a user clicks.
    // Reloaded items get a new position even when their name stays the same.
    std::string removal_key(const std::string& name) const {
        const size_t at = index_of(name);
        if (at == kNone || items[at].gone || item_of(name).empty()) return "";
        auto snapshot = nlohmann::json::array({name, at, item_of(name), beside(name), items[at].source_change});
        // An older version may still be running while the new file awaits approval.
        for (size_t i = 0; i < items.size(); ++i)
            if (!items[i].gone && items[i].old == at) snapshot.push_back(i);
        return snapshot.dump();
    }
    // Where it was downloaded from, or "".
    std::string link_of(const std::string& name) const {
        auto it = by_name.find(name);
        if (it == by_name.end()) return "";
        const Plugin& p = items[it->second].files;
        // Downloads are files. A folder may share the saved key of a linked zip.
        if (!p.zip && p.key.find('/') != std::string::npos) return "";
        return text_of(entry_of(record, p.key), "link");
    }
    // The file at this place came from there. Whether it runs is asked as ever.
    void clear_link(const std::string& key) {
        auto it = record.plugins.find(key);
        if (it != record.plugins.end() && it->is_object() && it->erase("link")) save();
    }
    void set_link(const std::string& key, const std::string& url) {
        nlohmann::json& e = record.plugins[key];
        if (!e.is_object()) e = nlohmann::json::object();
        e["link"] = url;
        e.erase("live");
        save();
    }
    bool can_live(const std::string& name) const {
        if (host.safe) return false;
        auto it = by_name.find(name);
        return it != by_name.end() && host.dev && host.dev() && items[it->second].broken.empty() && items[it->second].loses.empty() &&
               may_live(items[it->second].files, entry_of(record, items[it->second].files.key)) &&
               flag_of(entry_of(record, items[it->second].files.key), "allowed");
    }
    bool live(const std::string& name) const { return can_live(name) && live_now(items[by_name.at(name)].files); }
    bool revoke_live() {
        if (host.safe && !recovery_pending) return true;
        bool changed = false;
        for (auto& entry : record.plugins) if (entry.is_object() && entry.erase("live")) changed = true;
        return !changed || save_revocation();
    }
    bool retry_revocation() {
        if (!retry_live_save) return true;
        retry_live_save = false;
        return save();
    }
    bool set_live(const std::string& name, bool on) {
        if (on && !can_live(name)) return false;
        auto it = by_name.find(name);
        if (it == by_name.end()) return false;
        const std::string key = items[it->second].files.key;
        nlohmann::json& e = record.plugins[key];
        if (!on) {
            e.erase("live");
            return save_revocation();
        }
        e["live"] = host.clock();
        if (!save()) { e.erase("live"); return false; }
        // A change that waits for its answer has it now.
        for (Item& u : items) if (!u.gone && u.files.key == key && u.question.open) {
            u.what = Load::Ask;
            look_live(u);
            look_for_ours(u, true);
            if (u.what != Load::Run) continue;
            u.question.open = false;
            host.changed();
            u.go = true;
            wake();
        }
        return true;
    }

    // The files of a plugin that is still there, or that waits: their code can still be asked for.
    bool uses(const std::string& path) const {
        return std::any_of(items.begin(), items.end(), [&](const Item& u) { return !u.gone && u.files.files.count(path); });
    }

    bool known(const Broken& b) const {
        for (const auto& [key, e] : record.plugins.items()) if (key == b.name || key.compare(0, b.folder.size(), b.folder) == 0) return true;
        return false;
    }
    static Item unusable(const Broken& b, int number) {
        Item u{{b.name, "", {}, "", number}, Load::Held, {}};
        u.files.item = b.zip ? b.name : b.name.substr(0, b.name.find('/'));
        u.broken = b.why;
        u.broken_zip = b.zip;
        return u;
    }

    // The card of a plugin that is not loaded, and what follows from why it isn't.
    void card(Item& u) {
        const size_t me = &u - items.data();
        auto plain = [&](const char* description, const std::string& off) {
            by_name.emplace(u.files.key, me);
            stub(me, {{"name", u.files.key}, {"fileName", true}, {"authors", nlohmann::json::array()}, {"description", description}, {"off", off}});
        };
        if (u.what == Load::Held && u.replacing && names_of(entry_of(record, u.files.key)).empty()) u.replacing = false;   // (nothing says what it looks like)
        if (!u.files.replaces.empty() && !u.replacing && u.loses.empty() && u.broken.empty() && (!host.safe || u.aside != Item::Aside::No)) {
            // Cinder's is used: its own card says the rest (swap_of).
            if (u.what == Load::Ask) ask(u);
            else vp_log("js: user plugin %d is for one of Cinder's, which is used", number(u));
        } else if (!u.loses.empty()) {
            plain("A file in your plugins folder.", u.loses);
            vp_log("js: user plugin %d is not used, Cinder has that plugin itself", number(u));
        } else if (!u.broken.empty() && !u.broken_zip) {
            plain(plugin_file(u.files.key) ? "A file in your plugins folder." : "It is in your plugins folder.", u.broken);
            vp_log("js: user plugin %d can't be read, its page says why", number(u));
        } else if (!u.broken.empty()) {
            plain("A zip in your plugins folder.", "Cinder can't use this zip: " + u.broken);
            vp_log("js: user plugin %d is a zip that can't be used, its page says why", number(u));
        } else {
            const nlohmann::json e = entry_of(record, u.files.key);
            const std::vector<std::string> known = names_of(e);
            // (a name of Cinder's is only its name while it is allowed to replace that one)
            const bool ours = std::any_of(known.begin(), known.end(), [&](const std::string& n) { return own.count(n) && !in_place(u, n); });
            nlohmann::json about = known.empty() || ours ? nlohmann::json::array({{
                {"name", u.files.key}, {"fileName", true}, {"authors", nlohmann::json::array()},
                {"description", u.what == Load::Held || u.what == Load::Off ? "A file in your plugins folder." :
                    "A file in your plugins folder that Cinder doesn't run, because you haven't allowed it. Switch it on to be asked."},
            }}) : e["about"];
            bool any = false;
            for (nlohmann::json& a : about) {
                std::string name = text_of(a, "name");
                a.erase("off");
                if (host.safe) a["enabledByDefault"] = flag_of(e, "allowed") && (flag_of(e, "fresh") || flag_of(e, "turnOn"));   // on without a switch of its own yet
                else if (u.what == Load::Held) a["off"] = off_text(u);
                any = any || host.on(name);
                by_name.emplace(name, me);
                stub(me, a);
            }
            u.question.looked(any);   // a switch that is on now is no second reason to ask
            if (u.what == Load::Ask) {
                ask(u);
                if (u.files.hash.empty()) record.plugins[u.files.key] = {{"big", true}};
            } else vp_log("js: user plugin %d is %s", number(u), !u.crashed.empty() ? "left out, Discord crashed with it" : host.safe ? "off for this start, not loaded"
                          : u.what == Load::Held ? "off in this version of Discord, not loaded"
                          : u.what == Load::Off ? "off, not loaded" : "not allowed, not loaded");
        }
    }

    // Around the start() of a plugin whose file ran. True: its start is written down, call idle() after it.
    bool starting(const std::string& name) {
        auto it = by_name.find(name);
        if (it == by_name.end() || !items[it->second].ran) return false;
        if (!host.on(name)) return begun.erase(name), false;
        if (!host.write_note || !begun.insert(name).second) return false;
        busy(items[it->second]);
        return true;
    }
    void idle() {
        if (!host.write_note || running.empty()) return;
        running.clear();
        since = host.now();
        write_note();
    }
    // Now and then: nothing crashed for a while, so what started is no suspect any more.
    void quiet() {
        if (clear_attempts && running.empty() && recent.empty() && host.now() >= clear_after) {
            --clear_attempts;
            if (host.write_note("")) clear_attempts = 0;
            else clear_after = host.now() + 1;
        }
        if (recent.empty() || !running.empty() || host.now() - since < kQuiet) return;
        bool news = false;
        for (const std::string& key : recent)
            if (record.plugins.contains(key) && flag_of(record.plugins[key], "allowed") && !flag_of(record.plugins[key], "quiet")) record.plugins[key]["quiet"] = news = true;
        recent.clear();
        write_note();
        if (news) save();
    }

    // Too many errors in too short a time: switched off, with the last one on its page. False: it is none of the user's.
    bool cut(const std::string& name, const std::string& text) {
        auto it = by_name.find(name);
        if (it == by_name.end() || !items[it->second].ran || !host.on(name)) return false;
        Item& u = items[it->second];
        record.plugins[u.files.key]["cut"][name] = {{"why", "errors"}, {"text", plugin_notes::short_text(text, 200, 0)}};
        host.set_switch(name, false);
        host.flush();
        save();
        vp_log("js: user plugin %d: switched off, too many errors", number(u));
        return true;
    }

    // Every plugin there is, for the page and the hooks. ours: what describe() said of Cinder's own before the first file
    // here ran. now: what it says since. A file that ran shares the engine with that function and can change what it says,
    // so of the user's plugins only new names count, each once, and none of them says that it is Cinder's ("user" is set
    // here). Each file that ran has a card. ours is no list when that call failed: then by_name tells them apart.
    nlohmann::json page(const nlohmann::json& ours, const nlohmann::json& now) {
        using nlohmann::json;
        json out = json::array();
        std::set<std::string> taken, users;
        auto add_own = [&](json p) {
            std::string name = text_of(p, "name");
            if (!good_name(name) || !taken.insert(name).second) return;
            p["user"] = false;
            out.push_back(std::move(p));
        };
        auto add_user = [&](json p, bool loaded) {
            std::string name = text_of(p, "name");
            if (taken.count(name)) return false;
            if (p.is_object()) for (const char* k : {"privacy", "security"}) if (p.contains(k)) {   // one that is no text costs the note, not the plugin
                json texts = json::array();
                if (p[k].is_array()) for (const json& t : p[k]) if (t.is_string()) texts.push_back(t);
                if (texts.empty() && !(p[k].is_array() && p[k].empty())) p.erase(k);
                else p[k] = std::move(texts);
            }
            // (ids of another type cost the ids, not the plugin)
            if (p.is_object() && p.contains("authorIds") && !(p["authorIds"].is_array() && std::all_of(p["authorIds"].begin(), p["authorIds"].end(), [](const json& x) { return x.is_string(); })))
                p.erase("authorIds");
            if (!valid_about(p)) return false;
            for (const char* k : {"authors", "options", "menus", "flux", "gateway"}) if (!p.contains(k)) p[k] = json::array();
            for (const char* k : {"required", "hidden"}) p[k] = false;
            p["enabledByDefault"] = host.safe && !loaded && flag_of(p, "enabledByDefault");   // (load() says it, for a start with every plugin off)
            p["user"] = true;
            p["loaded"] = loaded;
            taken.insert(name);
            users.insert(name);
            out.push_back(std::move(p));
            return true;
        };
        if (ours.is_array()) for (const json& p : ours) if (std::string name = text_of(p, "name"); !own.count(name) || is_own(name)) add_own(p);
        if (now.is_array()) for (json p : now) {
            if (!p.is_object()) continue;
            const std::string name = text_of(p, "name");
            auto it = by_name.find(name);
            if (!ours.is_array() && it == by_name.end()) { add_own(std::move(p)); continue; }
            // The name of a file that hasn't run, or of a plugin in it, is that file's: its switch is under it, and so is its card.
            if (it != by_name.end() ? !items[it->second].ran :
                std::any_of(items.begin(), items.end(), [&](const Item& u) { return !u.gone && u.files.key == name; })) continue;
            p.erase("fileName");
            if (p.contains("off") && !(host.may_be_off && host.may_be_off(name))) p.erase("off");   // (a card that is off has no switch)
            add_user(std::move(p), true);
        }
        for (const json& p : stubs) {
            if (add_user(p, false)) continue;
            // As definePlugin: a name is taken once, and the switch on the page is the other one's.
            if (auto it = by_name.find(text_of(p, "name")); it != by_name.end() && !items[it->second].ran) by_name.erase(it);
        }
        bool changed = false;
        for (size_t i = 0; i < items.size(); i++) {
            Item& u = items[i];
            if (!u.ran || u.gone) continue;
            bool shown = std::any_of(by_name.begin(), by_name.end(), [&](const auto& n) { return n.second == i && users.count(n.first) > 0; });
            const json e = entry_of(record, u.files.key);
            // (every name it is remembered by: one that is on keeps the file running, so its switch has to be there)
            if (e.is_object() && e.contains("about") && e["about"].is_array()) for (const json& a : e["about"]) {
                const std::string name = text_of(a, "name");
                if (auto it = by_name.find(name); it != by_name.end() && it->second != i) continue;
                if (!add_user(a, u.defined.count(name) > 0)) continue;
                by_name[name] = i;
                shown = true;
            }
            if (shown) continue;
            // Nothing it is remembered by can be shown, so from now on it is remembered by its file's name.
            add_user(file_card(u.files.key), false);   // (js.cpp logs the name of what is loaded)
            const std::vector<std::string> names = names_of(e);
            if (std::any_of(names.begin(), names.end(), host.on)) host.set_switch(u.files.key, true);
            by_name[u.files.key] = i;
            if (host.on(u.files.key)) seen_on.insert(u.files.key);
            json& r = record.plugins[u.files.key];
            if (!r.is_object()) r = {{"sha256", u.files.hash}, {"allowed", true}};
            r["about"] = json::array({file_card(u.files.key)});
            changed = true;
        }
        if (changed) { host.flush(); save(); }
        return out;
    }

    std::string own_note(const std::string& name, const Item& u) const {
        if (recovery_pending) return "Cinder could not finish crash recovery. Check folder permissions and free space, then restart Discord.";
        return plain_note(name, u);
    }
    std::string plain_note(const std::string& name, const Item& u) const {
        const size_t me = &u - items.data();
        for (const Item& n : items) if (!n.gone && n.old == me && !n.go)
            return n.problem.empty() ? plugin_notes::short_name(name) + "'s files have changed. Until you allow the new ones, the ones from before keep running."
                : plugin_notes::short_name(name) + "'s files have changed, and the new ones have an error. The ones from before keep running. " + n.problem +
                      (host.dev && host.dev() ? lines_around(n.files, n.problem) : "");
        if (!u.problem.empty()) return plugin_notes::short_name(name) + " can't start: " + u.problem + (host.dev && host.dev() ? lines_around(u.files, u.problem) : "");
        const nlohmann::json e = entry_of(record, u.files.key);
        if (const nlohmann::json c = cut_of(e, name); c.is_object()) {
            const std::string who = plugin_notes::short_name(name), why = text_of(c, "why"), text = text_of(c, "text");
            if (why == "start") return who + " is switched off: Discord crashed while it was starting. Switch it on to try again.";
            if (why == "soon") return who + " is switched off: Discord crashed soon after it started, so it may be the reason. Switch it on to try again.";
            return who + " is switched off: it had 5 errors or timeouts within a minute." + (text.empty() ? "" : " The last one: " + text);
        }
        if (e.is_object() && e.contains("about") && e["about"].is_array()) for (const auto& a : e["about"])
            if (text_of(a, "name") == name && flag_of(a, "patches"))
                return "Parts of this plugin change Discord's web app. They do nothing in Discord's new app.";
        if (!u.ran && !u.allowed_now && u.broken.empty() && u.loses.empty() && !names_of(e).empty() && text_of(e, "sha256") != u.files.hash)
            return "Its files have changed since you allowed them. Cinder asks you before they run.";
        return "";
    }

    // What the page says about a plugin of the user's besides its own words, or "": why its file can't start, and that Cinder
    // doesn't do what it declares for Discord's web app.
    std::string page_note(const std::string& name) const {
        auto it = by_name.find(name);
        if (it == by_name.end()) return "";
        const Item& u = items[it->second];
        const auto more = notes.find(u.files.key);
        const std::string note = own_note(name, u);
        return more == notes.end() ? note : note + (note.empty() ? "" : " ") + more->second;
    }

    // Before the plugin of this name starts or stops: one whose code has not run is loaded or asked about when it is switched on.
    void sync(const std::string& name) {
        auto it = by_name.find(name);
        if (it == by_name.end()) return;
        Item& u = items[it->second];
        if (host.safe) {
            if (host.has_switch(name) && !host.saved_on(name)) kept_off(u);
            return;
        }
        bool on = false;
        for (const auto& [n, i] : by_name) on = on || (i == it->second && n != name && host.on(n));
        const unsigned count = host.offs ? host.offs(name) : 0;
        if (std::exchange(offs_seen[name], count) != count && host.on(name)) {   // off and on again since the last look
            if (seen_on.erase(name) && !host.blocked(name)) switched_off(u);
            begun.erase(name);
            if (!on) u.left_out = u.question.on = false;
        }
        if (host.on(name)) {
            on = true;
            if (seen_on.insert(name).second && !u.left_out) switched_on(u, name);
        } else if (seen_on.erase(name) && !host.blocked(name)) switched_off(u);
        if (!on) u.left_out = false;
        if (host.on(name) && !u.left_out && cut_of(entry_of(record, u.files.key), name).is_object()) {   // tried again
            uncut(record.plugins[u.files.key], name);
            save();
        }
        if (u.ran || u.allowed_now || u.left_out || u.what == Load::Held) return;
        const bool now_on = u.question.looked(on);
        if (!on) return;
        if (u.what == Load::Off) {
            vp_log("js: user plugin %d: switched on, loading it", number(u));
            // The stub can predate an edit made while the plugin was off.
            // Replace it and refresh settings and subscriptions after this pass.
            drop_card(it->second);
            if (run(u)) {
                save();
                loaded_late.insert(u.defined.begin(), u.defined.end());
            }
            idle();
            refreshed = true;
            wake();
        } else if (now_on) ask(u);
    }

    // The files sync(name) would run now, else nullptr: what can be done ahead without holding anything up is.
    const Plugin* runs_next(const std::string& name) const {
        auto it = by_name.find(name);
        if (it == by_name.end() || host.safe || !host.on(name)) return nullptr;
        const Item& u = items[it->second];
        return u.ran || u.allowed_now || u.left_out || u.what != Load::Off ? nullptr : &u.files;
    }

    // The user's answer for exactly these files. After a yes they run at the next step(). False when there is no such question, or when it could not
    // be saved: then a yes counts for nothing.
    bool answer(const std::string& key, const std::string& hash, bool yes) {
        if (hash.empty()) return false;
        for (size_t me = 0; me < items.size(); me++) {
            Item& u = items[me];
            if (!u.question.open || u.gone || u.files.key != key || u.files.hash != hash) continue;
            u.question.open = false;
            Record before = record;
            userplugins::answer(record, key, hash, yes);
            // Allow approves the changed file. A sibling that the user switched off
            // stays off, including when turnOn has to retry a settings write later.
            std::set<std::string> keep_off;
            if (yes) {
                const auto names = names_of(record.plugins[key]);
                if (names.size() > 1) for (const auto& name : names)
                    if (host.has_switch(name) && !host.saved_on(name)) keep_off.insert(name);
                if (!keep_off.empty()) record.plugins[key]["keepOff"] = keep_off;
            }
            now_about(record.plugins[key], u.files);
            for (const auto& [name, version] : u.files.replaces) if (yes) {
                record.plugins[key]["replaces"].push_back(name);
                record.plugins[key]["turnOn"] = true;   // (the switch it shares with Cinder's may be off)
            }
            if (yes && !u.files.replaces.empty()) record.plugins[key]["base"] = base_of(u.files);
            bool saved = save();
            if (!saved) {
                record = std::move(before);
                // The version from before goes on running, so the new files still wait for an answer.
                u.question.open = yes && u.old != kNone;
            } else {
                u.allowed_now = u.go = yes;
                u.what = Load::Waiting;
            }

            bool set = false, kept = true;
            for (const auto& [name, i] : by_name)
                if ((&items[i] == &u || i == u.old) && (saved || !yes) && host.has_switch(name)) {
                    if (keep_off.count(name) || (!yes && u.files.replaces.count(name))) continue;   // (Cinder's goes on under that switch)
                    kept = host.set_switch(name, yes) && kept;
                    set = true;
                    if (host.on(name)) seen_on.insert(name);
                }
            if (saved && yes && set && !(host.flush() && kept)) {   // else the next start finds it switched off
                record.plugins[key]["turnOn"] = true;
                save();
            }
            if (!yes && u.old != kNone) {   // then those from before don't run either
                const size_t old = std::exchange(u.old, kNone);
                take_away(old);
                card(u);
                refreshed = true;
            }
            if (!u.files.replaces.empty()) refreshed = true;   // (the page of Cinder's says what is used)
            if (u.go || refreshed) wake();
            vp_log("js: user plugin %d: %s%s", number(u), yes ? "allowed" : "kept off",
                   saved ? "" : u.question.open ? " (not saved, so the version from before goes on)" : " (not saved, so it is off)");
            return saved;
        }
        return false;
    }

    // Whether these files wait for an answer while the version from before runs.
    bool old_runs(const std::string& key) const {
        return std::any_of(items.begin(), items.end(), [&](const Item& u) { return u.question.open && !u.gone && u.old != kNone && u.files.key == key; });
    }

    // [{ key, sha256, file, name, multiple, changed, count, problem, replaces: [name] }]. With a problem it is no question. "big": this one never runs.
    // "start", "soon": Discord crashed with it, so it was switched off.
    nlohmann::json questions() const {
        nlohmann::json out = nlohmann::json::array();
        for (const Item& u : items) {
            if (!u.question.open && u.crashed.empty()) continue;
            const nlohmann::json e = entry_of(record, u.files.key);
            // The entry key inside a zip looks like a folder. Show what the user actually added, including the suffix on a long zip name.
            const std::string& item = u.files.item;
            std::string file = plugin_notes::short_name(item.empty() ? u.files.key.substr(0, u.files.key.find('/')) : item);
            if (u.files.zip && item.size() > 4 && file.size() >= 3 && file.compare(file.size() - 3, 3, "...") == 0) {
                file = plugin_notes::short_text(item, 55, 0);
                file.replace(file.size() - 3, 3, "\u2026" + item.substr(item.size() - 4));
            }
            std::string shown;
            // They stand in the question above what allowing it means, so they can't push that away.
            std::vector<std::string> names = names_of(e);
            const bool ran = !names.empty();   // (what it defines is known once it ran, so after a yes)
            for (const auto& [n, version] : u.files.replaces) if (std::find(names.begin(), names.end(), n) == names.end()) names.push_back(n);
            for (size_t i = 0; i < names.size() && i < 5; i++) shown += (shown.empty() ? "" : ", ") + plugin_notes::short_name(names[i]);
            if (names.size() > 5) shown += " and " + std::to_string(names.size() - 5) + " more";
            nlohmann::json replaces = nlohmann::json::array();
            for (const auto& [n, version] : u.files.replaces) replaces.push_back(n);
            out.push_back({{"key", u.files.key}, {"sha256", u.files.hash}, {"replaces", std::move(replaces)}, {"names", names}, {"file", file}, {"name", shown.empty() ? file : shown},
                           {"multiple", names.size() > 1}, {"changed", ran && text_of(e, "sha256") != u.files.hash}, {"count", u.question.count},
                           {"aside", u.aside != Item::Aside::No}, {"problem", !u.question.open ? u.crashed : u.files.hash.empty() ? "big" : ""},
                           {"bigFile", u.files.big.empty() ? "" : plugin_notes::short_name(shown_path(u.files, u.files.big))}});
            // Identical bytes can come from different items. Switching back must not revive an earlier click either.
            if (u.question.open) out.back()["source"] = std::to_string(&u - items.data()) + "/" + std::to_string(u.source_change);
        }
        return out;
    }

    bool refreshed = false;   // page() has something new without a step()
    std::vector<std::string> updated;    // the user's that stand in for something that this update of Cinder changed: said once
    std::set<std::string> loaded_late;   // loaded on first enable, check their host features again

private:
    bool recovery_pending = false;
    bool keeps = false;       // the record may be written
    bool asks = true;
    std::string root;         // the user plugins folder
    int version = 0, next_number = 1;
    std::map<std::string, int> number_of;
    int number_for(const std::string& key) {
        const auto [it, added] = number_of.emplace(key, next_number);
        if (added) next_number++;
        return it->second;
    }
    // The plugin of these files that is there: the one that runs, when newer files of it wait.
    size_t find(const std::string& key) const {
        for (size_t i = 0; i < items.size(); i++) if (!items[i].gone && items[i].old == kNone && items[i].files.key == key) return i;
        return kNone;
    }
    void wake() const { if (host.work) host.work(); }
    void stub(size_t i, nlohmann::json a) {
        stubs.push_back(std::move(a));
        stub_of.resize(stubs.size(), i);
    }
    // Its names and its cards away.
    void drop_card(size_t i) {
        for (auto it = by_name.begin(); it != by_name.end();) {
            if (it->second != i) { ++it; continue; }
            begun.erase(it->first);
            seen_on.erase(it->first);
            it = by_name.erase(it);
        }
        for (size_t k = stub_of.size(); k-- > 0;) if (stub_of[k] == i && k < stubs.size()) { stubs.erase(k); stub_of.erase(stub_of.begin() + (ptrdiff_t)k); }
    }
    // It isn't there any more: its plugins stop and have no page. Their settings stay.
    void take_away(size_t i, bool unload = true) {
        Item& u = items[i];
        if (unload && u.ran && !u.defined.empty()) host.unload({u.defined.begin(), u.defined.end()});
        drop_card(i);
        u.gone = true;
        u.go = u.question.open = false;
        u.crashed.clear();
        u.files.files.clear();
        for (Item& n : items) if (!n.gone && n.old == i) n.old = kNone;
    }

    bool live_now(const Plugin& p) const {
        const nlohmann::json e = entry_of(record, p.key);
        if (!host.dev || !host.dev() || !host.clock || !may_live(p, e) || !flag_of(e, "allowed") || !e.contains("live")) return false;
        const double since = host.clock() - e["live"].get<double>();
        return since < kLive && since > -86400;   // (a clock that was wrong doesn't make it last for ever)
    }
    // The user works on this one: its changed files need no answer.
    void look_live(Item& u) {
        if (host.safe || u.files.hash.empty() || (u.what != Load::Ask && u.what != Load::Waiting) || !live_now(u.files)) return;
        nlohmann::json& e = record.plugins[u.files.key];
        if (text_of(e, "sha256") == u.files.hash) return;
        now_about(e, u.files);
        e["live"] = host.clock();
        for (const char* k : {"cut", "quiet"}) e.erase(k);
        const std::vector<std::string> names = names_of(e);
        u.what = names.empty() || std::any_of(names.begin(), names.end(), host.on) ? Load::Run : Load::Off;
        u.live = true;
    }

    // Whether this file's plugin is there instead of Cinder's of that name.
    static bool in_place(const Item& u, const std::string& name) {
        return !u.gone && u.old == kNone && u.replacing && u.files.replaces.count(name) && (!u.ran || u.defined.count(name));
    }
    // The newest files that are for this plugin of Cinder's, whether they run or not.
    size_t replacer(const std::string& name) const {
        for (size_t i = items.size(); i-- > 0;) if (!items[i].gone && items[i].loses.empty() && items[i].files.replaces.count(name)) return i;
        return kNone;
    }
    size_t index_of(const std::string& name) const {
        const auto it = by_name.find(name);
        return it == by_name.end() ? replacer(name) : it->second;
    }
    // Which of Cinder's plugins the files would replace, and whether they may: the user's yes decides, and no version does.
    void look_for_ours(Item& u, bool asks) {
        u.files.replaces.clear();
        u.replacing = false;
        u.aside = Item::Aside::No;
        u.why.clear();
        for (const auto& [path, src] : u.files.files) for (const Written& w : written_plugins(src)) {
            if (!own.count(w.name)) continue;
            if (fixed.count(w.name)) u.loses = plugin_notes::short_name(w.name) + " is a part of Cinder that no other plugin can replace.";
            else u.files.replaces[w.name] = w.version;
        }
        if (!u.loses.empty()) { u.files.replaces.clear(); u.what = Load::Held; return; }
        if (u.files.replaces.empty()) return;
        const nlohmann::json e = entry_of(record, u.files.key);
        if (unchanged(u.files)) u.aside = Item::Aside::Same;
        else if (flag_of(e, "ours")) u.aside = Item::Aside::Choice;
        else if (u.why = misfit(u.files); !u.why.empty()) u.aside = Item::Aside::Misfit;
        if (u.aside != Item::Aside::No) { u.what = Load::Held; return; }
        if (u.what == Load::Waiting && !u.allowed_now && !same_files(e, u.files)) u.what = Load::Ask;   // (there is no switch of their own to ask at)
        if (u.what != Load::Run && u.what != Load::Off) return;
        for (const auto& [name, version] : u.files.replaces)
            // Without "base" the entry is from a Cinder where the higher version won. What was in use there goes on, and what
            // wasn't is a question now. No "replaces": allowed at a time when Cinder had no plugin of that name.
            if (asks && (!e.contains("replaces") || std::find(e["replaces"].begin(), e["replaces"].end(), name) == e["replaces"].end() ||
                         (!e.contains("base") && !higher(version, own_version(name))))) {
                u.what = Load::Ask;
                return;
            }
        if (u.what == Load::Off && names_of(e).empty()) {   // Discord crashed in its first run: "Use Mine" tries it again
            u.aside = Item::Aside::Choice;
            u.why = "Discord crashed when it ran.";
            u.what = Load::Held;
            return;
        }
        u.replacing = true;
    }
    // Why these files can't be used in the place of Cinder's, as far as it can be seen before they run, or "". What an import
    // can't find the engine says itself, before anything of the plugin runs (run()).
    std::string misfit(const Plugin& p) const {
        if (!p.big.empty()) return plugin_notes::short_name(shown_path(p, p.big)) + " is too big.";
        if (p.hash.empty()) return "The plugin is too big.";
        if (p.ours && p.files.size() == p.filled.size()) return "Cinder's plugin uses none of your files. Each needs the name and the place that it has in Cinder's folder.";
        if (!host.helper || !p.native.empty() || p.cpp) return "";
        for (const auto& [name, version] : p.replaces) {
            const Ours* ours = host.ours ? host.ours(name) : nullptr;
            for (const auto& [path, src] : p.files) {
                if (p.filled.count(path_in(p, path))) continue;
                for (const std::string& fn : helper_calls(src, name)) {
                    if (host.helper(name, fn)) continue;
                    // (one that Cinder's own files name too is one that only this system doesn't have)
                    if (ours && std::any_of(ours->files.begin(), ours->files.end(), [&](const auto& f) { return f.second.find(fn) != std::string::npos; })) continue;
                    return shown_path(p, path) + " calls " + plugin_notes::short_name(fn) + "(), which " + plugin_notes::short_name(name) + "'s C++ doesn't have.";
                }
            }
        }
        return "";
    }
    // The files of Cinder's that these stand in for, with their checksums now.
    std::map<std::string, std::string> base_of(const Plugin& p) const {
        std::map<std::string, std::string> out;
        auto add = [&](const Ours& ours, const std::string& file) { out[ours.folder + "/" + file] = sha256(ours.files.at(file)); };
        for (const auto& [name, version] : p.replaces) {
            if (p.ours && p.ours->name == name) {
                for (const auto& [path, src] : p.files)
                    if (const std::string mine = path_in(p, path); !p.filled.count(mine))
                        if (const std::string file = stands_in_for(*p.ours, mine); !file.empty()) add(*p.ours, file);
            } else if (const Ours* ours = host.ours ? host.ours(name) : nullptr)
                for (const auto& [file, src] : ours->files) add(*ours, file);
        }
        return out;
    }
    // Cinder's file is the same as the user's by now, so nothing of the user's stands in its way.
    static bool took_over(const Plugin& p, const Ours& ours, const std::pair<const std::string, std::string>& file) {
        return p.ours == &ours && std::any_of(p.files.begin(), p.files.end(), [&](const auto& f) {
            const std::string mine = path_in(p, f.first);
            return !p.filled.count(mine) && stands_in_for(ours, mine) == file.first && same_text(f.second, file.second);
        });
    }
    // An update of Cinder's changed something that the user's stands in for: said once, and the user's stays in use.
    void look_for_update(const Item& u) {
        if (!u.replacing) return;
        nlohmann::json& e = record.plugins[u.files.key];
        const nlohmann::json now = base_of(u.files);
        if (!e.contains("base")) { e["base"] = now; return; }
        if (e["base"] == now) return;
        bool on = false, changed = false;
        for (const auto& [name, version] : u.files.replaces) {
            on = on || host.on(name);
            // (looked up in Cinder's own files: one that the user has taken out of the folder isn't in `now`)
            if (const Ours* ours = host.ours ? host.ours(name) : nullptr)
                for (const auto& [file, sha] : e["base"].items()) if (file.compare(0, ours->folder.size() + 1, ours->folder + "/") == 0) {
                    const auto it = ours->files.find(file.substr(ours->folder.size() + 1));
                    if (it != ours->files.end() && took_over(u.files, *ours, *it)) continue;
                    changed = changed || it == ours->files.end() || nlohmann::json(sha256(it->second)) != sha;
                }
        }
        if (changed && !on) return;   // (said at the start after it was switched on)
        if (changed) for (const auto& [name, version] : u.files.replaces) updated.push_back(name);
        e["base"] = now;
    }
    // Fewer files than the answer was for: the entry is about these now.
    void adopt(const Plugin& p) {
        const auto e = record.plugins.find(p.key);
        if (e == record.plugins.end() || !same_files(*e, p)) return;
        if (text_of(*e, "sha256") != p.hash || (p.ours && !e->contains("files"))) now_about(*e, p);
    }

    std::set<std::string> begun;        // the plugins whose start() has been written down since they were switched on
    std::string running;                // the note, as it is on the disk
    std::vector<std::string> recent;
    double since = 0;

    int clear_attempts = 0;
    double clear_after = 0;
    void clear_note() {
        clear_attempts = host.write_note("") ? 0 : 3;
        if (clear_attempts) clear_after = host.now() + 1;
    }
    void write_note() {
        const bool none = running.empty() && recent.empty();
        if (none) return clear_note();
        // A later start owns the marker now. Never clear it for an earlier start.
        clear_attempts = 0;
        host.write_note(nlohmann::json{{"running", running}, {"recent", recent}}.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace));
    }
    void busy(const Item& u) {
        if (!host.write_note) return;
        running = u.files.key;
        if (std::find(recent.begin(), recent.end(), running) == recent.end()) recent.push_back(running);
        write_note();
    }

    // Discord crashed with these at its last start: switched off, and their code doesn't run. The files stay allowed.
    bool leave_out(const Suspects& s, const std::vector<std::string>& unseen) {
        bool any = false, switches = true;
        // One that can't be looked at now loses its yes, and the others go on: it is asked about once it is back.
        for (const auto& key : s.keys)
            if (under(unseen, key) && record.plugins.erase(key)) any = true;
        // A listed entry that could not be collected still has its approval.
        // Missing files, in contrast, were forgotten by begin().
        for (const auto& key : s.keys)
            if (const size_t i = find(key); record.plugins.contains(key) && (i == kNone || !items[i].broken.empty())) return false;
        for (Item& u : items) {
            if (u.what != Load::Run || std::find(s.keys.begin(), s.keys.end(), u.files.key) == s.keys.end()) continue;
            nlohmann::json& e = record.plugins[u.files.key];
            std::vector<std::string> names = names_of(e);
            if (names.empty()) names.push_back(u.files.key);
            const bool fresh = flag_of(e, "fresh");
            u.crashed = s.certain ? "start" : "soon";
            for (const std::string& n : names) if (fresh || host.on(n) || n == u.files.key) {
                e["cut"][n] = {{"why", u.crashed}};
                if (!host.set_switch(n, false)) switches = false;
            }
            for (const char* k : {"fresh", "turnOn", "keepOff", "quiet"}) e.erase(k);
            u.what = Load::Off;
            u.left_out = std::any_of(names.begin(), names.end(), host.on);   // (a switch that couldn't be changed)
            any = true;
        }
        if (any) {
            if (!host.flush()) switches = false;
            host.changed();
        }
        if (any && (!save() || !switches)) return false;
        if (host.write_note) clear_note();
        return true;
    }

    // The last enabled sibling was switched off before the pending settings
    // write succeeded. Don't load that file just to repair the old switches.
    void restore_off(Item& u) {
        auto e = record.plugins.find(u.files.key);
        if (e == record.plugins.end() || !e->contains("keepOff") || flag_of(*e, "fresh") ||
            !flag_of(*e, "allowed") || text_of(*e, "sha256") != u.files.hash) return;
        const auto names = names_of(*e);
        const auto off = (*e)["keepOff"].get<std::set<std::string>>();
        if (names.empty() || !std::all_of(names.begin(), names.end(), [&](const auto& n) { return off.count(n); })) return;
        bool saved = true;
        for (const auto& n : names)
            if (host.saved_on(n) && (!own.count(n) || in_place(u, n))) saved = host.set_switch(n, false) && saved;
        u.what = Load::Off;
        u.left_out = std::any_of(names.begin(), names.end(), host.on);
        if (!u.left_out && saved && host.flush()) e->erase("keepOff");
    }

    // A manual enable after the answer supersedes a pending off state.
    void switched_on(const Item& u, const std::string& name) {
        auto e = record.plugins.find(u.files.key);
        if (e == record.plugins.end() || !e->contains("keepOff")) return;
        auto& off = (*e)["keepOff"];
        auto p = std::find(off.begin(), off.end(), name);
        if (p == off.end()) return;
        off.erase(p);
        if (off.empty()) e->erase("keepOff");
        (*e)["fresh"] = (*e)["turnOn"] = true;
        save();
    }

    // The user has switched off a plugin of this file. That is newer than a yes whose switch is still to be turned
    // on at the next start, so the record forgets that part. The files stay allowed.
    void switched_off(Item& u) {
        const nlohmann::json e = entry_of(record, u.files.key);
        if (!flag_of(e, "fresh") && !flag_of(e, "turnOn")) return;
        auto& current = record.plugins[u.files.key];
        const auto names = names_of(e);
        if (names.size() > 1) {
            std::set<std::string> off;
            for (const auto& n : names) if (host.has_switch(n) && !host.saved_on(n)) off.insert(n);
            if (!off.empty()) current["keepOff"] = off;
            if (off.size() != names.size()) { save(); return; }
        }
        current.erase("fresh");
        current.erase("turnOn");
        save();
    }

    // Switched off while no plugin runs. One that was allowed but never got through its first run has no switch that
    // the next start would look at, so its yes goes: switched on again, it is asked about.
    void kept_off(Item& u) {
        const nlohmann::json e = entry_of(record, u.files.key);
        if (!names_of(e).empty()) return switched_off(u);
        if (!flag_of(e, "allowed")) return;
        record.plugins[u.files.key]["allowed"] = false;
        save();
    }

    // The log goes to other people: a user plugin is its number in there, never its file's name.
    static int number(const Item& u) { return u.files.number; }

    bool retry_live_save = false;
    bool save_revocation() {
        if (save()) return true;
        retry_live_save = true;
        return false;
    }
    bool save() {
        if (host.write_record(dump(record))) { retry_live_save = false; return true; }
        vp_log("js: user-plugins.json could not be written");
        return false;
    }

    // The plugin of this file that is on Cinder's list, or "". Asked before any of its code runs.
    std::string held_by(const Item& u) const {
        std::vector<std::string> names = names_of(entry_of(record, u.files.key));
        for (std::string& n : written_names(u.files)) names.push_back(std::move(n));
        names.push_back(u.files.key);
        auto it = std::find_if(names.begin(), names.end(), host.blocked);
        return it == names.end() ? "" : *it;
    }
    std::string off_text(const Item& u) const {   // as offLine in js/cinder.js
        std::string why = host.why(held_by(u));
        why.erase(why.find_last_not_of(". \t\r\n") + 1);
        return "Off in this version of Discord" + (why.empty() ? "" : ": " + why) + ". It comes back by itself.";
    }

    // Runs the code. What it defines is off until the user switches it on, whatever it says about itself.
    bool run(Item& u) {
        u.ran = true;
        nlohmann::json about;
        for (const std::string& n : names_of(entry_of(record, u.files.key))) if (host.on(n)) uncut(record.plugins[u.files.key], n);
        if (host.on(u.files.key)) uncut(record.plugins[u.files.key], u.files.key);
        busy(u);
        u.problem.clear();
        const bool ok = host.run(u.files, about, u.problem) && about.is_array();
        since = host.now ? host.now() : 0;
        if (u.old != kNone) {
            if (!ok) {   // those from before keep running
                u.ran = false;
                if (u.problem.empty()) u.problem = "it stopped with an error";
                return false;
            }
            const size_t old = std::exchange(u.old, kNone);
            take_away(old, false);   // (its plugins went when the new ones came)
        }
        if (!ok && !u.files.replaces.empty()) {   // nothing of it stays, and Cinder's whole plugin goes on
            drop_card((size_t)(&u - items.data()));
            u.ran = u.replacing = false;
            u.what = Load::Held;
            u.aside = Item::Aside::Misfit;
            u.why = u.problem.empty() ? "It stopped with an error." : u.problem + (host.dev && host.dev() ? lines_around(u.files, u.problem) : "");
            refreshed = true;
            return false;
        }
        const nlohmann::json was = entry_of(record, u.files.key);
        const std::vector<std::string> before = names_of(was);
        const size_t me = &u - items.data();
        // Not one of Cinder's own, and not another file's.
        auto mine = [&](const std::string& name) {
            return good_name(name) && (!own.count(name) || in_place(u, name)) &&
                   std::none_of(items.begin(), items.end(), [&](const Item& o) { return &o != &u && !o.gone && o.files.key == name; });
        };
        nlohmann::json good = nlohmann::json::array();
        if (about.is_array()) for (nlohmann::json& a : about) {
            const std::string name = text_of(a, "name");
            u.defined.insert(name);
            if (mine(name)) good.push_back(std::move(a));
            else u.defined.erase(name);
        }
        about = std::move(good);
        if (!ok) {
            // Its part of the record stays: tried again at the next start, unless it is switched off until then.
            bool known = false;
            for (const std::string& name : before) {
                auto it = by_name.find(name);
                if (!mine(name) || (it != by_name.end() && it->second != me && items[it->second].ran)) continue;
                by_name[name] = me;
                if (host.on(name)) seen_on.insert(name);
                known = true;
            }
            if (known) {
                for (const std::string& name : u.defined) by_name[name] = me;
                return false;
            }
        }
        // It names no plugin, but it runs: it is on the page all the same, and on if what it was known by is.
        const bool silent = about.empty();
        if (silent) about.push_back(file_card(u.files.key));
        // Until its first run a file has one switch, under its own name. On means yes for what it defines, also when the
        // user had it off in between (switched_off).
        const bool said_yes = flag_of(was, "fresh") || ((before.empty() || only_file_card(was)) && host.on(u.files.key)) ||
                              (silent && std::any_of(before.begin(), before.end(), host.on)), turn_on = flag_of(was, "turnOn");
        const auto keep_off = was.contains("keepOff") ? was["keepOff"].get<std::set<std::string>>() : std::set<std::string>{};
        bool set = false, kept = true, own_name = false;   // own_name: one of its plugins is called like the file
        for (nlohmann::json& a : about) {
            std::string name = text_of(a, "name");
            own_name = own_name || name == u.files.key;
            if (said_yes && (turn_on || !host.has_switch(name))) {
                // After a failed flush the old settings may still have both on.
                kept = host.set_switch(name, !keep_off.count(name)) && kept;
                set = true;
                if (host.on(name)) seen_on.insert(name);
            }
            a.erase("off");   // true for this version of Discord only, and the entry stays for later ones
            by_name[name] = &u - items.data();
            host.loaded(name);
        }
        if (said_yes && !own_name) host.drop(u.files.key);   // the switch it had under its file name
        // A switch that isn't on the disk is lost with this session. Then the record keeps the answer, and the
        // next start turns it on again.
        if (set) kept = host.flush() && kept;
        if (kept) {
            ran(record, u.files, about);
            // Stopped halfway: the yes still counts for what it defines when it gets through.
            if (!ok) for (const char* k : {"fresh", "turnOn", "keepOff"}) if (was.contains(k)) record.plugins[u.files.key][k] = was[k];
        }
        return ok;
    }

    void ask(Item& u) {
        u.question.ask();
        vp_log("js: user plugin %d is %s, not run; asking", number(u),
               u.files.hash.empty() ? "too big" : record.plugins.contains(u.files.key) ? "changed or was refused" : "new");
        host.changed();
    }
};

}  // namespace userplugins
