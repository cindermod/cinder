// What ui/modal.cpp keeps on a build where one of its functions is missing: redraws don't stop with modals, and nothing says
// yes to a modal that can't open. Symbols, hooks and the native pages are stubbed below.
//   sh test/modal_parts_test.sh   (from runtime/; Linux)
#include "ui/modal.cpp"
#include <cstdarg>
#include <cstdio>
#include <set>

static int g_fail = 0;
#define CHECK(c) do { if (!(c)) { g_fail++; printf("FAIL %s (%s): %s\n", g_case.c_str(), __func__, #c); } } while (0)
static std::string g_case;

static uint8_t g_code[0x100];   // workspace_lookup: a TypeId compare, as Phoenix's
static std::set<std::string> g_missing, g_hooked;
static int g_tasks = 0, g_ran = 0;

uint8_t* cinder_exe_base() { return g_code; }
uint8_t* cinder_exe_end() { return g_code + sizeof g_code; }
uint8_t* cinder_symbol_opt(const char* name) { return g_missing.count(name) ? nullptr : g_code; }
uint8_t* cinder_symbol(const char* name) { return cinder_symbol_opt(name); }
int64_t cinder_field(const char*, int64_t) { return 0x11; }
int64_t cinder_field_opt(const char*, int64_t) { return 0x11; }
void vp_log(const char*, ...) {}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID* orig) { *orig = g_code; return MH_OK; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
bool cinder_hook(const char* name, void*, void** orig) {
    if (g_missing.count(name)) return false;
    g_hooked.insert(name);
    *orig = g_code;
    return true;
}
bool ui_task_install(void (*)()) { g_tasks++; return true; }
bool ui_task_post() { return true; }
void ui_update_end(void*) {}
void themes_look(void*) {}
void themes_first_frame(void*) {}
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string&) { return nullptr; }
void ui_inject_add_press(uint8_t*, uint64_t) {}
bool native_page_new_entity(void*, void*, void*) { return false; }
void native_page_read_entity(const void*, void*) {}
bool native_page_build_modal(const std::string&, void*, void*, void*) { return false; }
void native_page_modal_closed(const std::string&) {}
bool native_page_modal_scroll_stale() { return false; }
bool native_page_ready() { return true; }
void native_page_request_page_redraw() {}
bool native_tree_build(const nlohmann::json&, void*, void (*)(uint8_t*, uint64_t)) { return false; }
bool native_empty_element(void*) { return true; }
void native_tree_set_context(void*, void*) {}
void native_tree_set_window(const std::string*) {}

// modal_install on a build without this one (nullptr: a complete build), then the first render.
static bool install(const char* missing) {
    g_case = missing ? missing : "complete";
    g_missing.clear(); g_hooked.clear();
    if (missing) g_missing.insert(missing);
    g_open = nullptr; g_close = nullptr; g_key_new = nullptr; g_ws_type_ok = g_ws_hooked = false; g_frame_hooked = false; g_tasks = 0;
    g_requests.clear();
    memcpy(g_code + 0x20, "\x66\x0f\x74\x05\0\0\0\0", 8);
    bool ok = modal_install();
    if (g_frame_hooked && !g_missing.count("modal_open")) g_open = (OpenFn)(void*)g_code;   // modal_capture, at the first render
    return ok;
}
static bool run_ui() { return modal_run_ui([](const void*, void*, void*) { g_ran++; }); }
static bool redraws() { return g_hooked.count("window_request_frame") && g_hooked.count("ui_app_notify") && g_tasks == 1; }

int main() {
    CHECK(install(nullptr) && modal_ready() && run_ui() && redraws());

    // no way to make a key: no modals, everything else as before
    CHECK(!install("smol_str_new"));
    CHECK(!modal_ready() && !modal_request_open("a") && run_ui() && redraws());

    // no way to a Workspace: nothing that needs one says yes, and redraws go on
    CHECK(!install("workspace_lookup"));
    CHECK(!modal_ready() && !modal_request_open("a") && !run_ui() && redraws());
    CHECK(g_requests.empty());

    // no frames of Phoenix's: nothing can be asked for at all
    CHECK(!install("window_request_frame"));
    CHECK(!modal_ready() && !run_ui() && g_tasks == 0);

    CHECK(install("modal_open") && !modal_ready() && run_ui() && redraws());
    if (!g_fail) printf("ok\n");
    return g_fail ? 1 : 0;
}
