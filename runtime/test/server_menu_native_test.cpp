// Whether plugins can add to the menu of a server (ui/nav_menus.cpp nav_menus_guild_on, behind
// __native.serverMenus) and, with the same records, to the emoji picker's: only when everything it needs was found and hooked. Without Phoenix: symbols,
// MinHook and the parts around it are stubbed below.
//   sh test/server_menu_native_test.sh   (from runtime/; Linux x86-64)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>
#include "core/context_menu.h"
#include "core/menu_items.h"
#include "core/symbols.h"
#include "test/hook_at_once.h"

bool nav_menus_install();
bool nav_menus_guild_on();
bool nav_menus_emoji_on();

static std::string g_missing;   // the symbol this build lacks
static uint8_t g_code[16], g_build[16];
// RawVec::grow_one of the server menu's items, as on 2.0.101989: 0x4b0 bytes each.
static uint8_t g_grow[0x100] = {0x50, 0x48, 0x8b, 0x37, 0xba, 1, 0, 0, 0, 0xb9, 8, 0, 0, 0, 0x41, 0xb8, 0xb0, 0x04, 0, 0};
static bool g_hook_fails = false;

uint8_t* cinder_exe_base() { return g_code; }
bool cinder_is_baseline() { return false; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    if (n == g_missing || (n.rfind("menu_guild_", 0) != 0 && n.rfind("menu_emoji_records_", 0) != 0) || n == "menu_guild_items_push") return nullptr;   // (never on Linux)
    return n == "menu_guild_items_grow" ? g_grow : n == "menu_guild_build" ? g_build : g_code;
}
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID, LPVOID*) { return g_hook_fails && target == g_build ? MH_ERROR_UNSUPPORTED_FUNCTION : MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "stub"; }

void vp_log(const char*, ...) {}
void* modal_key_new() { return nullptr; }
void tooltip_note_menu() {}
void cinder_tooltip_region(const float*, const std::string&, const void*, void*) {}
bool cinder_plugin_enabled(const char*, bool) { return false; }
std::string cinder_js_nav_menu(const char*, uint64_t, uint64_t, bool*) { return {}; }
bool context_menu_click_args(void**) { return false; }
bool context_menu_adopt_layout(size_t, size_t, const uint8_t*, size_t) { return false; }
void context_menu_convert_item(uint8_t*, const MenuItem&) {}
bool context_menu_layout_known() { return false; }
void context_menu_note_item_size(size_t) {}
std::vector<MenuItem> context_menu_message_items(uint64_t) { return {}; }
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { return false; }
int phoenix_icon(const std::string&) { return -1; }
void cinder_js_menu_action(const std::string&, const std::string&) {}

int main(int argc, char** argv) {
    const std::string how = argc > 1 ? argv[1] : "";
    if (how == "hook") g_hook_fails = true;
    else if (how == "size") g_grow[16] = 0xb8;   // an item size Cinder doesn't know
    else if (how != "all") g_missing = how;
    bool before = nav_menus_guild_on();
    nav_menus_install();
    const bool emoji = how.rfind("menu_emoji_", 0) == 0;   // the server menu needs none of these
    const bool server = how == "hook" || how == "menu_guild_build" || how == "menu_guild_finish" || how == "menu_guild_click";   // the emoji menu none of these
    bool ok = !before && nav_menus_guild_on() == (how == "all" || emoji) && nav_menus_emoji_on() == (how == "all" || server);
    printf("%s %s: server %s, emoji %s\n", ok ? "PASS" : "FAIL", how.c_str(), nav_menus_guild_on() ? "on" : "off", nav_menus_emoji_on() ? "on" : "off");
    return ok ? 0 : 1;
}
