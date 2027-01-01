// A panic of Phoenix's in the action of a menu item of Cinder's (core/context_menu.cpp's run_click, ui/nav_menus.cpp's
// run_item) or in what a plugin adds to a menu (menu_for, items_for): the catch there may end it. Rust ends the process when
// somebody else's catch frees one of its panics; the made-up one here does the same. (Phoenix's own panic hook, which ends
// Discord on the main thread before any catch, isn't part of this.)
//   sh test/menu_click_test.sh   (from runtime/; Linux)
#include <unistd.h>
#include <unwind.h>
#include <cstdarg>
#include <cstdio>
#ifdef NAV
#include "ui/nav_menus.cpp"
#else
#include "core/context_menu.cpp"
#endif

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char line[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    (g_log += line) += '\n';
}
#ifdef NAV
void cinder_js_menu_action(const std::string&, const std::string&) {}
bool cinder_js_menu_action_current(const std::string&, const std::string&) { return false; }
std::string cinder_js_nav_menu(const char*, uint64_t, uint64_t) { return "[]"; }
bool modal_ready() { return true; }
#endif
bool cinder_plugin_enabled(const char*, bool) { return true; }

static bool logged(const char* part) { return g_log.find(part) != g_log.npos; }

static void ends_the_process(_Unwind_Reason_Code, _Unwind_Exception*) {
    printf("FAIL Rust panics must be rethrown, aborting\n");
    fflush(stdout);
    _exit(3);
}
static void panics() {
    static _Unwind_Exception e;
    memcpy(&e.exception_class, "MOZ\0RUST", 8);
    e.exception_cleanup = &ends_the_process;
    _Unwind_RaiseException(&e);
    printf("FAIL nobody stops the panic\n");
    _exit(4);
}

int main() {
#ifdef NAV
    run_item("user-context", "Alice", "greet", panics);
    g_native.push_back({"Alice", [](const std::string&, u64, u64, std::vector<MenuItem>&) { panics(); }});
    g_native.push_back({"Bob", [](const std::string&, u64, u64, std::vector<MenuItem>& add) { add.push_back({"wave", "Wave"}); }});
    Ctx menu;
    menu.nav = "user-context";
    const auto& items = items_for(menu);
    const bool others = items.size() == 1 && items[0].id == "wave" && logged("patch of Alice threw");
#else
    Click c;
    c.id = "greet";
    c.fn = std::make_shared<std::function<void(uint64_t)>>([](uint64_t) { panics(); });
    run_click(c);
    g_patches.push_back({"Alice", "", [](MessageMenu&) { panics(); }});
    g_patches.push_back({"Bob", "", [](MessageMenu& m) { m.hide.push_back("reply"); }});
    const bool others = menu_for(5).hide.count("reply") == 1 && logged("patch of Alice threw");
#endif
    const bool ok = others && logged("greet") && logged("a panic of Discord's stopped");
    printf("%s\n", ok ? "all passed" : "FAIL the log or the menu isn't as it should be");
    return !ok;
}
