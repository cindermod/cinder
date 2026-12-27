// Replies and edits a plugin's keybind starts, on Linux (ui/click_actions.cpp), without Phoenix: they
// run through Cinder's hand-off to the UI thread, in the pane of the channel the plugin named, once,
// after a jump's settle, and not after they were dropped or where they can't run. Phoenix's Reply and
// Edit, the hand-off and the symbols are stubbed below.
//   sh test/linux_key_commands_test.sh   (from runtime/; Linux)
#include "ui/click_actions.cpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)
#include <cstdarg>
#include <cstdio>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// ---- what click_actions.cpp uses and this test doesn't
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
int64_t cinder_field(const char*, int64_t v) { return v; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
bool cinder_plugin_enabled(const char*, bool d) { return d; }
short cinder_key_state(int) { return 0; }
std::string cinder_js_message_click(uint64_t, int, const std::string&) { return {}; }
bool native_page_ready() { return false; }
bool native_page_wrap(void*, void (*)(uint8_t*, void*), void*) { return false; }
bool native_page_wrap_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
bool native_div_overlay_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
void ui_inject_message(void*, uint64_t) {}
void native_page_request_redraw() {}
bool native_div_background(uint8_t*, uint32_t) { return false; }
bool grey_images_install() { return false; }
bool grey_images_ready() { return false; }
bool grey_images_wrap(void*, uint64_t, GreyImages, std::vector<GreyAttachment>) { return false; }
bool grey_images_mouse(uint64_t, float, float, bool) { return false; }
static std::mutex g_log_mu;
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char b[400];
    va_list a;
    va_start(a, fmt);
    vsnprintf(b, sizeof b, fmt, a);
    va_end(a);
    std::lock_guard<std::mutex> lk(g_log_mu);
    g_log.push_back(b);
}
static bool logged(const char* what) {
    std::lock_guard<std::mutex> lk(g_log_mu);
    for (const auto& l : g_log) if (l.find(what) != std::string::npos) return true;
    return false;
}

// ---- the hand-off: kept until the test's "frame"
static std::mutex g_ui_mu;
static std::vector<std::function<void(const void*, void*, void*)>> g_ui;
static bool g_handoff = true, g_keys = true;
bool modal_can_run_ui() { return g_handoff; }
bool linux_keybinds_on() { return g_keys; }
static int g_ends = 0;   // ends of an update (platform/linux/ui_task.cpp), without which a window at rest shows nothing
void ui_update_end(void*) { g_ends++; }
bool modal_run_ui(std::function<void(const void*, void*, void*)> fn) {
    if (!g_handoff) return false;
    std::lock_guard<std::mutex> lk(g_ui_mu);
    g_ui.push_back(std::move(fn));
    return true;
}
static uint8_t t_app[16], t_window[64];
static int frame() {
    std::vector<std::function<void(const void*, void*, void*)>> now;
    {
        std::lock_guard<std::mutex> lk(g_ui_mu);
        now.swap(g_ui);
    }
    for (auto& f : now) f(nullptr, t_app, t_window);
    return (int)now.size();
}

// ---- Phoenix's Reply and Edit
static std::vector<std::string> g_did;
static uintptr_t did(const char* what, const uint8_t* pane, void** app, const uint64_t* id, void* window) {
    CHECK(*app == t_app && window == t_window);
    g_did.push_back(std::string(what) + " " + std::to_string(*id) + " in " + std::to_string(*(const uint32_t*)pane) + (t_window[34] ? " shift" : ""));
    return 0;
}
static uintptr_t reply(const uint8_t* pane, void** app, const uint64_t* id, void* window) { return did("reply", pane, app, id, window); }
static uintptr_t edit(const uint8_t* pane, void** app, const uint64_t* id, void* window) { return did("edit", pane, app, id, window); }
static std::string done() { std::string s; for (auto& d : g_did) s += (s.empty() ? "" : ", ") + d; g_did.clear(); return s; }

// A pane with this slot number, as its chat bar gives it: Context {&mut App, WeakEntity {id, weak, type}}.
static void chat_bar(uint32_t slot, uint64_t channel) {
    static uint64_t weak = 1;
    uint8_t cx[8 + 0x20] = {};
    memcpy(cx + 8, &slot, 4);
    const uint64_t w = (uint64_t)&weak;
    memcpy(cx + 16, &w, 8);
    memcpy(cx + 24, g_pane_type, 16);
    click_actions_note_chat_bar(cx, channel);
}

int main() {
    CHECK(!click_actions_on());
    memset(g_pane_type, 7, sizeof g_pane_type);
    g_have_type = true;
    g_fn[S_REPLY] = (uint8_t*)&reply;
    g_fn[S_EDIT] = (uint8_t*)&edit;
    g_shift_off = 34;
    g_on = true;
    CHECK(click_actions_on());
    // QuickReply takes its keys only where all of it works.
    g_keys = false; CHECK(!click_actions_on()); g_keys = true;
    g_handoff = false; CHECK(!click_actions_on()); g_handoff = true;

    chat_bar(1, 1000);
    chat_bar(2, 2000);   // a thread beside it, drawn last
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"55","mention":false}],"channel":"1000"})");
    CHECK(done() == "" && !g_ends);   // not on this thread, not now
    CHECK(frame() == 1 && done() == "reply 55 in 1 shift" && t_window[34] == 0 && g_ends == 1);
    CHECK(frame() == 0 && done() == "");
    click_actions_run_later(R"({"cmds":[{"cmd":"edit","id":"56"}],"channel":"2000"})");
    CHECK(frame() == 1 && done() == "edit 56 in 2");
    // No channel, or one no pane is known for: the pane seen last, as before.
    click_actions_run_later(R"({"cmds":[{"cmd":"edit","id":"57"}]})");
    CHECK(frame() == 1 && done() == "edit 57 in 2");

    // Two presses before the next frame: the last one's commands, once.
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"58","mention":true}],"channel":"1000"})");
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"59","mention":true}],"channel":"1000"})");
    CHECK(frame() == 2 && done() == "reply 59 in 1");
    // Dropped before it ran (another channel was opened, the plugin stopped).
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"60","mention":true}],"channel":"1000"})");
    CHECK(click_actions_drop_key_commands() && !click_actions_drop_key_commands());
    CHECK(frame() == 1 && done() == "");

    // A jump in the same press: the reply waits for it to settle, also when a frame comes before.
    const ULONGLONG at = GetTickCount64();
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"61","mention":true}],"channel":"1000","settle":150})");
    CHECK(frame() == 0 && done() == "");
    int ran = 0;
    while (!ran && GetTickCount64() - at < 5000) { Sleep(5); ran = frame(); }
    CHECK(ran == 1 && done() == "reply 61 in 1" && GetTickCount64() - at >= 150);

    // No way to the UI thread any more: said, and nothing is run.
    g_handoff = false;
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"62","mention":true}],"channel":"1000"})");
    CHECK(done() == "" && logged("keybind commands dropped: no way to Phoenix's UI thread"));
    g_handoff = true;
    g_failed = true;
    CHECK(!click_actions_on());
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"63","mention":true}],"channel":"1000"})");
    CHECK(frame() == 0 && done() == "" && logged("keybind commands dropped: message clicks hit a fault"));

    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
