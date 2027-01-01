// The login picture before the themes are read (ui/login_first.h).
//
// The file: "CndLogn1", the lengths of the mark and the picture (4 bytes each), a checksum of both (8 bytes), the mark, the
// picture. The mark is JSON with the themes that are on and the size and time of the files that the picture was made from. What is in
// the file is treated like a file from others: its size is looked at first, the lengths before they are used, and the picture
// only goes where the themes' own goes. The checksum is there for a file that was written only in part. It protects from nobody:
// who can write this file can write the themes, too.
#include "ui/login_first.h"
#include "core/asset_overrides.h"
#include "core/file_writer.h"
#include "core/log.h"
#include "core/platform.h"
#include "core/safe_mode.h"
#include "core/settings.h"
#include "core/wpath.h"
#include "ui/theme_pages.h"
#include <algorithm>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>

std::wstring native_page_cinder_dir();   // core/vpcore.cpp

namespace {

namespace fs = std::filesystem;
constexpr char kMagic[] = "CndLogn1";
constexpr size_t kHead = 24, kMaxFile = 4u << 20, kMaxMark = 64u << 10;

std::mutex g_mu;
std::string g_mark;          // of what the file has now, as far as this start knows (g_mu)
uint64_t g_sum = 0;          // (g_mu)
bool g_given = false;        // Discord has the kept picture, and the themes haven't been read since (g_mu)
bool g_saved = false;        // login_first_save was here (g_mu)
theme_pages::PageSize g_size{0, 0, 0};     // what the kept picture was made for (g_mu)

fs::path folder() { return fs::path(wpath(native_page_cinder_dir())); }
fs::path kept() { return folder() / "login-picture.bin"; }

uint64_t checksum(const char* p, size_t n) {
    uint64_t h = 0xcbf29ce484222325ull;
    for (size_t i = 0; i < n; i++) h = (h ^ (unsigned char)p[i]) * 0x100000001b3ull;
    return h;
}

// A file's size and time; "": not a file (a link isn't one).
std::string stamp(const fs::path& p) {
    std::error_code ec;
    if (fs::symlink_status(p, ec).type() != fs::file_type::regular || ec) return "";
    const uintmax_t size = fs::file_size(p, ec);
    if (ec) return "";
    const auto time = fs::last_write_time(p, ec);
    return ec ? "" : std::to_string(size) + " " + std::to_string((long long)time.time_since_epoch().count());
}

// "": there can't be one, because a file is gone or a name isn't what a theme's can be.
std::string mark_of(const LoginFrom& from) {
    const size_t slash = from.theme.find('/');
    const bool in_folder = slash != std::string::npos;
    if (from.theme.empty() || from.theme[0] == '.' || from.theme.find('\\') != std::string::npos || (in_folder && from.theme.substr(slash) != "/theme.json")) return "";
    const fs::path theme = folder() / "themes" / fs::path((const char8_t*)from.theme.c_str());
    const std::string one = stamp(theme);
    if (one.empty()) return "";
    std::string two;
    if (in_folder && !from.picture.empty()) {
        if (!theme_pages::good_path(from.picture)) return "";
        two = stamp(theme.parent_path() / fs::path((const char8_t*)from.picture.c_str()));
        if (two.empty()) return "";
    }
    return nlohmann::json{{"on", from.on}, {"theme", from.theme}, {"picture", in_folder ? from.picture : ""}, {"files", {one, two}}}
        .dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
}

// "" and the picture, or why there is none.
const char* read_kept(const fs::path& path, std::string& mark, std::string& svg) {
    std::error_code ec;
    if (fs::symlink_status(path, ec).type() != fs::file_type::regular) return "not a file";
    const uintmax_t size = fs::file_size(path, ec);
    if (ec || size <= kHead || size > kMaxFile) return "its size is wrong";
    std::string all((size_t)size, '\0');
    std::ifstream f(path, std::ios::binary);
    if (!f.read(all.data(), (std::streamsize)size) || f.peek() != std::char_traits<char>::eof()) return "it can't be read";
    uint32_t marks = 0, picture = 0;
    uint64_t sum = 0;
    memcpy(&marks, all.data() + 8, 4), memcpy(&picture, all.data() + 12, 4), memcpy(&sum, all.data() + 16, 8);
    if (all.compare(0, 8, kMagic) != 0) return "another form";
    if (!marks || marks > kMaxMark || !picture || (uint64_t)kHead + marks + picture != size) return "its lengths are wrong";
    if (checksum(all.data() + kHead, all.size() - kHead) != sum) return "it is damaged";
    mark = all.substr(kHead, marks);
    svg = all.substr(kHead + marks);
    if (svg.compare(0, 4, "<svg") != 0) return "another form";
    const auto was = nlohmann::json::parse(mark, nullptr, false);
    if (!was.is_object() || !was.contains("theme") || !was["theme"].is_string() || !was.contains("picture") || !was["picture"].is_string()) return "another form";
    LoginFrom now{{}, was["theme"], was["picture"], true};
    const auto on = cinder_setting("Cinder", "enabledThemes");
    if (on.is_array()) for (const auto& e : on) if (e.is_string()) now.on.push_back(e);
    if (std::find(now.on.begin(), now.on.end(), now.theme) == now.on.end() || mark_of(now) != mark) return "the themes have changed";
    return "";
}

}  // namespace

void login_first_load() {
    if (!asset_overrides_active() || cinder_safe_start()) return;
    if (folder().empty()) { vp_log("themes: the login picture of the last start isn't used: Cinder's folder isn't known yet"); return; }
    std::error_code ec;
    const fs::path path = kept();
    if (fs::symlink_status(path, ec).type() == fs::file_type::not_found) return;
    const auto began = plat::now_ms();
    std::string mark, svg;
    const char* why = read_kept(path, mark, svg);
    std::lock_guard<std::mutex> lk(g_mu);
    theme_pages::login_size(svg, g_size);      // (svg is empty for a file that isn't whole)
    if (g_saved) return;              // (the themes were faster)
    if (!*why && !asset_overrides_theme(theme_pages::kLoginPicture, svg)) why = "Discord can't be given one";
    if (*why) { vp_log("themes: the login picture of the last start isn't used: %s", why); return; }
    g_sum = checksum(svg.data(), svg.size());
    g_mark = std::move(mark);
    g_given = true;
    vp_log("themes: the login picture of the last start is in, %zu KB, %llu ms", svg.size() / 1024, (unsigned long long)(plat::now_ms() - began));
}

void login_first_size(int& w, int& h, int& top) {
    std::lock_guard<std::mutex> lk(g_mu);
    w = g_size.w, h = g_size.h, top = g_size.top;
}

bool login_first_save(const LoginFrom& from, const std::string& svg) {
    const std::string mark = svg.empty() || cinder_safe_start() ? "" : mark_of(from);
    const uint64_t sum = checksum(svg.data(), svg.size());
    std::lock_guard<std::mutex> lk(g_mu);
    const bool first = !g_saved, given = g_given;
    g_saved = true, g_given = false;
    if (cinder_safe_start()) return given;      // (nothing is drawn now, and the next start may be a usual one)
    if (mark.empty() || mark.size() > kMaxMark || kHead + mark.size() + svg.size() > kMaxFile) {
        std::error_code ec;
        if (!g_mark.empty() || (first && fs::symlink_status(kept(), ec).type() != fs::file_type::not_found)) cinder_file_remove(kept());
        g_mark.clear();
        return given;
    }
    if (mark == g_mark && sum == g_sum) return given;
    g_mark = mark, g_sum = sum;
    std::string all(kHead, '\0');
    all += mark;
    all += svg;
    const uint32_t lengths[2] = {(uint32_t)mark.size(), (uint32_t)svg.size()};
    const uint64_t both = checksum(all.data() + kHead, all.size() - kHead);
    memcpy(all.data(), kMagic, 8), memcpy(all.data() + 8, lengths, 8), memcpy(all.data() + 16, &both, 8);
    cinder_file_put(kept(), std::move(all));
    return given;
}
