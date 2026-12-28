// ui/modal.cpp on Linux while there is no window to work with (before the first is drawn, after it was closed): a
// request that waited too long says so instead of being lost.
// Run from runtime/: sh test/modal_early_test.sh
#include "ui/modal.cpp"

#include <cstdarg>
#include <cstdio>
#include <functional>

static int g_checks = 0, g_bad = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_bad++; printf("FAIL %s\n", what); }
}

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char line[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    g_log += std::string(line) + "\n";
}

// ---- the rest of Cinder
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
int64_t cinder_field(const char*, int64_t baseline) { return baseline; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
bool cinder_hook(const char*, void*, void**, const char*) { return false; }
extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string&) { return nullptr; }
void ui_inject_add_press(uint8_t*, uint64_t) {}
bool native_page_new_entity(void*, void*, void*) { return false; }
void native_page_read_entity(const void*, void*) {}
bool native_page_build_modal(const std::string&, void*, void*, void*) { return false; }
void native_page_modal_closed(const std::string&) {}
bool native_page_modal_scroll_stale() { return false; }
void native_page_request_page_redraw() {}
bool native_page_ready() { return false; }
void native_tree_set_context(void*, void*) {}
bool native_empty_element(void*) { return false; }
bool native_tree_build(const nlohmann::json&, void*, void (*)(uint8_t*, uint64_t)) { return false; }
void tooltip_tick() {}
bool tooltip_waits() { return false; }
static int g_first_frames = 0;
void themes_first_frame(void*) { g_first_frames++; }
void themes_look(void*) {}
void native_tree_set_window(const std::string*) {}
static std::atomic<int> g_posted{0};
bool ui_task_post() { g_posted++; return true; }
bool ui_task_install(void (*)()) { return true; }
void ui_update_end(void*) {}

// An idle Phoenix: no frame, only the wakes that Cinder asks for.
static void idle(int ms) {
    for (int i = 0; i <= ms; i += 5) { if (g_posted.exchange(0)) on_wake(); Sleep(5); }
}

int main() {
    cinder_fault_handler_install();
    char window;
    void* app[4] = {};                                  // Phoenix's App
    g_frame_orig = [](auto...) {};
    g_notify = [](void*, uint32_t, uint32_t) {};
    int ran = 0, late = 0;
    auto fn = [&](const void* ws, void* a, void* w) { ran += ws && a == app && w == &window; };

    check(!modal_window_closed(), "before the first window none was closed");
    check(!modal_run_ui_or(fn, [&] { late++; }), "without the frame hook nothing is taken");
    g_frame_hooked = true;
    check(modal_run_ui_or(fn, [&] { late++; }) && modal_run_ui(fn), "a request before the first window waits");
    idle(300);
    check(!ran && !late, "while the window isn't known");
    idle(2300);
    check(!ran && late == 1, "and is told once that it waited in vain");

    modal_capture(&window, app);                        // the server list's first render (platform/linux/rail_heights.cpp)
    struct { uint64_t count; uint32_t gen, pad; } slot = {1, 5, 0};
    struct { uint8_t pad[0x20]; const void* slots; uint64_t len; } map = {{}, &slot, 1};
    const struct { uint32_t gen, index; const void* map; uint64_t type[2]; } handle = {5, 0, &map, {}};
    memcpy(g_ws, &handle, sizeof g_ws);                 // the Workspace, as the lookup gives it
    g_ws_ok = true;
    check(modal_run_ui_or(fn, [&] { late++; }), "a request with a window");
    idle(60);
    check(ran == 1 && late == 1, "runs soon, though Phoenix draws nothing");
    check(!modal_window_closed(), "and its window is open");

    slot.count = 0;                                     // the window was closed, Discord lives on in the tray
    check(modal_window_closed() && modal_window_closed(), "a closed window is noticed, and stays closed");
    check(modal_run_ui_or(fn, [&] { late++; }), "a request without a window");
    idle(2400);
    check(ran == 1 && late == 2, "doesn't run with the closed one, and is told");
    printf("modal early: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad != 0;
}
