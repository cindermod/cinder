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
std::string cinder_js_nav_menu(const char*, unsigned long, unsigned long) { return ""; }
void* modal_key_new() { return nullptr; }
uint8_t* cinder_exe_base() { return nullptr; }
bool cinder_is_baseline() { return false; }
void context_menu_convert_item(uint8_t*, const MenuItem&) {}
bool context_menu_adopt_layout(uint64_t, uint64_t, const uint8_t*, size_t) { return false; }
bool context_menu_layout_known() { return false; }
bool context_menu_click_args(void**) { return false; }
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { g_asked++; return true; }
bool modal_run_ui_or(std::function<void(const void*, void*, void*)>, std::function<void()>) { return false; }
bool modal_ready() { return true; }
void open_link_later(const std::string&) {}

int main(int argc, char** argv) {
    g_known = argc > 1 && !strcmp(argv[1], "with");
    g_ok_a = true;   // as after nav_menus_install: the user menu takes items
    const bool opens = nav_menu_open("made-up", 1, 1);
    const bool ok = opens == g_known && g_asked == (g_known ? 1 : 0);
    printf("%s\n", ok ? "all passed" : "FAIL openContextMenu's answer");
    return !ok;
}
