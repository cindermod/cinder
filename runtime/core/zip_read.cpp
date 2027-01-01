#include "core/zip_read.h"
#include <algorithm>
#include <cstring>
#include <set>
#include <string_view>
#include <vector>

// The inflate of stb_image, which writes into a buffer of a size that is known before and never past it.
#define STB_IMAGE_STATIC
#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_PNG
#define STBI_NO_STDIO
#define STBI_NO_LINEAR
#define STBI_NO_HDR
#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#endif
#include "third_party/stb/stb_image.h"
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

namespace userplugins {
namespace {

const char* const kDamaged = "it isn't a zip file, or it is damaged.";
const char* const kTooBig = "it is too big.";
constexpr size_t kNameMax = 1024;

uint32_t le(std::string_view s, size_t at, int n) {
    uint32_t v = 0;
    for (int i = 0; i < n; i++) v |= (uint32_t)(uint8_t)s[at + i] << (8 * i);
    return v;
}
std::string lower(std::string s) {
    for (char& c : s) if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    return s;
}
// Whether a name in the zip is a plain path below the plugin: "a/b.ts", a folder's with "/" at its end.
bool good_path(std::string_view n) {
    if (n.empty() || n.size() > kNameMax) return false;
    for (unsigned char c : n) if (c < 0x20 || c == 0x7f || c == '\\' || c == ':') return false;
    if (n.back() == '/') n.remove_suffix(1);
    for (size_t i = 0; i <= n.size();) {
        const size_t e = std::min(n.find('/', i), n.size());
        const std::string_view part = n.substr(i, e - i);
        if (part.empty() || part == "." || part == "..") return false;
        i = e + 1;
    }
    return true;
}
// A name that means a place outside of the zip. (The other bad ones only can't be a file's on every system.)
bool climbs(std::string_view n) {
    if (n.empty() || n.front() == '/' || n.front() == '\\') return true;
    for (size_t i = 0; i <= n.size();) {
        const size_t e = std::min(n.find_first_of("/\\", i), n.size());
        if (n.substr(i, e - i) == "..") return true;
        i = e + 1;
    }
    return false;
}
// What macOS puts beside the files.
bool of_macos(const std::string& n) {
    const std::string file = n.substr(n.rfind('/') + 1);
    return n.compare(0, 9, "__macosx/") == 0 || file == ".ds_store" || file.compare(0, 2, "._") == 0;
}
const char* const kCode[] = {".tsx", ".ts", ".jsx", ".js"};   // as kEndings (core/user_plugins.h)
bool is_code(const std::string& n) {
    for (const char* e : kCode) if (const size_t l = strlen(e); n.size() > l && n.compare(n.size() - l, l, e) == 0) return true;
    return false;
}

}  // namespace

uint32_t crc32(const std::string& s) {
    static const auto table = [] {
        std::vector<uint32_t> t(256);
        for (uint32_t i = 0; i < 256; i++) {
            uint32_t c = i;
            for (int k = 0; k < 8; k++) c = c & 1 ? 0xedb88320u ^ (c >> 1) : c >> 1;
            t[i] = c;
        }
        return t;
    }();
    uint32_t c = 0xffffffffu;
    for (unsigned char b : s) c = table[(c ^ b) & 0xff] ^ (c >> 8);
    return ~c;
}

bool inflate(const std::string& packed, size_t size, std::string& out) {
    out.resize(size + 1);   // (one more: a text that is longer is noticed)
    const int got = stbi_zlib_decode_noheader_buffer(out.data(), (int)out.size(), packed.data(), (int)packed.size());
    out.resize(size);
    return got >= 0 && (size_t)got == size;
}

Zip::Zip(std::string bytes, size_t max_bytes, Kind kind) : bytes_(std::move(bytes)), left_(max_bytes) { problem_ = open(kind); }

std::string Zip::open(Kind kind) {
    const std::string_view z = bytes_;
    if (z.size() > 0x7fffffff) return kTooBig;
    if (z.size() < 22) return kDamaged;
    // The end record: the last one whose comment reaches exactly to the end of the file.
    size_t end = std::string::npos;
    for (size_t back = 22; back <= z.size() && back <= 22 + 0xffff; back++) {
        const size_t at = z.size() - back;
        if (le(z, at, 4) == 0x06054b50 && le(z, at + 20, 2) == back - 22) { end = at; break; }
    }
    if (end == std::string::npos) return kDamaged;
    const size_t count = le(z, end + 10, 2), size = le(z, end + 12, 4), start = le(z, end + 16, 4);
    if (count == 0xffff || size == 0xffffffff || start == 0xffffffff) return kTooBig;   // (zip64)
    if (le(z, end + 4, 2) || le(z, end + 6, 2) || le(z, end + 8, 2) != count) return kDamaged;   // (in several parts)
    if (start > end || size > end - start) return kDamaged;

    if (kind == Kind::Theme && count > 128) return "a theme can have at most 128 entries.";
    size_t remaining = left_;
    std::set<std::string> seen;
    size_t at = start;
    const size_t stop = start + size;
    for (size_t i = 0; i < count; i++) {
        if (stop - at < 46 || le(z, at, 4) != 0x02014b50) return kDamaged;
        const size_t n = le(z, at + 28, 2), more = (size_t)le(z, at + 30, 2) + le(z, at + 32, 2);
        if (stop - at - 46 < n + more) return kDamaged;
        const std::string_view name = z.substr(at + 46, n);
        const Entry e{le(z, at + 16, 4), le(z, at + 20, 4), le(z, at + 24, 4), le(z, at + 42, 4), (uint16_t)le(z, at + 10, 2), (uint16_t)le(z, at + 8, 2)};
        const uint32_t mode = le(z, at + 38, 4) >> 16;
        at += 46 + n + more;
        const bool several = kind == Kind::Several;
        if (!good_path(name)) {
            if (several && !climbs(name)) continue;
            return "it has a file in it whose name isn't allowed there.";
        }
        if ((mode & 0170000) == 0120000) {
            if (several) continue;
            return "it has a link in it. Put the file itself into the zip.";
        }
        if (e.flags & 0x2041) return "it has a password. Pack it without one.";
        if (e.packed == 0xffffffff || e.size == 0xffffffff || e.at == 0xffffffff) return kTooBig;
        if (name.back() == '/') continue;
        const std::string path = lower(std::string(name));
        if (!seen.insert(path).second) {
            if (!several) return "it has two files with the same name in it.";
            twice_.insert(path);
            continue;
        }
        if (kind == Kind::Theme) {
            if (e.size > remaining) return kTooBig;
            remaining -= e.size;
            if (e.method != 0 && e.method != 8) return "unsupported compression in the theme.";
            if (of_macos(path)) continue;
            const bool image = path == "preview.png" || (path.starts_with("icons/") && path.ends_with(".png"));
            const bool sound = path.starts_with("sounds/") && (path.ends_with(".wav") || path.ends_with(".mp3"));
            const bool art = path.starts_with("art/") && (path.ends_with(".json") || path.ends_with(".png"));
            const bool behind = path.starts_with("assets/") && (path.ends_with(".png") || path.ends_with(".jpg") || path.ends_with(".jpeg") || path.ends_with(".gif"));
            if (path != "theme.json" && !image && !sound && !art && !behind) return "unexpected file in the theme.";
            const size_t limit = path == "theme.json" ? 256 * 1024 : 2 * 1024 * 1024;
            if (e.size > limit) return kTooBig;
            files_.emplace(path, e);
        } else if (is_code(path) && !of_macos(path)) {
            files_.emplace(path, e);
            if (several) written_.emplace(path, name);
        }
    }
    if (at != stop) return kDamaged;

    if (kind == Kind::Theme) {
        if (!files_.count("theme.json")) return "theme.json is missing at the top of the theme.";
        index_ = "theme.json";
        return "";
    }
    if (kind == Kind::Several) { comment_ = bytes_.substr(end + 22); return ""; }

    // The plugin is at the top, or in the one folder around everything (or in one more: a download that was packed again).
    for (int deep = 0; deep < 4; deep++) {
        for (const char* e : kCode)
            if (files_.count(root_ + "index" + e)) { index_ = std::string("index") + e; return ""; }
        std::set<std::string> folders;
        size_t plugins = 0;
        bool loose = false;
        for (const auto& [path, e] : files_) {
            const size_t slash = path.find('/', root_.size());
            if (slash == std::string::npos) { loose = true; continue; }
            if (!folders.insert(path.substr(0, slash + 1)).second) continue;
            for (const char* x : kCode) if (files_.count(path.substr(0, slash + 1) + "index" + x)) { plugins++; break; }
        }
        if (plugins > 1) return "it has several plugins in it. A zip holds one plugin, so make a zip for each.";
        if (loose || folders.size() != 1) break;
        root_ = *folders.begin();
    }
    return "there is no index.tsx at the top of it (or .ts, .jsx, .js).";
}

std::vector<std::string> Zip::names() const {
    std::vector<std::string> out;
    for (const auto& [path, e] : files_) if (path.compare(0, root_.size(), root_) == 0) out.push_back(path.substr(root_.size()));
    return out;
}

std::vector<std::string> Zip::written() const {
    std::vector<std::string> out;
    for (const auto& [path, name] : written_) out.push_back(name);
    return out;
}
bool Zip::has(const std::string& path) const { return files_.count(root_ + lower(path)) > 0; }
bool Zip::twice(const std::string& path) const { return twice_.count(lower(path)) > 0; }

bool Zip::read(const std::string& path, std::string& out) {
    if (!problem_.empty()) return false;
    const auto it = files_.find(root_ + lower(path));
    if (it == files_.end()) return false;
    problem_ = unpack(it->first, it->second, out);
    if (!problem_.empty()) out.clear();
    return problem_.empty();
}

std::string Zip::read_one(const std::string& path, size_t max, std::string& out) {
    if (!problem_.empty()) return "could not be read";
    const auto it = files_.find(root_ + lower(path));
    if (it == files_.end()) return "the file isn't there";
    if (it->second.size > max || it->second.size > left_) return "too big";
    if (unpack(it->first, it->second, out).empty()) return "";
    out.clear();
    return "damaged in the zip";
}

std::string Zip::unpack(const std::string& name, const Entry& e, std::string& out) {
    const std::string_view z = bytes_;
    if (e.at > z.size() || z.size() - e.at < 30 || le(z, e.at, 4) != 0x04034b50) return kDamaged;
    const size_t n = le(z, e.at + 26, 2), more = le(z, e.at + 28, 2);
    if (z.size() - e.at - 30 < n + more) return kDamaged;
    if (lower(std::string(z.substr(e.at + 30, n))) != name || le(z, e.at + 8, 2) != e.method) return kDamaged;   // (the list says something else)
    const size_t data = e.at + 30 + n + more;
    if (z.size() - data < e.packed) return kDamaged;
    if (e.size > left_) return kTooBig;
    if (e.method == 0) {
        if (e.packed != e.size) return kDamaged;
        out.assign(z.substr(data, e.size));
    } else if (e.method == 8) {
        // Deflate makes at most 1,032 bytes of one: a size that can't be true costs no memory.
        if (e.size / 1032 > e.packed) return kDamaged;
        out.resize((size_t)e.size + 1);   // (one more: a file that is longer than it says is noticed)
        const int got = stbi_zlib_decode_noheader_buffer(out.data(), (int)out.size(), z.data() + data, (int)e.packed);
        if (got < 0 || (size_t)got != e.size) return kDamaged;
        out.resize(e.size);
    } else return "it is packed in a way that Cinder can't read. Pack it again as a normal zip.";
    if (crc32(out) != e.crc) return kDamaged;
    left_ -= out.size();
    return "";
}

std::string stored_zip(const std::map<std::string, std::string>& files) {
    std::string out, list;
    auto put = [](std::string& s, uint32_t v, int n) { for (int i = 0; i < n; i++) s += (char)(v >> (8 * i)); };
    for (const auto& [name, data] : files) {
        const uint32_t at = (uint32_t)out.size(), size = (uint32_t)data.size();
        std::string both;   // what stands before the data and in the list
        put(both, 20, 2); put(both, 0x800, 2); put(both, 0, 2); put(both, 0, 2); put(both, 0x21, 2);   // UTF-8 names, not packed, 1 January 1980
        put(both, crc32(data), 4); put(both, size, 4); put(both, size, 4); put(both, (uint32_t)name.size(), 2); put(both, 0, 2);
        out += std::string("PK\3\4", 4) + both + name + data;
        list += std::string("PK\1\2", 4);
        put(list, 20, 2);
        list += both;
        put(list, 0, 2); put(list, 0, 2); put(list, 0, 2); put(list, 0, 4); put(list, at, 4);
        list += name;
    }
    const uint32_t start = (uint32_t)out.size();
    out += list + std::string("PK\5\6", 4);
    put(out, 0, 4); put(out, (uint32_t)files.size(), 2); put(out, (uint32_t)files.size(), 2);
    put(out, (uint32_t)list.size(), 4); put(out, start, 4); put(out, 0, 2);
    return out;
}

}  // namespace userplugins
