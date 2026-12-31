// openContextMenu's answer (ui/nav_menus.cpp's nav_menu_open), without Phoenix: false where Discord's menu opener isn't
// known, so that a plugin can do something else, and nothing is left for the UI thread to do.
//   sh test/nav_menu_open_test.sh   (from runtime/; Linux)
#include "ui/nav_menus.cpp"
#include <cstdarg>
#include <cstdio>

static bool g_known = false;
static int g_asked = 0;
alignas(16) static const uint8_t g_opener[0x40] = {0x48, 0x83, 0xec, 0x48, 0x4c, 0x8d, 0x44, 0x24, 0x08, 0xf3, 0x41, 0x0f, 0x11, 0x00,   // as Phoenix's
                                                   0xf3, 0x41, 0x0f, 0x11, 0x48, 0x04, 0x4c, 0x8b, 0x4e, 0x10};
void vp_log(const char*, ...) {}
uint8_t* cinder_symbol_opt(const char* name) { return g_known && !strcmp(name, "context_menu_open") ? (uint8_t*)g_opener : nullptr; }
// Never reached: the menu itself isn't built here.
bool cinder_plugin_enabled(const char*, bool) { return false; }
void cinder_js_menu_action(const std::string&, const std::string&) {}
static bool current_action = false;
static int opened_profiles = 0;
bool cinder_js_menu_action_current(const std::string& plugin, const std::string& key) {
    return current_action && plugin == "Cinder" && key == "cinder-open:0|nav-1";
}
std::string cinder_js_nav_menu(const char*, unsigned long, unsigned long) { return ""; }
void* modal_key_new() { return nullptr; }
uint8_t* cinder_exe_base() { return nullptr; }
bool cinder_is_baseline() { return false; }
void context_menu_convert_item(uint8_t*, const MenuItem&) {}
bool context_menu_adopt_layout(uint64_t, uint64_t, const uint8_t*, size_t) { return false; }
bool context_menu_layout_known() { return false; }
bool context_menu_click_args(void**) { return false; }
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { g_asked++; return true; }
bool modal_run_ui_or(std::function<void(const void*, void*, void*)>, std::function<void()>) { ++opened_profiles; return true; }
bool modal_ready() { return true; }
void open_link_later(const std::string&) {}

// Work only with the action table. No menu, click dispatch or UI is involved.
static bool batch_actions() {
    GuildRows history;
    for (size_t i = 0; i < kGuildActionLimit - 2; ++i)
        history.emplace_back(std::to_string(i), GuildAction{"guild-context", "Test", "old", {}});
    publish_guild_actions(history);
    GuildRows exact = {{"a", {"guild-context", "Test", "a", {}}}, {"b", {"guild-context", "Test", "b", {}}}};
    publish_guild_actions(exact);
    if (g_guild_actions.size() != kGuildActionLimit || !g_guild_actions.count("0")) return false;
    GuildRows next = {{"c", {"expression-picker", "Test", "first", {}}}, {"d", {"expression-picker", "Test", "last", {}}}};
    publish_guild_actions(next);
    if (g_guild_actions.size() != 2 || g_guild_actions.at("c").id != "first" || g_guild_actions.at("d").id != "last") return false;
    GuildRows disabled = {{"c", {}}};
    publish_guild_actions(disabled);
    return g_guild_actions.size() == 1 && g_guild_actions.count("d");
}

int main(int argc, char** argv) {
    g_known = argc > 1 && !strcmp(argv[1], "with");
    if (!batch_actions()) { puts("FAIL menu action batches"); return 1; }
    // A row that outlived its login or plugin must stop before a profile is asked for.
    static const uint8_t opener[0x80] = {0xb9, 0x0d, 0, 0, 0, 0xf3, 0x48, 0xa5};   // copies 0xd words, as Phoenix's
    g_fn[PROFILE_OPEN] = (uint8_t*)opener;
    const auto pick = [] { run_phoenix_action("Cinder", "cinder-open:0|nav-1", R"({"type":"openUserProfile","userId":"100000000000000001"})"); };
    pick();
    if (opened_profiles) { puts("FAIL expired profile action"); return 1; }
    current_action = true;
    pick();
    if (opened_profiles != 1) { puts("FAIL current profile action"); return 1; }
    g_ok_a = true;   // as after nav_menus_install: the user menu takes items
    const bool opens = nav_menu_open("made-up", 1, 1);
    const bool ok = opens == g_known && g_asked == (g_known ? 1 : 0);
    printf("%s\n", ok ? "all passed" : "FAIL openContextMenu's answer");
    return !ok;
}
