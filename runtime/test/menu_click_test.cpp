// A click on a menu item of Cinder's whose action ends with a panic of Phoenix's (core/context_menu.cpp's run_click,
// ui/nav_menus.cpp's run_item): it is logged, and Discord goes on. Rust ends the process when somebody else's catch frees
// one of its panics; the made-up one here does the same.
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
#endif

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
#else
    Click c;
    c.id = "greet";
    c.fn = std::make_shared<std::function<void(uint64_t)>>([](uint64_t) { panics(); });
    run_click(c);
#endif
    const bool ok = g_log.find("greet") != g_log.npos && g_log.find("threw") != g_log.npos && g_log.find("a panic of Discord's stopped") != g_log.npos;
    printf("%s\n", ok ? "all passed" : "FAIL the log doesn't say so");
    return !ok;
}
