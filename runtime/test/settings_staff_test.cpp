// core/settings_entry.cpp against a pretend Discord: the setting about Discord's staff pages follows what the account that
// is signed in sees, and Cinder's pages stay. Linux only. Run: runtime/test/settings_staff_test.sh
#include <windows.h>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "MinHook.h"
#include "test/hook_at_once.h"
#include "core/settings_entry.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/theme_pages.h"

static int g_bad = 0;
static void check(const char* what, bool ok) { printf("%s %s\n", ok ? "ok  " : "FAIL", what); g_bad += !ok; }

// ---- Discord: the borrowed category with its three pages, and a jump table in which each has a case of its own
constexpr uint8_t kPages[] = {22, 23, 24};   // Experiments first
alignas(16) static uint8_t g_exe[0x1000];
constexpr size_t kTable = 0x100, kJump = 0x400, kIcons = 0x800;
static bool g_staff = false;   // what the account that is signed in sees
static bool visible(uint8_t page, uint64_t) { return page < 22 || (g_staff && page <= 24); }
static void other() {}
static bool (*g_visible_hook)(uint8_t, uint64_t) = nullptr;

static void discord() {
    const uint8_t* pages = kPages;
    const size_t n = 3;
    memcpy(g_exe + kTable + 0x30, &pages, 8);
    memcpy(g_exe + kTable + 0x38, &n, 8);
    int32_t* jump = (int32_t*)(g_exe + kJump);
    for (int i = 0; i < 31; i++) jump[i] = i;
}

static bool g_setting = false, g_keep = false;   // the setting is on the page; it is on
void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
uint8_t* cinder_symbol(const char* name) {
    return !strcmp(name, "settings_page_icons") ? g_exe + kIcons : !strcmp(name, "settings_page_dispatch") ? g_exe + kJump : (uint8_t*)&other;
}
int64_t cinder_field(const char* name, int64_t) {
    static const std::map<std::string, int64_t> f = {{"settings_page_off", 0x10}, {"settings_prev_off", 0x18},
        {"settings_category_table", kTable}, {"settings_jump_table", kJump}, {"settings_keep_page", 22}};
    return f.at(name);
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
bool cinder_hook(const char* name, void* detour, void** orig) {
    const bool it = !strcmp(name, "settings_page_visible");
    if (it) g_visible_hook = (decltype(g_visible_hook))detour;
    *orig = it ? (void*)&visible : (void*)&other;
    return true;
}
bool cinder_setting_bool(const char*, const char*, bool) { return g_keep; }
int phoenix_icon(const std::string&) { return -1; }
std::wstring native_page_cinder_dir() { return {}; }
bool native_page_init(uint8_t*) { return true; }
bool native_page_widgets() { return true; }
bool native_page_build(int, void*, void*, void*) { return true; }
void native_page_set_staff_visible(bool on) { g_setting = on; }
void native_page_set_themes_inline(bool) {}
void settings_panel_show(int) {}
namespace theme_pages {
SettingsColour::SettingsColour(int) {}
SettingsColour::~SettingsColour() {}
}

// The sidebar of Settings is drawn: it asks for every page. How many of the category's three it lists.
static int sidebar() {
    int n = 0;
    for (uint8_t p = 0; p < 31; p++) n += g_visible_hook(p, 0) && p >= 22;
    return n;
}

int main(int argc, char** argv) {
    g_keep = argc > 1;   // with the setting on, and a first account that sees the pages: Experiments stays Discord's
    g_staff = g_keep;
    discord();
    settings_entry_install();
    check("Cinder's three rows", sidebar() == 3);
    check(g_keep ? "the first account sees the staff pages: the setting is there" : "the first account doesn't see the staff pages: no setting", g_setting == g_staff);
    for (int i = 0; i < 2; i++) {
        g_staff = !g_staff;
        const int rows = sidebar();
        check(g_staff ? "another account that sees them: the setting is there" : "another account that doesn't: it is gone", g_setting == g_staff);
        check("... and the rows are still there", rows == (g_keep && !g_staff ? 2 : 3));
    }
    return g_bad != 0;
}
