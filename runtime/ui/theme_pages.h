#pragma once
// A page's own background ("pages" in theme.json; docs/themes.md): what a theme may write there, and the login page's
// picture made from it. The names and the two forms are the theme builder's. Knows nothing of Phoenix;
// test/theme_files_test.cpp runs it.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>
#include "json.hpp"
#include "ui/theme_assets.h"

namespace theme_pages {

enum Page { SETTINGS, PLUGINS, THEMES, LOGIN, CHANNEL, VOICE, DIRECT, FRIENDS, PAGES };
inline constexpr const char* kNames[PAGES] = {"settings", "plugins", "themes", "login", "channel", "voice", "direct", "friends"};
inline constexpr int kDone = 1 << LOGIN | 1 << SETTINGS | 1 << PLUGINS | 1 << THEMES | 1 << CHANNEL | 1 << DIRECT | 1 << FRIENDS;   // the pages this Cinder can change
inline int g_can = 0;                        // those of them that it can change in this Discord (set before the themes are read)

// A picture behind a page, over its colour. The file as it is in the theme, measured but not unpacked: that happens when the
// theme is on, and for the login page in Discord.
struct Picture {
    enum Kind { PNG, JPEG, GIF };
    std::shared_ptr<const std::string> file;
    Kind kind = PNG;
    int w = 0, h = 0;
    bool contain = false;                // all of it, and the page's colour beside it; else it covers the page
    double x = 0.5, y = 0.5;             // the point that stays where it is when the picture is cut, 0 to 1
    std::string path;                    // its name in the theme (not compared)
    double dim = 0;                      // how much of the page's colour lies over the picture, 0 to 1
    bool operator==(const Picture& o) const {
        return kind == o.kind && w == o.w && h == o.h && contain == o.contain && x == o.x && y == o.y && dim == o.dim &&
               (file == o.file || (file && o.file && *file == *o.file));
    }
};
inline constexpr size_t kMaxPicture = 2u << 20, kMaxPictures = 4u << 20;     // bytes of one file, and of all of a theme's
inline constexpr int kMaxSide = 4096, kMaxPixels = 3840 * 2160;

// One colour, or two and the angle between them as CSS counts it: 0 to the top, 90 to the right. 0xRRGGBBAA; from 0: nothing set.
struct Paint {
    uint32_t from = 0, to = 0;
    int angle = -1;
    std::shared_ptr<const Picture> picture;
    bool set() const { return from != 0; }
    bool any() const { return set() || picture; }
    bool gradient() const { return angle >= 0; }
    bool operator==(const Paint& o) const {     // by what it shows: a theme that was read again is the same
        return from == o.from && to == o.to && angle == o.angle && (picture == o.picture || (picture && o.picture && *picture == *o.picture));
    }
};
using Pages = std::array<Paint, PAGES>;

// What a page of the settings has: its own, and Cinder's Plugins and Themes without one that of the settings. `cinder`:
// which of Cinder's pages it is (0 Cinder, 1 Plugins, 2 Themes), -1 for Discord's.
inline Page settings_page(const Pages& p, int cinder) {
    const Page own = cinder == 1 ? PLUGINS : cinder == 2 ? THEMES : SETTINGS;
    return p[own].any() ? own : SETTINGS;
}
inline const Paint& settings_paint(const Pages& p, int cinder) { return p[settings_page(p, cinder)]; }
// The one colour that stands for a paint where only one fits, as in the bar that stays at the top of a page: for a gradient
// the one in the middle of the upper edge, in a square.
inline uint32_t flat(const Paint& p) {
    if (!p.gradient()) return p.from;
    const double a = p.angle * 3.14159265358979323846 / 180, x = std::sin(a), y = -std::cos(a);
    const double t = 0.5 - y / (2 * (std::abs(x) + std::abs(y)));
    uint32_t out = 0xff;
    for (int at : {24, 16, 8}) {
        const double from = p.from >> at & 255, to = p.to >> at & 255;
        out |= (uint32_t)std::lround(from + (to - from) * t) << at;
    }
    return out;
}

// User Settings draws two areas in the page's colour: the page and the bar over it with the page's title, which is 49 high. With
// Discord's zoom at 200 % the bar is about 100, and the page in the smallest window still over 200.
inline bool title_bar(Page page, float h) { return (page == SETTINGS || page == PLUGINS || page == THEMES) && h < 160; }

// "#1d1426" or "linear-gradient(135deg, #ff7a3d, #5a2a7a)", and no other form.
inline bool parse(const std::string& s, Paint& out) {
    auto colour = [&](size_t at, uint32_t& rgba) {
        if (at + 7 > s.size() || s[at] != '#') return false;
        uint32_t v = 0;
        for (size_t i = at + 1; i < at + 7; i++) {
            const char c = s[i], low = (char)(c | 0x20);
            if (c >= '0' && c <= '9') v = v << 4 | (uint32_t)(c - '0');
            else if (low >= 'a' && low <= 'f') v = v << 4 | (uint32_t)(low - 'a' + 10);
            else return false;
        }
        rgba = v << 8 | 0xff;
        return true;
    };
    Paint p;
    if (s.size() == 7 && colour(0, p.from)) { out = p; return true; }
    static const std::string head = "linear-gradient(";
    if (s.size() > 80 || s.size() < head.size()) return false;
    for (size_t i = 0; i < head.size(); i++) if ((s[i] >= 'A' && s[i] <= 'Z' ? s[i] | 0x20 : s[i]) != head[i]) return false;
    size_t at = head.size(), digits = 0;
    int angle = 0;
    for (; digits < 3 && at < s.size() && s[at] >= '0' && s[at] <= '9'; at++, digits++) angle = angle * 10 + (s[at] - '0');
    auto comma = [&] {
        if (at >= s.size() || s[at] != ',') return false;
        for (at++; at < s.size() && s[at] == ' '; at++) {}
        return true;
    };
    if (!digits || angle > 360 || at + 3 > s.size() || (s[at] | 0x20) != 'd' || (s[at + 1] | 0x20) != 'e' || (s[at + 2] | 0x20) != 'g') return false;
    at += 3;
    if (!comma() || !colour(at, p.from)) return false;
    at += 7;
    if (!comma() || !colour(at, p.to) || s.size() != at + 8 || s.back() != ')') return false;
    p.angle = angle;
    out = p;
    return true;
}

// What kind of picture a file is, by its content, and its size. "" or why it can't be used.
inline std::string measure(const std::string& s, Picture& out) {
    auto at = [&](size_t i) { return (uint32_t)(unsigned char)s[i]; };
    uint32_t w = 0, h = 0;
    if (s.size() >= 24 && s.compare(0, 8, std::string("\x89PNG\r\n\x1a\n", 8)) == 0 && s.compare(12, 4, "IHDR") == 0) {
        out.kind = Picture::PNG;
        w = at(16) << 24 | at(17) << 16 | at(18) << 8 | at(19);
        h = at(20) << 24 | at(21) << 16 | at(22) << 8 | at(23);
    } else if (s.size() >= 10 && (s.compare(0, 6, "GIF87a") == 0 || s.compare(0, 6, "GIF89a") == 0)) {
        out.kind = Picture::GIF;
        w = at(6) | at(7) << 8;
        h = at(8) | at(9) << 8;
    } else if (s.size() >= 4 && at(0) == 0xff && at(1) == 0xd8) {
        out.kind = Picture::JPEG;
        // Parts of {ff, kind, length of two bytes, ..}: one that begins the picture (c0 to cf without c4, c8 and cc) has its size.
        for (size_t i = 2; i + 4 <= s.size();) {
            if (at(i) != 0xff) break;
            const uint32_t part = at(i + 1);
            if (part == 0xff) { i++; continue; }
            if (part == 0xd9 || part == 0xda) break;
            const size_t length = at(i + 2) << 8 | at(i + 3);
            if (length < 2) break;
            if (part >= 0xc0 && part <= 0xcf && part != 0xc4 && part != 0xc8 && part != 0xcc) {
                if (i + 9 <= s.size() && length >= 7) h = at(i + 5) << 8 | at(i + 6), w = at(i + 7) << 8 | at(i + 8);
                break;
            }
            i += 2 + length;
        }
    } else return "not a PNG, JPEG or GIF picture";
    if (!w || !h) return "a broken picture";
    if (w > (uint32_t)kMaxSide || h > (uint32_t)kMaxSide || w * h > (uint32_t)kMaxPixels) return "more than 3840 x 2160 pixels";
    out.w = (int)w, out.h = (int)h;
    return "";
}

// "50% 30%": whole percents, from the left and from the top.
inline bool parse_focus(const std::string& s, double& x, double& y) {
    size_t at = 0;
    auto percent = [&](double& out) {
        int n = 0;
        size_t digits = 0;
        for (; digits < 3 && at < s.size() && s[at] >= '0' && s[at] <= '9'; at++, digits++) n = n * 10 + (s[at] - '0');
        if (!digits || n > 100 || at >= s.size() || s[at++] != '%') return false;
        out = n / 100.0;
        return true;
    };
    double a = 0, b = 0;
    if (!percent(a) || at >= s.size() || s[at++] != ' ' || !percent(b) || at != s.size()) return false;
    x = a, y = b;
    return true;
}

// Where a picture of w x h goes in an area: all of it is seen (contain), or it covers the area and is cut at its edges. As
// with CSS's background-position, the point x of the picture lies on the point x of the area.
struct Box { double x, y, w, h; };
inline Box place(const Box& area, double w, double h, bool contain, double x, double y) {
    const double a = area.w / w, b = area.h / h, k = contain ? (std::min)(a, b) : (std::max)(a, b);
    return {area.x + (area.w - w * k) * x, area.y + (area.h - h * k) * y, w * k, h * k};
}

// Reads a file of the theme, at most `max` bytes: "" or why not, in a few words.
using Read = theme_assets::Read;
inline bool g_can_pictures = false;          // whether pages other than the login page can have one in this Discord (as g_can)

// A plain path below "assets/", as the packages allow it (core/zip_read.cpp).
inline bool good_path(const std::string& path) {
    for (const char* end : {".png", ".jpg", ".jpeg", ".gif"}) if (theme_assets::good_path_in(path, "assets/", end)) return true;
    return false;
}

// A page's "image", "fit", "focus" and "dim". "" or why there is no picture; `files`: what was read already, `left`: bytes.
using Files = std::map<std::string, std::shared_ptr<const std::string>>;
inline std::string load_picture(const nlohmann::json& page, const Read& read, Files& files, size_t& left, std::shared_ptr<const Picture>& out) {
    if (!page["image"].is_string()) return "\"image\" has to be the name of a file";
    if (!read) return "only themes with a folder of their own or a .ctheme can have pictures";
    Picture p;
    const std::string path = page["image"];
    if (!good_path(path)) return "it has to be a .png, .jpg or .gif in the folder \"assets\"";
    if (page.contains("fit")) {
        if (page["fit"] != "cover" && page["fit"] != "contain") return "\"fit\" has to be cover or contain";
        p.contain = page["fit"] == "contain";
    }
    if (page.contains("focus") && !(page["focus"].is_string() && parse_focus(page["focus"].get_ref<const std::string&>(), p.x, p.y)))
        return "\"focus\" has to be like 50% 30%";
    if (page.contains("dim")) {
        if (!page["dim"].is_number()) return "\"dim\" has to be from 0 to 1";
        p.dim = page["dim"];
        if (!(p.dim >= 0 && p.dim <= 1)) return "\"dim\" has to be from 0 to 1";
    }
    std::shared_ptr<const std::string>& file = files[path];
    if (!file) {
        std::string bytes;
        if (!left) return "the theme's pictures are too big together";
        if (const std::string why = read(path, (std::min)(kMaxPicture, left), bytes); !why.empty()) return why;
        if (bytes.size() > (std::min)(kMaxPicture, left)) return "too big";
        left -= bytes.size();
        file = std::make_shared<const std::string>(std::move(bytes));
    }
    p.file = file;
    p.path = path;
    if (const std::string why = measure(*file, p); !why.empty()) return why;
    out = std::make_shared<const Picture>(std::move(p));
    return "";
}

// still: a GIF that is shown, but not moving.
inline std::string picture_note(int page, const std::string& why, bool still = false) {
    return "the picture of " + std::string(kNames[page]) + (still ? " stands still: " : " can't be used: ") + why;
}

// "pages" of a theme.json into `out`. Returns how many of them show; why others don't goes into the notes. A page whose picture
// can't be used keeps its colour.
inline int load(const nlohmann::json& pages, Pages& out, std::vector<std::string>& notes, const Read& read = nullptr) {
    int shown = 0, unknown = 0;
    std::string later, missing, wrong, more, colours;
    Files files;
    size_t left = kMaxPictures;
    auto add = [](std::string& list, const char* name) { list += (list.empty() ? "" : ", ") + std::string(name); };
    if (!pages.is_object()) { notes.push_back("\"pages\" could not be read"); return 0; }
    for (auto& [key, page] : pages.items()) {
        int i = 0;
        while (i < PAGES && key != kNames[i]) i++;
        if (i == PAGES) { unknown++; continue; }
        Paint p;
        size_t known = 0;
        for (const char* field : {"background", "image", "fit", "focus", "dim"}) known += page.is_object() ? page.count(field) : 0;
        // What else a page has is for a newer Cinder: the rest shows all the same.
        if (page.is_object() && page.size() > known) add(more, kNames[i]);
        if (page.is_object() && !page.empty() && !known) continue;
        const bool picture = page.is_object() && page.contains("image"), background = page.is_object() && page.contains("background");
        const bool good = background && page["background"].is_string() && parse(page["background"].get_ref<const std::string&>(), p);
        if (!good && (background || !picture)) add(wrong, kNames[i]);
        if (!good && !picture) continue;
        if (!(kDone >> i & 1)) { add(later, kNames[i]); continue; }
        if (!(g_can >> i & 1)) { add(missing, kNames[i]); continue; }
        if (picture && i != LOGIN && !g_can_pictures) add(colours, kNames[i]);
        else if (picture)
            if (const std::string why = load_picture(page, read, files, left, p.picture); !why.empty())
                notes.push_back(picture_note(i, why));
        if (p.any()) out[(size_t)i] = p, shown++;
    }
    if (!later.empty()) notes.push_back("no own background yet for: " + later);
    if (!missing.empty()) notes.push_back("not possible in this version of Discord, the background of: " + missing);
    if (!colours.empty()) notes.push_back("no pictures in this version of Discord, only colours, for: " + colours);
    if (!wrong.empty()) notes.push_back("the background could not be read of: " + wrong);
    if (!more.empty()) notes.push_back("this version of Cinder doesn't know everything that the theme has for: " + more);
    if (unknown) notes.push_back(unknown == 1 ? "1 page that Cinder doesn't know" : std::to_string(unknown) + " pages that Cinder doesn't know");
    return shown;
}

// The picture that Discord has behind the login page and the ones around it. It covers the window, so the colour goes in its
// place, in a picture of the same size. The line of a gradient is as long as in CSS: its ends are the corners' colours.
// Discord stretches it over the page without keeping its shape, so the one it is made in has to be the page's: the window without
// what Discord has above the picture. That is its title bar, and at times a strip ("This build expires in ..."), so Cinder looks where
// the picture begins when Discord paints it. Until then it is the window that Discord opens with.
inline constexpr const char* kLoginPicture = "auth/welcome-background.svg";
inline constexpr int kTitleBar = 32, kMostAbove = 200;
struct PageSize { int w = 1280, h = 768, top = kTitleBar; };     // top: where it begins in the window
// The login page in a window of this size; false: none of Discord's large windows, which are at least 940 x 500.
inline bool login_size(float w, float h, int top, PageSize& out) {
    if (!(w >= 900 && w <= 16384 && h >= 450 && h <= 16384) || top < 0 || top > kMostAbove) return false;
    out = {(int)std::lround(w), (int)std::lround(h) - top, top};
    return true;
}
// Where the login picture begins, from a picture that is painted: it goes from side to side and to the bottom edge. -1: another one.
inline int login_top(const float area[4], float w, float h) {
    const bool fits = std::abs(area[0]) < 2 && std::abs(area[2] - w) < 2 && std::abs(area[1] + area[3] - h) < 2;
    return fits && area[1] >= 0 && area[1] <= kMostAbove ? (int)std::lround(area[1]) : -1;
}
// Which page a login picture was made for.
inline bool login_size(const std::string& svg, PageSize& out) {
    PageSize was{0, 0, kTitleBar};
    const size_t at = svg.find(" width=\"");
    if (at == std::string::npos || at > 64 || sscanf(svg.c_str() + at, " width=\"%5d\" height=\"%5d\" data-top=\"%3d\"", &was.w, &was.h, &was.top) < 2) return false;
    return login_size((float)was.w, (float)(was.h + was.top), was.top, out);
}
// Which of Discord's windows is the large one that has the login page: another one (a call's, moved out) counts only if it is larger, or
// when the large one wasn't painted for some seconds. So one that was closed to the tray and is made anew counts again. UI thread.
struct LargeWindow {
    static constexpr uint64_t kGone = 5000;      // ms
    const void* window = nullptr;
    long long area = 0;
    uint64_t painted = 0;
    void paints(const void* w, uint64_t now) { if (w == window) painted = now; }
    bool is(const void* w, long long its_area, uint64_t now) {
        if (w != window && its_area <= area && now - painted < kGone) return false;
        window = w, area = its_area, painted = now;
        return true;
    }
};
// A circle that is off by less is still one to the eye.
inline bool same_shape(const PageSize& a, const PageSize& b) { return std::abs((double)a.w * b.h / ((double)a.h * b.w) - 1) < 0.02; }
inline std::string base64(const std::string& s) {
    static const char* const kDigits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve((s.size() + 2) / 3 * 4);
    for (size_t i = 0; i < s.size(); i += 3) {
        uint32_t v = 0;
        for (size_t k = 0; k < 3; k++) v = v << 8 | (i + k < s.size() ? (unsigned char)s[i + k] : 0);
        for (size_t k = 0; k < 4; k++) out += i + k > s.size() ? '=' : kDigits[v >> (18 - 6 * k) & 63];
    }
    return out;
}
inline std::string login_picture(const Paint& p, PageSize size = {});
// With a theme's picture on it: Discord's SVG renderer reads PNG, JPEG and GIF (the first frame) inside one. Without a colour
// of the theme, black is beside it and over it.
inline std::string login_photo(const Paint& p, PageSize size) {
    const Picture& pic = *p.picture;
    Paint under = p;
    under.picture = nullptr;
    if (!under.set()) under.from = 0xff;
    std::string svg = login_picture(under, size);
    const int k = under.gradient() ? 10 : 1;             // (the units of login_picture's two forms)
    const Box b = place({0, 0, (double)size.w, (double)size.h}, pic.w, pic.h, pic.contain, pic.x, pic.y);
    auto n = [&](double v) { return std::to_string(std::lround(v * k)); };
    const std::string rect = svg.substr(svg.rfind("<rect"), svg.rfind("</svg>") - svg.rfind("<rect"));
    std::string over;
    if (pic.dim > 0) {
        char part[8];                // (made of whole numbers: with some languages snprintf writes a comma into others)
        const int percent = (int)std::lround(pic.dim * 100);
        snprintf(part, sizeof part, "%d.%02d", percent / 100, percent % 100);
        over = rect.substr(0, rect.size() - 2) + " opacity=\"" + part + "\"/>";
    }
    svg.resize(svg.rfind("</svg>"));
    return svg + "<image x=\"" + n(b.x) + "\" y=\"" + n(b.y) + "\" width=\"" + n(b.w) + "\" height=\"" + n(b.h) + "\" preserveAspectRatio=\"none\" href=\"data:image/" +
           (pic.kind == Picture::PNG ? "png" : pic.kind == Picture::JPEG ? "jpeg" : "gif") + ";base64," + base64(*pic.file) + "\"/>" + over + "</svg>";
}
inline std::string login_picture(const Paint& p, PageSize size) {
    if (p.picture) return login_photo(p, size);
    if (!p.set()) return "";
    const double w = size.w, h = size.h;
    char buf[640];
    if (!p.gradient()) {
        snprintf(buf, sizeof buf, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"%d\" height=\"%d\" data-top=\"%d\" viewBox=\"0 0 %d %d\" "
                 "preserveAspectRatio=\"xMinYMin slice\"><rect width=\"%d\" height=\"%d\" fill=\"#%06x\"/></svg>", size.w, size.h, size.top, size.w, size.h, size.w, size.h, p.from >> 8);
        return buf;
    }
    const double a = p.angle * 3.14159265358979323846 / 180, x = std::sin(a), y = -std::cos(a);
    const double half = (std::abs(w * x) + std::abs(h * y)) / 2;
    // (whole numbers in a tenth of the size: with some languages snprintf writes a comma into others)
    auto at = [&](double middle, double dir) { return (long)std::lround((middle + dir * half) * 10); };
    snprintf(buf, sizeof buf, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"%d\" height=\"%d\" data-top=\"%d\" viewBox=\"0 0 %d0 %d0\" "
             "preserveAspectRatio=\"xMinYMin slice\"><defs><linearGradient id=\"g\" gradientUnits=\"userSpaceOnUse\" "
             "x1=\"%ld\" y1=\"%ld\" x2=\"%ld\" y2=\"%ld\"><stop offset=\"0\" stop-color=\"#%06x\"/><stop offset=\"1\" stop-color=\"#%06x\"/>"
             "</linearGradient></defs><rect width=\"%d0\" height=\"%d0\" fill=\"url(#g)\"/></svg>",
             size.w, size.h, size.top, size.w, size.h,
             at(w / 2, -x), at(h / 2, -y), at(w / 2, x), at(h / 2, y), p.from >> 8, p.to >> 8, size.w, size.h);
    return buf;
}

// While it lives, the settings' body is drawn with the page's own colour, if it has one. `cinder` as in settings_paint. UI thread.
class SettingsColour {
public:
    explicit SettingsColour(int cinder);
    ~SettingsColour();
    SettingsColour(const SettingsColour&) = delete;
private:
    alignas(8) unsigned char draw_[8];   // a ThemesDrawWith (ui/themes.h)
};

// A gradient as gpui keeps it, over the solid colour that Discord wrote: the 0x48 bytes of a Background. `hsla` puts one colour.
inline void write_gradient(unsigned char* background, const Paint& p, void (*hsla)(unsigned char* at, uint32_t rgba)) {
    memset(background, 0, 0x48);
    const uint32_t kind = 1;             // linear, its colours mixed as sRGB (+ 4: 0)
    const float angle = (float)p.angle, first = 0, last = 1;
    memcpy(background, &kind, 4);
    memcpy(background + 0x18, &angle, 4);
    hsla(background + 0x1c, p.from);
    memcpy(background + 0x2c, &first, 4);
    hsla(background + 0x30, p.to);
    memcpy(background + 0x40, &last, 4);
}

// Whether a server is open (js/cinder/stores.js): a chat is then a channel's, else a direct message's. True when that gives the
// chat another background: it is on the screen already. Any thread.
bool server_open(bool open);

// gpui's Window::paint_image is hooked once, by install(). hook: what else wants to see each picture, with the same arguments; *orig is
// what it calls in the end. False: it isn't hooked here.
bool also_at_paint_image(void* hook, void** orig);

// Before the themes are read: which pages this Discord lets Cinder change. From then on they follow the themes that are on.
void install();

}  // namespace theme_pages
