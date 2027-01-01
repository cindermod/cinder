#pragma once
// A page's own background ("pages" in theme.json; docs/themes.md): what a theme may write there, and the login page's
// picture made from it. The names and the two forms are the theme builder's. Knows nothing of Phoenix;
// test/theme_files_test.cpp runs it.
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "json.hpp"

namespace theme_pages {

enum Page { SETTINGS, PLUGINS, THEMES, LOGIN, CHANNEL, VOICE, DIRECT, FRIENDS, PAGES };
inline constexpr const char* kNames[PAGES] = {"settings", "plugins", "themes", "login", "channel", "voice", "direct", "friends"};
inline constexpr int kDone = 1 << LOGIN | 1 << SETTINGS | 1 << PLUGINS | 1 << THEMES | 1 << CHANNEL | 1 << DIRECT | 1 << FRIENDS;   // the pages this Cinder can change
inline int g_can = 0;                        // those of them that it can change in this Discord (set before the themes are read)

// One colour, or two and the angle between them as CSS counts it: 0 to the top, 90 to the right. 0xRRGGBBAA; from 0: nothing set.
struct Paint {
    uint32_t from = 0, to = 0;
    int angle = -1;
    bool set() const { return from != 0; }
    bool gradient() const { return angle >= 0; }
    bool operator==(const Paint&) const = default;
};
using Pages = std::array<Paint, PAGES>;

// What a page of the settings has: its own, and Cinder's Plugins and Themes without one that of the settings. `cinder`:
// which of Cinder's pages it is (0 Cinder, 1 Plugins, 2 Themes), -1 for Discord's.
inline const Paint& settings_paint(const Pages& p, int cinder) {
    const Paint& own = p[cinder == 1 ? PLUGINS : cinder == 2 ? THEMES : SETTINGS];
    return own.set() ? own : p[SETTINGS];
}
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

// "pages" of a theme.json into `out`. Returns how many of them show; why others don't goes into the notes.
inline int load(const nlohmann::json& pages, Pages& out, std::vector<std::string>& notes) {
    int shown = 0, unknown = 0;
    std::string later, missing, wrong, more;
    auto add = [](std::string& list, const char* name) { list += (list.empty() ? "" : ", ") + std::string(name); };
    if (!pages.is_object()) { notes.push_back("\"pages\" could not be read"); return 0; }
    for (auto& [key, page] : pages.items()) {
        int i = 0;
        while (i < PAGES && key != kNames[i]) i++;
        if (i == PAGES) { unknown++; continue; }
        Paint p;
        const bool good = page.is_object() && page.contains("background") && page["background"].is_string() &&
                          parse(page["background"].get_ref<const std::string&>(), p);
        // What else a page has is for a newer Cinder: its colour shows all the same.
        if (page.is_object() && page.size() > page.count("background")) add(more, kNames[i]);
        if (page.is_object() && !page.empty() && !page.contains("background")) continue;
        if (!good) add(wrong, kNames[i]);
        else if (!(kDone >> i & 1)) add(later, kNames[i]);
        else if (!(g_can >> i & 1)) add(missing, kNames[i]);
        else out[(size_t)i] = p, shown++;
    }
    if (!later.empty()) notes.push_back("no own background yet for: " + later);
    if (!missing.empty()) notes.push_back("not possible in this version of Discord, the background of: " + missing);
    if (!wrong.empty()) notes.push_back("the background could not be read of: " + wrong);
    if (!more.empty()) notes.push_back("this version of Cinder only knows the background of: " + more);
    if (unknown) notes.push_back(unknown == 1 ? "1 page that Cinder doesn't know" : std::to_string(unknown) + " pages that Cinder doesn't know");
    return shown;
}

// The picture that Discord has behind the login page and the ones around it. It covers the window, so the colour goes in its
// place, in a picture of the same size. The line of a gradient is as long as in CSS: its ends are the corners' colours.
inline constexpr const char* kLoginPicture = "auth/welcome-background.svg";
inline std::string login_picture(const Paint& p) {
    if (!p.set()) return "";
    constexpr double w = 1440, h = 900;
    char buf[640];
    if (!p.gradient()) {
        snprintf(buf, sizeof buf, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1440\" height=\"900\" viewBox=\"0 0 1440 900\" "
                 "preserveAspectRatio=\"xMinYMin slice\"><rect width=\"1440\" height=\"900\" fill=\"#%06x\"/></svg>", p.from >> 8);
        return buf;
    }
    const double a = p.angle * 3.14159265358979323846 / 180, x = std::sin(a), y = -std::cos(a);
    const double half = (std::abs(w * x) + std::abs(h * y)) / 2;
    // (whole numbers in a tenth of the size: with some languages snprintf writes a comma into others)
    auto at = [&](double middle, double dir) { return (long)std::lround((middle + dir * half) * 10); };
    snprintf(buf, sizeof buf, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1440\" height=\"900\" viewBox=\"0 0 14400 9000\" "
             "preserveAspectRatio=\"xMinYMin slice\"><defs><linearGradient id=\"g\" gradientUnits=\"userSpaceOnUse\" "
             "x1=\"%ld\" y1=\"%ld\" x2=\"%ld\" y2=\"%ld\"><stop offset=\"0\" stop-color=\"#%06x\"/><stop offset=\"1\" stop-color=\"#%06x\"/>"
             "</linearGradient></defs><rect width=\"14400\" height=\"9000\" fill=\"url(#g)\"/></svg>",
             at(w / 2, -x), at(h / 2, -y), at(w / 2, x), at(h / 2, y), p.from >> 8, p.to >> 8);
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

// Before the themes are read: which pages this Discord lets Cinder change. From then on they follow the themes that are on.
void install();

}  // namespace theme_pages
