// openContextMenu's answer (ui/nav_menus.cpp's nav_menu_open), without Phoenix: false where Discord's menu opener isn't
// known, so that a plugin can do something else, and nothing is left for the UI thread to do.
//   sh test/nav_menu_open_test.sh   (from runtime/; Linux)
#include "ui/nav_menus.cpp"
#include <cstdarg>
#include <cstdio>

static bool g_known = false;
static int g_asked = 0;
void vp_log(const char*, ...) {}
uint8_t* cinder_symbol_opt(const char* name) { return g_known && !strcmp(name, "context_menu_open") ? (uint8_t*)&g_asked : nullptr; }
// Never reached: the menu itself isn't built here.
bool cinder_plugin_enabled(const char*, bool) { return false; }
void cinder_js_menu_action(const std::string&, const std::string&) {}
static bool current_action = false;
static int checked_clicks = 0;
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
bool context_menu_click_args(void**) { ++checked_clicks; return false; }
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { g_asked++; return true; }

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

int main() {
    if (!batch_actions()) { puts("FAIL menu action batches"); return 1; }
    // A row that outlived its login or plugin must stop before asking for the click.
    const auto pick = [] { run_phoenix_action("Cinder", "cinder-open:0|nav-1", R"({"type":"openUserProfile"})"); };
    pick();
    if (checked_clicks) { puts("FAIL expired profile action"); return 1; }
    current_action = true;
    pick();
    if (checked_clicks != 1) { puts("FAIL current profile action"); return 1; }
    g_ok_a = true;   // as after nav_menus_install: the user menu takes items
    const bool without = nav_menu_open("made-up", 1, 1);
    const bool quiet = g_asked == 0;
    g_known = true;
    const bool with = nav_menu_open("made-up", 1, 1);
    const bool ok = !without && quiet && with && g_asked == 1;
    printf("%s\n", ok ? "all passed" : "FAIL openContextMenu's answer");
    return !ok;
}
