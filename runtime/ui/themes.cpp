// Themes for Phoenix: see themes.h and docs/themes-research.md.
#include <windows.h>
#include "core/seh.h"
#include "core/wpath.h"
#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <mutex>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>
#include "MinHook.h"
#include "core/header_color.h"
#include "core/mention_color.h"
#include "core/js_bundle.h"
#include "core/json_get.h"
#include "core/zip_read.h"
#include "core/safe_mode.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "ui/native_page.h"
#include "ui/theme_assets.h"
#include "ui/theme_lottie.h"
#include "ui/theme_pages.h"
#include "ui/theme_table.h"
#include "ui/themes.h"
#include "core/log.h"
#include "core/no_throw.h"
#include "core/platform.h"
#include "core/hook_batch.h"
extern std::wstring native_page_cinder_dir();
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn);   // ui/modal.cpp

namespace {

// ------------------------------------------------------------------ Phoenix functions

enum { T_CURRENT, T_RESOLVE, T_REBUILD, T_REFRESH, T_BUILTIN, T_TOKENS, T_COUNT };
// Symbol names (vp-symbols.json).
const char* const kFns[T_COUNT] = {"theme_current", "theme_resolve", "theme_rebuild_derived", "app_refresh_windows",
                                   "theme_builtin", "theme_tokens_json"};
uint8_t* g_fn[T_COUNT];

using Current = uint8_t* (*)(void* app);                    // cx.theme() -> &ManaTheme
using Resolve = uint64_t* (*)(uint64_t* out, uint8_t* theme);  // -> live table handle (out[0..5])
using AppFn = void (*)(void* app);
using Builtin = uint8_t* (*)(uint32_t id);                  // -> &ThemeDef (lazy static)
Resolve g_resolve_orig = nullptr;

constexpr int kBases = 4;              // dark, light, midnight, darker (ThemeDef: built-in id)
constexpr size_t kTableOff = 0x60;     // ThemeDef: colour table
// ThemeDef: built-in id, one byte behind the table. It moves when Discord adds colours (0xc54 from
// 2.0.102086 on, with 764 of them), so the map says where it is: field theme_def_id.
size_t g_id_off = 0xc24;
uint32_t* g_builtin[kBases];           // the built-in themes' tables, once tables_sure() found them
int g_sure = 0;                        // tables_sure's answer: 1 yes, -1 no, 0 not asked yet
const char* const kBaseNames[kBases] = {"dark", "light", "midnight", "darker"};

std::atomic<bool> g_ready{false};
std::mutex g_mu;
std::vector<std::string> g_tokens;                 // index -> name
std::unordered_map<std::string, int> g_token_idx;  // name -> index
std::vector<uint32_t> g_dark;                      // index -> default colour of the dark theme
std::vector<std::pair<int, uint32_t>> g_over[kBases];   // overrides per base (index, RGBA): plugins', then files'
std::vector<std::pair<int, uint32_t>> g_file_over[kBases];     // from the enabled theme files
// plugin -> overrides for the dark family (dark, midnight, darker) [0], for light [1], and for darker [2] (instead of [0], if any)
std::map<std::string, std::vector<std::pair<int, uint32_t>>[3]> g_plugin_over;
std::vector<uint32_t> g_defaults[kBases];   // index -> default colour of a built-in theme, read from Phoenix's once (light and darker)
int g_last_base = -1;            // base of the theme Phoenix resolved last (the one on screen)
std::vector<ThemeInfo> g_themes;
int g_mention = -1;              // index of the colour of user mentions, -1: not found
std::vector<int> g_header;       // the colours that role headers can have, by what was painted
uint32_t* g_screen = nullptr;    // the table resolved last, if it is one we may keep
// Discord may have made its theme before the resolver was hooked: themes_first_frame looks once.
enum Start { S_LOOK, S_REPAINT, S_DONE };
std::atomic<int> g_start{S_LOOK};

// What every colour theme file of the folder says, as it was read at the start or by Reload Themes. Turning a theme on or
// off happens on Discord's UI thread, which must not wait for the disk.
struct Compiled {
    std::vector<std::pair<int, uint32_t>> over[kBases];
    theme_pages::Pages pages{};   // pages with a background of their own, the same for every base
};
struct ThemeFile { ThemeInfo info; Compiled c; theme_assets::Media media; };
std::vector<ThemeFile> g_files;

// Every colour table we have written: its base and the values it had before.
struct Patched { int base; std::vector<std::pair<int, uint32_t>> old; };
std::map<uint32_t*, Patched> g_tables;

// ------------------------------------------------------------------ token names

// Keys of the first "colors" object in Phoenix's built-in theme file: all tokens, sorted, which
// is their order in a colour table.
bool read_tokens(const char* blob) {
    {
        const char* p = strstr(blob, "\"colors\"");
        if (!p || p - blob > 4096) return false;
        p = strchr(p, '{');
        if (!p) return false;
        p++;
        std::vector<std::string> names;
        std::vector<uint32_t> values;
        for (int guard = 0; guard < 4096; guard++) {
            while (*p && *p != '"' && *p != '}') p++;
            if (*p != '"') break;
            const char* k = ++p;
            while (*p && *p != '"') p++;
            names.emplace_back(k, p - k);
            p++;
            const char* v = p;
            while (*p && *p != ',' && *p != '}') p++;   // the value: "#rrggbbaa"
            std::string val(v, p - v);
            size_t h = val.find('#');
            values.push_back(h == std::string::npos ? 0 : (uint32_t)strtoul(val.substr(h + 1, 8).c_str(), nullptr, 16));
            if (*p == '}') break;
            p++;
        }
        if (names.size() < 100 || !std::is_sorted(names.begin(), names.end())) return false;
        g_tokens = std::move(names);
        g_dark = std::move(values);
    }
    for (size_t i = 0; i < g_tokens.size(); i++) g_token_idx[g_tokens[i]] = (int)i;
    return true;
}

// ------------------------------------------------------------------ colours

bool hexval(char c, int& v) {
    if (c >= '0' && c <= '9') { v = c - '0'; return true; }
    c = (char)tolower((unsigned char)c);
    if (c >= 'a' && c <= 'f') { v = c - 'a' + 10; return true; }
    return false;
}

std::string count(int n, const char* one, const char* many) { return std::to_string(n) + " " + (n == 1 ? one : many); }

std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n"), b = s.find_last_not_of(" \t\r\n");
    return a == std::string::npos ? std::string() : s.substr(a, b - a + 1);
}

std::string lower(std::string s) { for (auto& c : s) c = (char)tolower((unsigned char)c); return s; }

uint32_t pack(double r, double g, double b, double a) {
    auto c = [](double v) { return (uint32_t)std::lround(std::clamp(v, 0.0, 255.0)); };
    return c(r) << 24 | c(g) << 16 | c(b) << 8 | c(a * 255.0);
}

// Numbers inside rgb()/hsl(): commas, spaces and "/" all separate.
std::vector<std::string> args_of(const std::string& s) {
    std::vector<std::string> out;
    std::string cur;
    for (char c : s) {
        if (c == ',' || c == ' ' || c == '/' || c == '\t') { if (!cur.empty()) out.push_back(cur); cur.clear(); }
        else cur += c;
    }
    if (!cur.empty()) out.push_back(cur);
    return out;
}

double num(const std::string& s, double scale_pct) {   // "50%" -> 0.5 * scale_pct
    double v = atof(s.c_str());
    return !s.empty() && s.back() == '%' ? v / 100.0 * scale_pct : v;
}

double hue2rgb(double p, double q, double t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1.0 / 6) return p + (q - p) * 6 * t;
    if (t < 0.5) return q;
    if (t < 2.0 / 3) return p + (q - p) * (2.0 / 3 - t) * 6;
    return p;
}

// #rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba(), hsl()/hsla(), transparent/white/black.
bool parse_colour(std::string s, uint32_t& out) {
    s = lower(trim(s));
    if (s.size() > 10 && s.substr(s.size() - 10) == "!important") s = trim(s.substr(0, s.size() - 10));
    if (s == "transparent") { out = 0; return true; }
    if (s == "white") { out = 0xffffffff; return true; }
    if (s == "black") { out = 0x000000ff; return true; }
    if (!s.empty() && s[0] == '#') {
        std::string h = s.substr(1);
        int v[8];
        for (size_t i = 0; i < h.size() && i < 8; i++) if (!hexval(h[i], v[i])) return false;
        if (h.size() == 3 || h.size() == 4) {
            uint32_t r = v[0] * 17, g = v[1] * 17, b = v[2] * 17, a = h.size() == 4 ? v[3] * 17 : 255;
            out = r << 24 | g << 16 | b << 8 | a;
            return true;
        }
        if (h.size() == 6 || h.size() == 8) {
            uint32_t x = 0;
            for (size_t i = 0; i < h.size(); i++) x = x << 4 | v[i];
            out = h.size() == 6 ? x << 8 | 0xff : x;
            return true;
        }
        return false;
    }
    size_t lp = s.find('('), rp = s.rfind(')');
    if (lp == std::string::npos || rp == std::string::npos || rp < lp) return false;
    std::string fn = trim(s.substr(0, lp));
    std::vector<std::string> a = args_of(s.substr(lp + 1, rp - lp - 1));
    if (a.size() < 3) return false;
    double alpha = a.size() >= 4 ? num(a[3], 1.0) : 1.0;
    if (fn == "rgb" || fn == "rgba") {
        out = pack(num(a[0], 255), num(a[1], 255), num(a[2], 255), alpha);
        return true;
    }
    if (fn == "hsl" || fn == "hsla") {
        double h = fmod(atof(a[0].c_str()), 360.0) / 360.0;
        if (h < 0) h += 1;
        double sat = num(a[1], 1.0), l = num(a[2], 1.0);
        if (a[1].back() != '%') sat /= 100.0;
        if (a[2].back() != '%') l /= 100.0;
        double r, g, b;
        if (sat == 0) {
            r = g = b = l;
        } else {
            double q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
            r = hue2rgb(p, q, h + 1.0 / 3); g = hue2rgb(p, q, h); b = hue2rgb(p, q, h - 1.0 / 3);
        }
        out = pack(r * 255, g * 255, b * 255, alpha);
        return true;
    }
    return false;
}

// Older Discord/Vencord CSS variable names -> Phoenix tokens (unverified mapping, see the docs).
const std::unordered_map<std::string, std::vector<const char*>>& aliases() {
    static const std::unordered_map<std::string, std::vector<const char*>> m = {
        {"background-primary", {"chat-background", "background-base-lower", "chat-background-default"}},
        {"background-secondary", {"background-base-lowest", "channel-background-default"}},
        {"background-secondary-alt", {"background-secondary-alt", "background-base-low"}},
        {"background-tertiary", {"app-frame-background", "background-base-lowest"}},
        {"background-floating", {"background-surface-higher", "modal-background"}},
        {"background-modifier-hover", {"interactive-background-hover", "background-mod-subtle"}},
        {"background-modifier-selected", {"interactive-background-selected", "background-mod-normal"}},
        {"background-modifier-active", {"interactive-background-active", "background-mod-normal"}},
        {"text-normal", {"text-default"}},
        {"header-primary", {"text-strong"}},
        {"header-secondary", {"text-subtle"}},
        {"interactive-normal", {"interactive-text-default", "interactive-icon-default"}},
        {"interactive-hover", {"interactive-text-hover", "interactive-icon-hover"}},
        {"interactive-active", {"interactive-text-active", "interactive-icon-active"}},
        {"input-background", {"input-background-default"}},
        {"text-positive", {"text-feedback-positive"}},
        {"text-danger", {"text-feedback-critical"}},
        {"text-warning", {"text-feedback-warning"}},
    };
    return m;
}

// Token indexes a variable/key name stands for (empty if unknown).
std::vector<int> targets(const std::string& name) {
    std::vector<int> out;
    auto it = g_token_idx.find(name);
    if (it != g_token_idx.end()) { out.push_back(it->second); return out; }
    auto a = aliases().find(name);
    if (a != aliases().end())
        for (const char* t : a->second) {
            auto j = g_token_idx.find(t);
            if (j != g_token_idx.end()) out.push_back(j->second);
        }
    return out;
}

// ------------------------------------------------------------------ the colours on screen, for plugins (themes.h)

// More of Discord's CSS variables, only for reading (plugin_token): what a theme file can set stays in aliases(), and it
// keeps saying that Phoenix has no colour for the others. Lines are drawn as those of Cinder's own page. The numbered
// colours are the same in every theme of Discord's web client; here they are the colour that has their job.
const std::unordered_map<std::string, const char*>& web_names() {
    static const std::unordered_map<std::string, const char*> m = {
        {"background-primary", "background-base-lower"},   // (chat-background, its first alias, is "dark"'s in "darker" too)
        {"background-modifier-accent", "border-normal"},
        {"background-nested-floating", "background-surface-highest"}, {"background-mentioned", "background-feedback-mod-warning"},
        {"header-muted", "text-muted"}, {"text-primary", "text-default"}, {"text-secondary", "text-subtle"},
        {"text-tertiary", "text-muted"}, {"text-low-contrast", "text-muted"}, {"icon-primary", "icon-default"},
        {"icon-secondary", "icon-subtle"}, {"icon-tertiary", "icon-muted"}, {"border-faint", "border-subtle"},
        {"input-border", "input-border-default"}, {"input-placeholder-text", "input-placeholder-text-default"},
        {"brand", "control-primary-background-default"}, {"brand-500", "control-primary-background-default"},
        {"brand-experiment", "control-primary-background-default"}, {"brand-560", "control-primary-background-hover"},
        {"brand-experiment-560", "control-primary-background-hover"}, {"white-500", "white"},
        {"button-filled-brand-background", "control-primary-background-default"},
        {"button-filled-brand-text", "control-primary-text-default"},
        {"button-secondary-background", "control-secondary-background-default"},
        {"button-secondary-text", "control-secondary-text-default"},
        {"button-positive-background", "control-connected-background-default"},
        {"button-danger-background", "control-critical-primary-background-default"},
        {"info-positive-foreground", "text-feedback-positive"}, {"info-warning-foreground", "text-feedback-warning"},
        {"info-danger-foreground", "text-feedback-critical"}, {"info-help-foreground", "text-feedback-info"},
        {"green-360", "status-positive"}, {"yellow-300", "status-warning"}, {"red-400", "status-danger"},
        {"red-430", "status-danger"},
        {"status-idle", "icon-status-idle"}, {"status-dnd", "icon-status-dnd"}, {"status-offline", "icon-status-offline"},
        {"info-positive-background", "background-feedback-mod-positive"}, {"info-positive-text", "text-feedback-positive"},
        {"info-warning-background", "background-feedback-mod-warning"}, {"info-warning-text", "text-feedback-warning"},
        {"info-danger-background", "background-feedback-mod-critical"}, {"info-danger-text", "text-feedback-critical"},
        {"info-help-background", "background-feedback-mod-info"}, {"info-help-text", "text-feedback-info"},
        {"card-primary-bg", "card-background-default"}, {"text-link-low-saturation", "text-link"},
    };
    return m;
}

// The place of a variable's colour in the theme's table, or -1. Only once themes_init is done (g_ready): the names stay then.
int plugin_token(const std::string& name) {
    auto w = g_token_idx.count(name) ? web_names().end() : web_names().find(name);
    std::vector<int> t = targets(w == web_names().end() ? name : w->second);
    return t.empty() ? -1 : t[0];
}

constexpr int kLooks = 100;        // frames in which themes_look tries again when the theme can't be read
std::atomic<int> g_look{kLooks};   // tries left. Not 0: Discord made a theme, or Cinder wrote to one, since themes_look read it
std::mutex g_seen_mu;              // its own: JS asks for colours, and must not wait for what g_mu is held for
std::vector<uint32_t> g_seen;      // the table on screen, as read last (g_seen_mu)
constexpr int kListeners = 4;
std::atomic<void (*)()> g_listeners[kListeners];

// ------------------------------------------------------------------ theme files

std::string utf8(const std::wstring& w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), s.data(), n, nullptr, nullptr);
    return s;
}

int base_id(const std::string& name) {
    for (int i = 0; i < kBases; i++) if (lower(name) == kBaseNames[i]) return i;
    return -1;
}

void add(Compiled& c, const std::vector<int>& bases, int idx, uint32_t rgba) {
    for (int b : bases) c.over[b].emplace_back(idx, rgba);
}

// Discord's brand colour ("blurple") and the shades Phoenix derives from it (hover, active,
// lighter text/icon variants), by their dark-theme defaults.
const uint32_t kBlurple = 0x5865f2;
const uint32_t kBrandShades[] = {0x5865f2, 0x4452bb, 0x3a48a3, 0x4654c0, 0x6374f4, 0x8ca0fd, 0x94a8ff, 0x4752c4};

bool is_brand_name(const std::string& n) { return n == "brand-experiment" || n == "brand-500" || n == "brand"; }

// A theme's brand colour goes to every token whose default is blurple or one of its shades: each
// keeps its shade (the same per-channel ratio to blurple) and its own alpha. In the light theme none gets lighter than the
// colour itself: the lighter shades are for text and icons, which nobody could read on a light background.
int add_brand(Compiled& c, const std::vector<int>& bases, uint32_t rgba) {
    int n = 0;
    for (size_t i = 0; i < g_dark.size(); i++) {
        uint32_t rgb = g_dark[i] >> 8;
        bool shade = false;
        for (uint32_t sh : kBrandShades) shade |= rgb == sh;
        if (!shade) continue;
        for (int b : bases) {
            uint32_t out = 0;
            for (int ch = 0; ch < 3; ch++) {
                int sh = 24 - 8 * ch;
                double ratio = (double)(rgb >> (sh - 8) & 0xff) / (double)(kBlurple >> (sh - 8) & 0xff);
                double v = (rgba >> sh & 0xff) * (b == 1 ? (std::min)(ratio, 1.0) : ratio);
                out |= (uint32_t)std::lround(std::clamp(v, 0.0, 255.0)) << sh;
            }
            c.over[b].emplace_back((int)i, out | (g_dark[i] & 0xff));   // (the token's own alpha)
        }
        n++;
    }
    return n;
}

// Phoenix's own theme format ("Mana JSON"): {"name", "author", "themes": [{"base", "colors": {}}]}
// or a single theme object with "colors". A theme without a base applies to all dark bases.
// read, media: for the pictures and sounds of a packaged theme (ui/theme_assets.h).
void load_json(const std::string& text, ThemeInfo& info, Compiled& c, bool packaged = false, const theme_assets::Read& read = nullptr, theme_assets::Media* media = nullptr) {
    nlohmann::json j = json_file(text, true);
    if (j.is_discarded() || !j.is_object()) { info.notes.push_back("not valid JSON"); return; }
    if (packaged) {
        if (j.contains("format") && (!j["format"].is_number_integer() || j["format"] != 1)) {
            info.notes.push_back("unsupported theme format");
            return;
        }
        const std::string name = json_str(j, "name");
        if (name.empty() || name.size() > 256 || name.find_first_not_of(" ") == std::string::npos ||
            std::any_of(name.begin(), name.end(), [](unsigned char ch) { return ch < 32 || ch == 127; })) {
            info.notes.push_back("theme.json needs a name");
            return;
        }
        if (read && media) {
            *media = theme_assets::load(j, read, info.notes);
            info.icons = media->icon_count();
            info.home = media->icons[theme_assets::HOME] != nullptr;
            info.taskbar = media->icons[theme_assets::TASKBAR] || media->icons[theme_assets::BADGE];
            info.tray = std::any_of(media->icons.begin() + theme_assets::TRAY, media->icons.end(), [](const auto& p) { return p != nullptr; });
            info.sounds = media->sound_count();
            media->boost = theme_lottie::load(j, read, info.notes);
            info.peek = media->boost.peeks();
            info.boost_row = media->boost.row != nullptr;
        }
    }
    if (j.contains("pages")) info.colours += theme_pages::load(j["pages"], c.pages, info.notes, packaged ? read : nullptr);
    if (j.contains("name") && j["name"].is_string()) info.name = j["name"];
    if (j.contains("author") && j["author"].is_string()) info.author = j["author"];
    if (j.contains("description") && j["description"].is_string()) info.description = j["description"];
    std::vector<nlohmann::json> entries;
    if (j.contains("themes") && j["themes"].is_array()) for (auto& t : j["themes"]) entries.push_back(t);
    else entries.push_back(j);
    int unknown = 0, bad = 0;
    for (auto& t : entries) {
        if (!t.is_object() || !t.contains("colors") || !t["colors"].is_object()) continue;
        std::vector<int> bases;
        std::string b = json_str(t, "base", json_str(t, "id"));   // a number there is no name of a base
        int id = base_id(b);
        if (id == 1) bases = {1};
        else if (id >= 0) bases = {id};
        else bases = {0, 2, 3};
        if (id == 0) bases = {0, 2, 3};   // "dark" also covers midnight and darker
        for (auto& [k, v] : t["colors"].items()) {
            uint32_t rgba;
            if (!v.is_string() || !parse_colour(v.get<std::string>(), rgba)) { bad++; continue; }
            if (is_brand_name(k)) { add_brand(c, bases, rgba); info.colours++; continue; }
            std::vector<int> idx = targets(k);
            if (idx.empty()) { unknown++; continue; }
            for (int i : idx) add(c, bases, i, rgba);
            info.colours++;
        }
    }
    if (unknown) info.notes.push_back(count(unknown, "unknown colour name", "unknown colour names"));
    if (bad) info.notes.push_back(count(bad, "colour that could not be read", "colours that could not be read"));
}

std::string strip_comments(const std::string& s) {
    std::string out;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '/' && i + 1 < s.size() && s[i + 1] == '*') {
            size_t e = s.find("*/", i + 2);
            if (e == std::string::npos) break;
            i = e + 1;
        } else {
            out += s[i];
        }
    }
    return out;
}

// Vencord/BetterDiscord-style CSS: only custom-property declarations are used (`--name: colour;`).
// :root, html, body, .visual-refresh apply to every base; .theme-light / .theme-dark / ... to theirs.
// The header comment's @name/@author/@description are read like Vencord does.
void load_css(const std::string& raw, ThemeInfo& info, Compiled& c) {
    auto meta = [&](const char* tag) {
        size_t p = raw.find(tag);
        if (p == std::string::npos) return std::string();
        p += strlen(tag);
        size_t e = raw.find('\n', p);
        return utf8_repair(trim(raw.substr(p, e == std::string::npos ? std::string::npos : e - p)));   // shown by Phoenix
    };
    if (!meta("@name").empty()) info.name = meta("@name");
    info.author = meta("@author");
    info.description = meta("@description");
    std::string s = strip_comments(raw);
    // Pass 1: declarations per block, with the bases the block's selector covers.
    struct Decl { std::vector<int> bases; std::string name, value; };
    std::vector<Decl> decls;
    std::unordered_map<std::string, std::string> vars;   // for var(): the last declaration wins
    int ignored_rules = 0, imports = 0;
    size_t i = 0;
    while (i < s.size()) {
        size_t open = s.find('{', i);
        if (open == std::string::npos) break;
        std::string sel = lower(trim(s.substr(i, open - i)));
        size_t semi = sel.rfind(';');
        if (semi != std::string::npos) sel = trim(sel.substr(semi + 1));
        if (sel.rfind("@", 0) == 0) {          // @media / @supports: look inside
            i = open + 1;
            continue;
        }
        size_t close = s.find('}', open);
        if (close == std::string::npos) break;
        std::string body = s.substr(open + 1, close - open - 1);
        std::set<int> covered;
        std::stringstream list(sel);   // each selector of a list for itself: ":root, .theme-light" is every base
        for (std::string one; std::getline(list, one, ',');) {
            one = trim(one);
            std::set<int> of;
            if (one.find(".theme-light") != std::string::npos) of.insert(1);
            if (one.find(".theme-darker") != std::string::npos) of.insert(3);
            if (one.find(".theme-midnight") != std::string::npos) of.insert(2);
            if (one.find(".theme-dark") != std::string::npos && one.find(".theme-darker") == std::string::npos) of.insert({0, 2, 3});
            if (of.empty() && (one.find(":root") != std::string::npos || one == "html" || one == "body" ||
                               one.find(".visual-refresh") != std::string::npos))
                of = {0, 1, 2, 3};
            covered.merge(of);
        }
        const std::vector<int> bases(covered.begin(), covered.end());
        bool any = false, other = false;
        std::stringstream ds(body);
        std::string d;
        while (std::getline(ds, d, ';')) {
            d = trim(d);
            if (d.empty()) continue;
            size_t colon = d.find(':');
            if (d.rfind("--", 0) != 0 || colon == std::string::npos) { other = true; continue; }
            std::string name = trim(d.substr(2, colon - 2)), value = trim(d.substr(colon + 1));
            vars[name] = value;
            if (!bases.empty()) { decls.push_back({bases, name, value}); any = true; }
        }
        if (other || (!any && !bases.empty()) || bases.empty()) ignored_rules++;
        i = close + 1;
    }
    for (size_t p = 0; (p = s.find("@import", p)) != std::string::npos; p += 7) imports++;
    // Pass 2: resolve var() and apply.
    auto resolve = [&](std::string v) {
        for (int depth = 0; depth < 8; depth++) {
            size_t p = v.find("var(");
            if (p == std::string::npos) break;
            if (v.size() > 1000) return std::string();   // no colour, and many of these would take seconds
            size_t e = v.find(')', p);
            if (e == std::string::npos) break;
            std::string inner = v.substr(p + 4, e - p - 4), fallback;
            size_t comma = inner.find(',');
            if (comma != std::string::npos) { fallback = trim(inner.substr(comma + 1)); inner = inner.substr(0, comma); }
            inner = trim(inner);
            if (inner.rfind("--", 0) == 0) inner = inner.substr(2);
            auto it = vars.find(inner);
            v = v.substr(0, p) + (it != vars.end() ? it->second : fallback) + v.substr(e + 1);
        }
        return v;
    };
    int unknown = 0;
    for (auto& d : decls) {
        uint32_t rgba;
        if (is_brand_name(d.name)) {
            if (parse_colour(resolve(d.value), rgba)) { add_brand(c, d.bases, rgba); info.colours++; }
            continue;
        }
        std::vector<int> idx = targets(d.name);
        if (idx.empty()) { unknown++; continue; }
        if (!parse_colour(resolve(d.value), rgba)) continue;   // not a colour (sizes, fonts, ...)
        for (int t : idx) add(c, d.bases, t, rgba);
        info.colours++;
    }
    if (unknown) info.notes.push_back(count(unknown, "variable Phoenix has no colour for", "variables Phoenix has no colour for"));
    if (ignored_rules) info.notes.push_back(count(ignored_rules, "CSS rule not supported on Phoenix", "CSS rules not supported on Phoenix"));
    if (imports) info.notes.push_back("@import is not supported");
}

constexpr const char* kSoundsOff = "themeSoundsOff";       // themes whose sounds aren't wanted
std::vector<std::string> enabled_list(const char* key = "enabledThemes") {
    std::vector<std::string> out;
    nlohmann::json v = cinder_setting("Cinder", key);
    if (v.is_array()) for (auto& e : v) if (e.is_string()) out.push_back(e);
    return out;
}

// The large backgrounds of Discord's pages, each with the ones whose colour it takes when the themes that are on leave it
// out, the nearest first. In "midnight" they are all black and in "darker" nearly so: one that a theme forgot is a dark hole
// next to its colours, as the page beside the settings menu was.
struct Backdrop { const char* name; const char* like[4]; };
const Backdrop kBackdrops[] = {
    {"app-frame-background", {"background-base-lowest", "background-base-lower", "background-base-low", "chat-background"}},
    {"background-base-lowest", {"background-base-lower", "app-frame-background", "background-base-low", "chat-background"}},
    {"background-base-lower", {"chat-background", "background-base-low", "background-base-lowest", "app-frame-background"}},
    {"background-base-low", {"background-base-lower", "chat-background", "background-base-lowest", "app-frame-background"}},
    {"chat-background", {"background-base-lower", "background-base-low", "background-base-lowest", "app-frame-background"}},
};

// The colours for the large backgrounds that `set` (the theme files' colours for one base) has none for. Nothing when it has
// fewer than two of them: a theme that changes one place only means that place. But chat-background alone means the chat, which
// Discord draws with background-base-lower (docs/themes-research.md, 7). One that can be seen through isn't copied.
std::vector<std::pair<int, uint32_t>> forgotten(const std::vector<std::pair<int, uint32_t>>& set) {
    std::map<std::string, uint32_t> has;
    for (const Backdrop& b : kBackdrops) {
        auto at = g_token_idx.find(b.name);
        if (at == g_token_idx.end()) continue;
        for (auto& [idx, rgba] : set) if (idx == at->second) has[b.name] = rgba;   // the last one counts
    }
    std::vector<std::pair<int, uint32_t>> out;
    if (has.size() < 2) {
        const auto chat = has.find("chat-background");
        const auto drawn = g_token_idx.find("background-base-lower");
        if (chat != has.end() && drawn != g_token_idx.end() && (chat->second & 0xff) == 0xff) out.emplace_back(drawn->second, chat->second);
        return out;
    }
    for (const Backdrop& b : kBackdrops) {
        auto at = g_token_idx.find(b.name);
        if (at == g_token_idx.end() || has.count(b.name)) continue;
        for (const char* like : b.like) {
            auto from = has.find(like);
            if (from == has.end() || (from->second & 0xff) != 0xff) continue;
            out.emplace_back(at->second, from->second);
            break;
        }
    }
    return out;
}

// g_over from what the enabled theme files forgot, plugins' colours (their dark ones for dark, midnight and darker, unless they have
// some for darker, their light ones for light) and the theme files' own after them: a theme file wins, and what it forgot only counts where nobody says
// anything (g_mu held).
void compose() {
    for (int b = 0; b < kBases; b++) {
        g_over[b] = forgotten(g_file_over[b]);
        for (auto& [plugin, over] : g_plugin_over) {
            const auto& o = over[b == 1 ? 1 : b == 3 && !over[2].empty() ? 2 : 0];
            g_over[b].insert(g_over[b].end(), o.begin(), o.end());
        }
        g_over[b].insert(g_over[b].end(), g_file_over[b].begin(), g_file_over[b].end());
    }
}

constexpr uintmax_t kMaxThemeBytes = 4 << 20;
std::string without_bom(std::string s) { return s.size() >= 3 && (uint8_t)s[0] == 0xef ? s.substr(3) : s; }

// Whether it has colours for Discord's dark theme or its light one alone. A page's background is for both.
void sides(ThemeFile& t) {
    for (const auto& page : t.c.pages) if (page.any()) return;
    const bool light = !t.c.over[1].empty(), dark = !t.c.over[0].empty() || !t.c.over[2].empty() || !t.c.over[3].empty();
    t.info.only = dark == light ? -1 : light;
}

// A folder theme has one fixed manifest. Ignore links, nested folders and unrelated files.
bool theme_entry(const std::filesystem::path& path, std::filesystem::file_type type) {
    std::error_code ec;
    if (std::filesystem::symlink_status(path, ec).type() != type || ec) return false;
#ifdef _WIN32
    const auto flags = GetFileAttributesW(path.c_str());
    if (flags == INVALID_FILE_ATTRIBUTES || (flags & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
#endif
    return true;
}

// A file that a packaged theme names, from its zip or its folder.
theme_assets::Read reader(userplugins::Zip* zip, const std::filesystem::path& folder) {
    return [zip, folder](const std::string& path, size_t max, std::string& out) -> std::string {
        return zip ? zip->read_one(path, max, out) : theme_assets::read_in_folder(folder, path, max, out);
    };
}

// Reads one file of the themes folder. Whatever is in it, the other themes go on: this runs where Cinder starts.
bool read_theme(const std::wstring& path, const std::string& ext, ThemeFile& t) {
    std::error_code ec;
    std::filesystem::path p(wpath(path));
    if (ext == "folder") {
        if (!theme_entry(p, std::filesystem::file_type::directory)) return false;
        p /= "theme.json";
        if (!theme_entry(p, std::filesystem::file_type::regular)) return false;
    }
    if (ext == "ctheme" && !theme_entry(p, std::filesystem::file_type::regular)) return false;
    if (!std::filesystem::is_regular_file(p, ec)) { t.info.notes.push_back("not a file"); return true; }   // (reading a pipe would never end)
    const uintmax_t size = std::filesystem::file_size(p, ec);
    if (!ec && ext == "folder" && size > 256 * 1024) { t.info.notes.push_back("theme.json is larger than 256 KB"); return true; }
    if (!ec && size > kMaxThemeBytes) { t.info.notes.push_back("larger than 4 MB, not read"); return true; }
    if (ec) { t.info.notes.push_back("could not read file size"); return true; }
    std::ifstream f(p, std::ios::binary);
    std::string text((size_t)size, char{});
    if (!f.is_open() || !f.read(text.data(), (std::streamsize)size) || f.peek() != std::char_traits<char>::eof() || f.bad()) {
        t.info.notes.push_back("could not be read");
        return true;
    }
    if (ext == "ctheme") {
        userplugins::Zip zip(std::move(text), kMaxThemeBytes, userplugins::Zip::Kind::Theme);
        if (!zip.read("theme.json", text)) { t.info.notes.push_back(zip.problem()); return true; }
        load_json(without_bom(std::move(text)), t.info, t.c, true, reader(&zip, {}), &t.media);
        sides(t);
        return true;
    }
    text = without_bom(std::move(text));
    if (ext == "css") load_css(text, t.info, t.c);
    else if (ext == "folder") load_json(text, t.info, t.c, true, reader(nullptr, p.parent_path()), &t.media);
    else load_json(text, t.info, t.c);
    sides(t);
    return true;
}

// The themes that come with Cinder: "themes/<file>" in the library (tools/embed_js.py). Nobody's folder has them, so nothing
// there can be changed or lost, and a file of the person's own with the same name takes the place of one.
void add_ours(std::vector<ThemeFile>& files) {
    constexpr std::string_view at = "themes/";
    const size_t own = files.size();
    for (const EmbeddedJs* e = cinder_js_files; e->path; e++) {
        const std::string_view path = e->path;
        if (!path.starts_with(at)) continue;
        ThemeFile t;
        t.info.file = path.substr(at.size());
        t.info.name = t.info.file.substr(0, t.info.file.find_last_of('.'));
        t.info.ours = true;
        if (std::any_of(files.begin(), files.begin() + own, [&](const ThemeFile& f) { return lower(f.info.file) == lower(t.info.file); })) continue;
        const std::string text(e->data, e->size);
        if (!cinder_no_throw("themes: one of Cinder's", [&] { if (path.ends_with(".css")) load_css(text, t.info, t.c); else load_json(text, t.info, t.c); })) continue;
        sides(t);
        files.push_back(std::move(t));
    }
}

std::vector<ThemeFile> read_files() {
    std::vector<ThemeFile> files;
    std::wstring dir = themes_dir();
    if (!dir.empty()) CreateDirectoryW(dir.c_str(), nullptr);
    WIN32_FIND_DATAW fd;
    HANDLE h = dir.empty() ? INVALID_HANDLE_VALUE : FindFirstFileW((dir + L"\\*").c_str(), &fd);
    if (h != INVALID_HANDLE_VALUE) {
        do {
            const bool folder = (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
            std::wstring w = fd.cFileName;
            std::string file = utf8(w), ext = lower(file.substr(file.find_last_of('.') + 1));
            if (file.empty() || file == "." || file == ".." || file.find_first_of("/\\") != std::string::npos) continue;
            if (folder) ext = "folder";
            else if (ext != "json" && ext != "css" && ext != "ctheme") continue;
            // A name that isn't valid text: Phoenix couldn't show it, and settings.json couldn't keep it.
            if (utf8_repair(file) != file || file.find("\xEF\xBF\xBD") != std::string::npos) {
                vp_log("themes: a file was left out, as its name isn't valid text");
                continue;
            }
            ThemeFile t;
            t.info.file = folder ? file + "/theme.json" : file;
            t.info.name = folder ? file : file.substr(0, file.find_last_of('.'));
            bool include = true;
            if (!cinder_no_throw("themes: a file", [&] { include = read_theme(dir + L"\\" + w, ext, t); })) {
                t.c = {};
                t.info.notes = {"could not be read"};
            }
            if (!include) continue;
            files.push_back(std::move(t));
        } while (FindNextFileW(h, &fd));
        FindClose(h);
    }
    add_ours(files);
    std::sort(files.begin(), files.end(), [](const ThemeFile& a, const ThemeFile& b) { return a.info.ours != b.info.ours ? b.info.ours : _stricmp(a.info.name.c_str(), b.info.name.c_str()) < 0; });
    return files;
}

std::vector<void (*)(const theme_assets::Media&)> g_on_media;   // g_mu
theme_assets::Media g_media;                                // of the themes that are on (g_mu)
std::mutex g_media_mu;                                      // one listener's call at a time, each with the newest (taken before g_mu)
void tell_media() {
    std::lock_guard<std::mutex> one(g_media_mu);
    std::unique_lock<std::mutex> lk(g_mu);
    const theme_assets::Media m = g_media;
    const auto listeners = g_on_media;
    lk.unlock();
    for (auto fn : listeners) fn(m);
}

void (*g_on_pages)(const theme_pages::Pages&) = nullptr;   // g_mu
theme_pages::Pages g_pages_now{};                          // of the themes that are on (g_mu)
LoginFrom g_login_from;                                    // which of them the login page is from (g_mu)
void tell_pages() {
    static std::mutex one;                                 // one call at a time, each with the newest (taken before g_mu)
    std::lock_guard<std::mutex> only(one);
    std::unique_lock<std::mutex> lk(g_mu);
    const auto now = g_pages_now;
    const auto fn = g_on_pages;
    lk.unlock();
    if (fn) fn(now);
}
// How the settings name a theme that comes with Cinder. No file is called that (a folder "cinder" is "cinder/theme.json", and
// none of ours has that name), so the name of a file that somebody had on and deleted turns none of Cinder's on.
std::string ours_name(const std::string& file) { return "cinder/" + lower(file); }
// Whether this name of the settings means this theme. A file that takes the place of one of Cinder's is on as that one was.
bool means(const std::string& name, const ThemeInfo& t) { return (!t.ours && name == t.file) || name == ours_name(t.file); }

// Enabled themes in the order they were turned on; later ones win.
bool g_read = false;     // the themes folder was read (g_mu)
void choose_locked() {
    std::lock_guard<std::mutex> lk(g_mu);
    const std::vector<std::string> on = enabled_list();   // (under g_mu: Reload Themes must not end with an older list than a switch)
    const std::vector<std::string> quiet = enabled_list(kSoundsOff);
    g_themes.clear();
    for (const ThemeFile& f : g_files) {
        g_themes.push_back(f.info);
        g_themes.back().enabled = std::any_of(on.begin(), on.end(), [&](const std::string& name) { return means(name, f.info); });
        g_themes.back().sounds_on = std::none_of(quiet.begin(), quiet.end(), [&](const std::string& name) { return means(name, f.info); });
    }
    for (auto& over : g_file_over) over.clear();
    g_pages_now = {};
    g_login_from = {on, "", "", g_read};
    for (const std::string& name : on)
        for (const ThemeFile& f : g_files)
            if (means(name, f.info) && !cinder_safe_start()) {   // (listed as on, but not drawn)
                for (int b = 0; b < kBases; b++) g_file_over[b].insert(g_file_over[b].end(), f.c.over[b].begin(), f.c.over[b].end());
                for (size_t i = 0; i < theme_pages::PAGES; i++) if (f.c.pages[i].any()) g_pages_now[i] = f.c.pages[i];
                if (const auto& login = f.c.pages[theme_pages::LOGIN]; login.any()) g_login_from = {on, name, login.picture ? login.picture->path : "", g_read};
            }
    compose();
    g_media = {};
    for (const std::string& name : on)
        for (const ThemeFile& f : g_files)
            if (means(name, f.info) && !cinder_safe_start()) {
                theme_assets::Media m = f.media;
                if (std::any_of(quiet.begin(), quiet.end(), [&](const std::string& q) { return means(q, f.info); })) m.sounds = {};
                g_media.add(m);
            }
}
void tell() { tell_media(); tell_pages(); }
void choose() { choose_locked(); tell(); }

void load_all() {
    static std::mutex one;   // (Reload Themes clicked twice)
    std::lock_guard<std::mutex> only(one);
    std::vector<ThemeFile> files = read_files();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        static uint64_t revision = 0;
        ++revision;
        for (auto& f : files) f.info.revision = revision;
        g_files = std::move(files);
        g_read = true;
    }
    choose();
}

// ------------------------------------------------------------------ writing tables

// The handle that a handle leads to (only Linux builds are known to have such ones). On a fault it stays one without a table.
void open_handle(uint64_t& tag, uint8_t*& p) {
#ifdef __linux__
    SEH_TRY { theme_table::follow(tag, p); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return; }
#else
    (void)tag, (void)p;
#endif
}
uint32_t* table_of(uint64_t tag, uint8_t* p) { return theme_table::at(tag, p, kTableOff); }

uint32_t read_at(const uint32_t* t, size_t i) {
    SEH_TRY { return t[i]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}
int id_at(const uint8_t* def) {
    SEH_TRY { return def[g_id_off]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}
// Built-in theme b's definition; null on a fault. A function of its own so that the loops over
// them do not run across the guard (core/seh.h).
uint8_t* builtin_def(int b) {
    SEH_TRY { return ((Builtin)g_fn[T_BUILTIN])(b); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

// Asked before anything is written (g_mu held): whether the built-in themes are laid out as this file thinks. Each has
// its id where it is looked for, and the dark one has the colours that Discord's theme file gives for it. Otherwise the
// tables lie elsewhere on this build, and themes stay off.
bool tables_sure() {
    if (g_sure) return g_sure > 0;
    size_t n = g_tokens.size(), same = 0;
    int ids = 0;
    for (int b = 0; b < kBases; b++) {
        uint8_t* def = builtin_def(b);
        g_builtin[b] = def ? (uint32_t*)(def + kTableOff) : nullptr;
        ids += def && id_at(def) == b;
    }
    // "#rrggbb" in the file is ff behind it in the table. A few may differ: nearly all have to be right.
    if (g_builtin[0])
        for (size_t i = 0; i < n; i++) {
            uint32_t v = read_at(g_builtin[0], i);
            same += v == g_dark[i] || v == (g_dark[i] << 8 | 0xff);
        }
    g_sure = n && ids == kBases && same * 10 >= n * 9 ? 1 : -1;
    if (g_sure < 0) {
        g_ready = false;
        vp_log("themes: the colour tables aren't where they are expected (%zu of %zu colours, %d of %d ids), themes off", same, n, ids, kBases);
    }
    return g_sure > 0;
}

// ThemesDrawWith's colour: the table, which one, what it was and what it is now (g_mu). Other code that writes to the table, or
// notes what is in it, takes it out meanwhile (Aside).
struct { uint32_t* table = nullptr; size_t index = 0; uint32_t was = 0, now = 0; } g_lent;
// One colour of a table, several times for each picture drawn: guarded, because asking what memory it is reads a file on Linux.
bool lend(uint32_t* at, uint32_t rgba, uint32_t* was) {
    SEH_TRY {
        if (was) *was = *at;
        *at = rgba;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
bool peek(const uint32_t* at, uint32_t* now) {
    SEH_TRY { *now = *at; return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
struct Aside {
    bool on;
    explicit Aside(const uint32_t* t) : on(t && t == g_lent.table) { if (on) t_() = g_lent.was; }
    ~Aside() { if (on) { g_lent.was = t_(); t_() = g_lent.now; } }
    static uint32_t& t_() { return g_lent.table[g_lent.index]; }
};

// Restores what we changed in a table, then writes the base's current overrides (g_mu held). False: nothing written.
bool patch_table(uint32_t* t, int base) {
    if (!t || g_sure <= 0 || base < 0 || base >= kBases || g_tokens.empty()) return false;
    size_t n = g_tokens.size();
    if (!theme_table::writable(t, n * 4)) return false;   // checked memory: plain writes from here on
    Aside aside(t);
    {
        auto it = g_tables.find(t);
        if (it != g_tables.end()) {
            for (auto r = it->second.old.rbegin(); r != it->second.old.rend(); ++r) t[r->first] = r->second;
            it->second.old.clear();
        } else {
            it = g_tables.emplace(t, Patched{base, {}}).first;
        }
        it->second.base = base;
        for (auto& [idx, rgba] : g_over[base]) {
            if ((size_t)idx >= n) continue;
            it->second.old.emplace_back(idx, t[idx]);
            t[idx] = rgba;
        }
    }
    return true;
}

// The table behind a handle, ready to be written to: kept alive the first time (g_tables remembers
// it). Null when that isn't possible: Phoenix could free such a table while we still know its address.
// Tag 0 is a built-in theme's table and nothing else.
uint32_t* live_table(uint64_t tag, uint8_t* p) {
    uint32_t* t = table_of(tag, p);
    if (!t || g_tables.count(t)) return t;
    if (tag == 0) {
        if (std::find(std::begin(g_builtin), std::end(g_builtin), t) != std::end(g_builtin)) return t;
    } else if (theme_table::pin(tag, p, kTableOff, g_tokens.size() * 4)) return t;
    static bool said = false;   // g_mu held
    if (!said) { said = true; vp_log("themes: the current theme's colours aren't where they are expected, left as they are"); }
    return nullptr;
}

// Tells who looks for mentions and role headers what colour they have in the theme's table now (g_mu held). t can be a table that isn't
// kept, right after Phoenix made it.
void tell_colors(const uint32_t* t) {
    if (t && g_mention >= 0) mention_color::theme(read_at(t, (size_t)g_mention));
    header_color::theme_changed();
    if (!t || g_header.empty()) return;
    uint32_t v = read_at(t, (size_t)g_header[0]);
    for (int i : g_header) if (read_at(t, (size_t)i) >> 8 != v >> 8) return;   // which of them it is isn't known yet
    header_color::learn(v);
}

int base_of_theme(uint8_t* theme) {
    SEH_TRY {
        uint64_t tag = *(uint64_t*)theme;
        uint8_t* p = *(uint8_t**)(theme + 8);
        uint8_t* def = tag == 0 ? p : tag == 1 ? p + 0x10 : nullptr;
        if (!def) return 0;
        uint8_t id = def[g_id_off];
        return id < kBases ? id : 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return 0;
    }
}

void patch_builtins() {
    for (int b = 0; b < kBases; b++) patch_table(g_builtin[b], b);
}

// Phoenix resolves a theme into its live table on every theme change (base, gradient, contrast,
// per-window). Our overrides go into the result. Only tables are written here: Phoenix is in the
// middle of setting the theme, so nothing of Phoenix's is called.
bool g_builtins_done = false;
uint64_t* __fastcall hook_resolve(uint64_t* out, uint8_t* theme) {
    uint64_t* r = g_resolve_orig(out, theme);
    std::lock_guard<std::mutex> lk(g_mu);
    if (!tables_sure()) return r;
    if (!g_builtins_done) { g_builtins_done = true; patch_builtins(); }
    if (!r) return r;
    int base = base_of_theme(theme);
    g_last_base = base;
    uint64_t tag = r[0];
    uint8_t* p = (uint8_t*)r[1];
    open_handle(tag, p);
    g_screen = live_table(tag, p);
    patch_table(g_screen, base);
    tell_colors(g_screen ? g_screen : tag ? table_of(tag, p) : nullptr);
    g_look = kLooks;
    return r;
}

// cx.theme() and its live table handle (+0x10 tag, +0x18 ptr); null on a fault.
uint8_t* current_handle(void* app, uint64_t& tag, uint8_t*& p) {
    SEH_TRY {
        uint8_t* theme = ((Current)g_fn[T_CURRENT])(app);
        tag = *(uint64_t*)(theme + 0x10);
        p = *(uint8_t**)(theme + 0x18);
#ifdef __linux__
        theme_table::follow(tag, p);
#endif
        return theme;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return nullptr;
    }
}

bool read_table(uint32_t* dst, const uint32_t* t, size_t n) {
    SEH_TRY { memcpy(dst, t, n * 4); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// ManaTheme + 0xa0: whether the gradient at + 0x40 is there, 2 for none (docs/themes-research.md, 2.3).
bool has_gradient(const uint8_t* theme) {
    SEH_TRY { return theme[0xa0] < 2; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool repaint(void* app) {
    SEH_TRY {
        ((AppFn)g_fn[T_REBUILD])(app);    // fonts, shadows and the colours cached outside the table
        ((AppFn)g_fn[T_REFRESH])(app);    // re-render every window
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

}  // namespace

std::wstring themes_dir() {
    std::wstring base = native_page_cinder_dir();
    return base.empty() ? base : base + L"\\themes";
}

bool themes_init(uint8_t* /*exe*/) {
    if (g_ready) return true;
    for (int i = 0; i < T_COUNT; i++) {
        g_fn[i] = cinder_symbol_opt(kFns[i]);
        if (!g_fn[i]) { vp_log("themes: %s not found on this build, themes off", kFns[i]); return false; }
    }
    if (!read_tokens((const char*)g_fn[T_TOKENS])) { vp_log("themes: token names not readable, themes off"); return false; }
    g_mention = mention_color::token(g_tokens);
    if (g_mention >= 0) {
        vp_log("themes: mentions have the colour %s (#%06x in dark)", g_tokens[g_mention].c_str(), g_dark[g_mention] >> 8);
    } else {
        std::string like;
        for (auto& t : g_tokens) if (t.find("mention") != std::string::npos) like += " " + t;
        vp_log("themes: no colour for mentions known, only:%s", like.c_str());
    }
    // A map without the field is from a finder that did not know it yet (Linux): then 0xc24, which was right on every
    // build with 752 colours. tables_sure() proves the place, whichever it is, before anything is written.
    int64_t id_off = cinder_field_opt("theme_def_id", 0xc24);
    if (id_off < (int64_t)(kTableOff + 4 * g_tokens.size()) || id_off > 0x4000) {
        vp_log("themes: %zu colours do not fit before the theme's id at %#llx, themes off", g_tokens.size(), (unsigned long long)id_off);
        return false;
    }
    g_id_off = (size_t)id_off;
    load_all();
    MH_STATUS st = MH_CreateHook(g_fn[T_RESOLVE], (void*)&hook_resolve, (void**)&g_resolve_orig);
    if (st == MH_OK) st = cinder_enable_hook(g_fn[T_RESOLVE]);
    if (st != MH_OK) { vp_log("themes: resolver hook failed (%s), themes off", MH_StatusToString(st)); return false; }
    size_t n = 0, ours = 0;
    for (auto& t : g_themes) n += t.enabled, ours += t.ours;
    vp_log("themes: ready, %zu tokens, %zu theme files, %zu of Cinder's own, %zu enabled", g_tokens.size(), g_themes.size() - ours, ours, n);
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_sure < 0) return false;   // the hook ran already and found them elsewhere
    g_ready = true;
    return true;
}

bool themes_ready() { return g_ready; }

LoginFrom themes_login_from() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_login_from;
}

void themes_page_picture(const std::shared_ptr<const std::string>& file, const std::string& why) {
    if (why.empty()) {
        modal_run_ui([](const void*, void* app, void*) { themes_apply(app); });   // (a frame alone shows each view as it was)
        native_page_request_redraw();
        return;
    }
    std::lock_guard<std::mutex> lk(g_mu);
    for (ThemeFile& f : g_files)
        for (int i = 0; i < theme_pages::PAGES; i++) {
            if (!f.c.pages[i].picture || (f.c.pages[i].picture->file != file && *f.c.pages[i].picture->file != *file)) continue;
            const std::string note = theme_pages::picture_note(i, why);
            if (std::find(f.info.notes.begin(), f.info.notes.end(), note) != f.info.notes.end()) continue;
            f.info.notes.push_back(note);
            for (ThemeInfo& t : g_themes) if (t.file == f.info.file) t.notes.push_back(note);
        }
}

void themes_on_media(void (*fn)(const theme_assets::Media&)) {
    { std::lock_guard<std::mutex> lk(g_mu); g_on_media.push_back(fn); }
    tell_media();
}

void themes_on_pages(void (*fn)(const theme_pages::Pages&)) {
    { std::lock_guard<std::mutex> lk(g_mu); g_on_pages = fn; }
    tell_pages();
}

// Guarded read of one token of the current theme's table (no C++ objects here: C2712 on Windows).
static uint32_t read_token(uint64_t tag, uint8_t* p, size_t idx, uint32_t fallback) {
    SEH_TRY {
        uint32_t* t = table_of(tag, p);
        return t ? t[idx] : fallback;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return fallback;
    }
}

std::string themes_header_color(uint32_t rgba) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_ready || !g_screen) return "theme not known";
    std::vector<int> now, both;
    for (size_t i = 0; i < g_tokens.size(); i++) if (read_at(g_screen, i) >> 8 == rgba >> 8) now.push_back((int)i);
    for (int i : now) if (std::find(g_header.begin(), g_header.end(), i) != g_header.end()) both.push_back(i);
    g_header = both.empty() ? now : both;   // each theme it was seen in leaves fewer
    std::string names;
    for (size_t i = 0; i < g_header.size() && i < 8; i++) names += (i ? " " : "") + g_tokens[(size_t)g_header[i]];
    if (g_header.size() > 8) names += " and " + std::to_string(g_header.size() - 8) + " more";
    return names.empty() ? "none of the theme's" : names;
}

uint32_t themes_token(void* app, const char* name, uint32_t fallback) {
    if (!g_ready || !app || !name) return fallback;
    auto it = g_token_idx.find(name);
    if (it == g_token_idx.end()) return fallback;
    uint64_t tag = 0;
    uint8_t* p = nullptr;
    if (!current_handle(app, tag, p)) return fallback;
    return read_token(tag, p, (size_t)it->second, fallback);
}

bool themes_under_gradient(void* app) {
    uint64_t tag = 0;
    uint8_t* p = nullptr;
    const uint8_t* theme = g_ready && app ? current_handle(app, tag, p) : nullptr;
    // With a gradient Discord draws with a table of its own making, so not with a built-in one (tag 0): a build that keeps something
    // else in that byte isn't taken for one with a gradient.
    return theme && tag != 0 && has_gradient(theme);
}

uint32_t themes_on_screen(const char* token) {
    if (!g_ready) return 0;
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_token_idx.find(token);
    if (!g_screen || g_sure <= 0 || it == g_token_idx.end()) return 0;
    uint32_t now = 0;
    return peek(g_screen + it->second, &now) ? now : 0;
}

ThemesDrawWith::ThemesDrawWith(const char* token, uint32_t rgba) {
    if (!g_ready || !rgba) return;
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_token_idx.find(token);
    if (g_lent.table || !g_screen || g_sure <= 0 || it == g_token_idx.end()) return;
    uint32_t was = 0;
    if (!lend(g_screen + it->second, rgba, &was)) return;
    g_lent = {g_screen, (size_t)it->second, was, rgba};
    on_ = true;
}
ThemesDrawWith::~ThemesDrawWith() {
    if (!on_) return;
    std::lock_guard<std::mutex> lk(g_mu);
    lend(g_lent.table + g_lent.index, g_lent.was, nullptr);
    g_lent = {};
}

void themes_look(void* app) {
    if (!g_look.load(std::memory_order_relaxed) || !g_ready || !app) return;
    static std::vector<uint32_t> now;   // UI thread only
    {
        std::lock_guard<std::mutex> lk(g_mu);   // nobody writes to the table meanwhile
        g_look--;
        uint64_t tag = 0;
        uint8_t* p = nullptr;
        if (!tables_sure() || !current_handle(app, tag, p)) return;
        const uint32_t* t = table_of(tag, p);
        now.resize(g_tokens.size());
        if (!t || !read_table(now.data(), t, now.size())) return;
        g_look = 0;
    }
    {
        std::lock_guard<std::mutex> lk(g_seen_mu);
        if (now == g_seen) return;
        g_seen = now;
    }
    for (auto& f : g_listeners) if (void (*fn)() = f.load()) fn();
}

bool themes_colour(const std::string& name, uint32_t* rgba) {
    if (!g_ready) return false;
    const int i = plugin_token(name);
    std::lock_guard<std::mutex> lk(g_seen_mu);
    if (i < 0 || (size_t)i >= g_seen.size()) return false;
    *rgba = g_seen[(size_t)i];
    return true;
}

void themes_on_colours(void (*fn)()) {
    for (auto& f : g_listeners) {
        void (*none)() = nullptr;
        if (f.load() == fn || f.compare_exchange_strong(none, fn)) return;
    }
}

void themes_reload() {
    if (!g_ready) return;
    plat::start_thread(1 << 20, [] {
        load_all();
        if (!modal_run_ui([](const void*, void* app, void*) { themes_apply(app); })) {   // (as in themes_set_plugin_colors)
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_builtins_done) patch_builtins();
            for (auto& [t, p] : g_tables) patch_table(t, p.base);
            g_look = kLooks;
        }
        native_page_request_redraw();
    });
}

void themes_first_frame(void* app) {
    // After the rest, which can write to the table. Linux looks before every frame too (ui/modal.cpp).
    struct After { void* app; ~After() { themes_look(app); } } after{app};
    if (g_start.load(std::memory_order_relaxed) == S_DONE || !g_ready || !app) return;
    static ULONGLONG next = 0;   // UI thread only, as all of this
    if (g_start == S_LOOK) {
        next = 0;
        std::lock_guard<std::mutex> lk(g_mu);
        uint64_t tag = 0;
        uint8_t* p = nullptr;
        uint8_t* theme = current_handle(app, tag, p);
        uint32_t* t = theme ? table_of(tag, p) : nullptr;
        if (!t) {
            g_start = S_DONE;
            vp_log("themes: start: the current theme can't be read");
            return;
        }
        if (!tables_sure()) return;
        int base = base_of_theme(theme);
        if (g_tables.count(t)) {
            g_start = S_DONE;
            vp_log("themes: start: hooked before Discord made its theme (%zu overrides)", g_over[base].size());
            return;
        }
        // Now, so that what is drawn from here on has the colours already. What was drawn before, and the colours Discord
        // keeps outside the table, need the repaint; that can't run inside a frame.
        g_builtins_done = true;
        patch_builtins();
        g_last_base = base;
        g_screen = live_table(tag, p);
        bool written = patch_table(g_screen, base);
        tell_colors(g_screen ? g_screen : tag ? t : nullptr);
        g_start = written && !g_over[base].empty() ? S_REPAINT : S_DONE;
        g_look = kLooks;
        if (!written) {
            vp_log("themes: start: Discord made its theme before the hook, and its colours can't be written");
            return;
        }
        vp_log("themes: start: Discord made its theme before the hook, %zu overrides written now", g_over[base].size());
        if (g_start == S_DONE) return;
    }
    ULONGLONG now = GetTickCount64();
    if (now < next) return;
    // A request is dropped when no window can take it within 2 s: then the next frame after that asks again.
    bool asked = modal_run_ui([](const void*, void* ui, void*) {
        if (g_start.exchange(S_DONE) != S_REPAINT) return;
        bool ok = repaint(ui);
        native_page_request_redraw();
        vp_log("themes: start: %s", ok ? "repainted" : "repaint faulted");
    });
    if (asked) next = now + 2500;
}

void themes_apply(void* app) {
    if (!g_ready || !app) return;
    g_start = S_DONE;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!tables_sure()) return;
        g_builtins_done = true;
        patch_builtins();
        for (auto& [t, p] : g_tables) patch_table(t, p.base);
        uint64_t tag = 0;
        uint8_t* p = nullptr;
        uint8_t* theme = current_handle(app, tag, p);
        if (theme) {
            g_screen = live_table(tag, p);
            patch_table(g_screen, base_of_theme(theme));
            tell_colors(g_screen ? g_screen : tag ? table_of(tag, p) : nullptr);
        } else {
            vp_log("themes: reading the current theme faulted");
        }
        g_look = kLooks;
    }
    if (!repaint(app)) vp_log("themes: repaint faulted");
    themes_look(app);
    native_page_request_redraw();
    size_t n = 0;
    for (int b = 0; b < kBases; b++) n += g_over[b].size();
    vp_log("themes: applied (%zu overrides, %zu tables)", n, g_tables.size());
}

std::vector<ThemeInfo> themes_list() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_themes;
}

static void set_in_list(const char* key, const std::string& file, bool in) {
    std::vector<std::string> list = enabled_list(key);
    bool ours = false;
    for (const ThemeInfo& t : themes_list()) ours |= t.ours && t.file == file;
    std::erase_if(list, [&](const std::string& name) { return name == file || name == ours_name(file); });
    if (in) list.push_back(ours ? ours_name(file) : file);
    nlohmann::json arr = nlohmann::json::array();
    for (auto& f : list) arr.push_back(f);
    cinder_setting_set("Cinder", key, arr);
    choose();
}
void themes_set_enabled(const std::string& file, bool on) { set_in_list("enabledThemes", file, on); }
void themes_set_sounds(const std::string& file, bool on) { set_in_list(kSoundsOff, file, !on); }

// ------------------------------------------------------------------ plugin colours (ClientTheme)

// Token names and the dark theme's default colours (0xRRGGBBAA), as JSON {names, dark}; "" before
// themes are ready.
// Fault-guarded helpers for builtin_defaults (MSVC: no __try in a function with C++ objects).
uint8_t* builtin_def_guarded(uint32_t id) {
    uint8_t* def = nullptr;
    SEH_TRY { def = ((Builtin)g_fn[T_BUILTIN])(id); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { def = nullptr; }
    return def;
}
bool copy_guarded(void* dst, const void* src, size_t n) {
    SEH_TRY { memcpy(dst, src, n); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// A built-in theme's default colours (light, darker): Phoenix's table, with what Cinder wrote into it
// put back (its saved originals, newest first). Only once Phoenix has made its themes (the first
// resolve); empty until then or on a fault (g_mu held).
const std::vector<uint32_t>& builtin_defaults(int base) {
    std::vector<uint32_t>& out = g_defaults[base];
    if (!out.empty() || !g_builtins_done) return out;
    size_t n = g_tokens.size();
    uint8_t* def = builtin_def_guarded((uint32_t)base);
    if (!def) return out;
    uint32_t* t = (uint32_t*)(def + kTableOff);
    MEMORY_BASIC_INFORMATION mi;
    if (!VirtualQuery(t, &mi, sizeof mi) || mi.State != MEM_COMMIT || (uint8_t*)(t + n) > (uint8_t*)mi.BaseAddress + mi.RegionSize) return out;
    std::vector<uint32_t> v(n);
    if (!copy_guarded(v.data(), t, n * 4)) return out;
    auto it = g_tables.find(t);
    if (it != g_tables.end())
        for (auto r = it->second.old.rbegin(); r != it->second.old.rend(); ++r) v[r->first] = r->second;
    out = std::move(v);
    vp_log("themes: %s theme defaults read (%zu colours)", kBaseNames[base], n);
    return out;
}

std::string themes_defaults_json() {
    if (!g_ready) return std::string();
    std::lock_guard<std::mutex> lk(g_mu);
    nlohmann::json j;
    j["names"] = g_tokens;
    j["dark"] = g_dark;
    for (int b : {1, 3})
        if (const auto& own = builtin_defaults(b); !own.empty()) j[kBaseNames[b]] = own;
    if (g_last_base >= 0) j["current"] = kBaseNames[g_last_base];
    return j.dump();
}

// A plugin's colours ({token: 0xRRGGBBAA}; all empty to clear) for the dark-family themes, for light, and
// for darker if it isn't to have the dark ones. They go into
// every colour table Cinder knows right away (tables are plain u32s Phoenix reads while drawing) and
// into each one Phoenix resolves later; the full repaint runs on the UI thread when Cinder can get
// there, else views pick the colours up as they are drawn again. Unknown tokens are skipped.
int themes_set_plugin_colors(const std::string& plugin, const std::vector<std::pair<std::string, uint32_t>>& dark,
                             const std::vector<std::pair<std::string, uint32_t>>& light,
                             const std::vector<std::pair<std::string, uint32_t>>& darker) {
    if (!g_ready) return -1;
    int n = 0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        std::vector<std::pair<int, uint32_t>> over[3];
        const std::vector<std::pair<std::string, uint32_t>>* in[3] = {&dark, &light, &darker};
        for (int k = 0; k < 3; k++)
            for (auto& [name, rgba] : *in[k]) {
                auto it = g_token_idx.find(name);
                if (it == g_token_idx.end()) continue;
                over[k].emplace_back(it->second, rgba);
                n++;
            }
        if (over[0].empty() && over[1].empty() && over[2].empty()) g_plugin_over.erase(plugin);
        else for (int k = 0; k < 3; k++) g_plugin_over[plugin][k] = std::move(over[k]);
        compose();
        if (g_builtins_done) patch_builtins();
        for (auto& [t, p] : g_tables) patch_table(t, p.base);
        tell_colors(g_screen);
        g_look = kLooks;
    }
    bool ui = modal_run_ui([](const void*, void* app, void*) { themes_apply(app); });
    native_page_request_redraw();
    vp_log("themes: %s set %d colour%s (%s)", plugin.c_str(), n, n == 1 ? "" : "s", ui ? "repainting" : "picked up as views redraw");
    return n;
}
