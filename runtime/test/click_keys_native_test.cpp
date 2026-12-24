// The Reply and Edit a plugin's keybind starts on Linux (ui/click_actions.cpp click_actions_run_later),
// without Phoenix: they run between frames through modal_run_ui, in the pane of the selected channel,
// after a jump has settled, and not once they were dropped or message clicks are off. Symbols, MinHook, the
// modal queue and Cinder's own elements are stubbed below.
//   sh test/click_keys_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <vector>
#include "core/symbols.h"
#include "ui/grey_images.h"
#include "ui/native_page.h"
#include "ui/ui_inject.h"

bool click_actions_install();
bool click_actions_on();
void click_actions_run_later(const std::string& res);
bool click_actions_drop_key_commands();
void click_actions_note_chat_bar(const uint8_t* cx, uint64_t channel);

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char b[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    g_log += std::string(b) + "\n";
}
std::string cinder_error_kind(const std::exception&) { return "error"; }
bool cinder_plugin_enabled(const char*, bool) { return true; }
std::string cinder_js_message_click(uint64_t, int, const std::string&) { return {}; }
bool native_page_ready() { return true; }
bool native_page_wrap(void*, void (*)(uint8_t*, void*), void*) { return false; }
bool native_page_wrap_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
bool native_div_overlay_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
bool native_div_background(uint8_t*, uint32_t) { return false; }
void native_page_request_redraw() {}
bool grey_images_install() { return false; }   // no picture is drawn here
bool grey_images_ready() { return false; }
bool grey_images_wrap(void*, uint64_t, GreyImages, std::vector<GreyAttachment>) { return false; }
bool grey_images_mouse(uint64_t, float, float, bool) { return false; }
void ui_inject_message(void*, uint64_t) {}
short cinder_key_state(int) { return 0; }

MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

// Phoenix's Reply and Edit: what each got.
struct Ran { char cmd; uint32_t pane; uint64_t id; int shift; bool operator==(const Ran&) const = default; };
static std::vector<Ran> g_ran;
static uint8_t g_window[0x100], g_app[0x100];
static bool g_faults = false;
static uintptr_t note(char cmd, const uint8_t* pane, void** app, const uint64_t* id, void* window) {
    CHECK(*app == g_app && window == g_window);
    if (g_faults) return *(volatile uintptr_t*)8;
    g_ran.push_back({cmd, *(const uint32_t*)pane, *id, g_window[0x42]});
    return 0;
}
static uintptr_t reply(const uint8_t* p, void** a, const uint64_t* i, void* w) { return note('r', p, a, i, w); }
static uintptr_t edit(const uint8_t* p, void** a, const uint64_t* i, void* w) { return note('e', p, a, i, w); }
static uint8_t g_type[16] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}, g_code[16];

uint8_t* cinder_exe_base() { return g_code; }
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    return n == "chat_pane_type_id" ? g_type : n == "click_msg_reply_handler" ? (uint8_t*)&reply
         : n == "click_msg_edit_handler" ? (uint8_t*)&edit : n == "click_row_render" || n == "click_hitbox_is_hovered" ? g_code : nullptr;
}
static int64_t field(const std::string& n, int64_t none) {
    return n == "listeners_mouse_down" ? 0x198 : n == "app_propagate" ? 0x5f0 : n == "window_modifiers" ? 0x40 : n == "row_message_id" ? 0x7f8 : none;
}
int64_t cinder_field(const char* n, int64_t baseline) { return field(n, baseline); }
int64_t cinder_field_opt(const char* n, int64_t absent) { return field(n, absent); }

// ui/modal.cpp's queue, drained by frame() as its frame hook does.
static bool g_frames = false;
static std::mutex g_mu;
static std::deque<std::function<void(const void*, void*, void*)>> g_queue;
bool modal_can_run_ui() { return g_frames; }
bool modal_run_ui(std::function<void(const void*, void*, void*)> fn) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_frames) g_queue.push_back(std::move(fn));
    return g_frames;
}
static void frame() {
    std::deque<std::function<void(const void*, void*, void*)>> todo;
    { std::lock_guard<std::mutex> lk(g_mu); todo.swap(g_queue); }
    for (auto& f : todo) f(nullptr, g_app, g_window);
}
static void bar(uint32_t slot, uint64_t channel) {
    uint8_t cx[0x28] = {};
    const uint64_t weak = 0x1000;
    memcpy(cx + 8, &slot, 4);
    memcpy(cx + 16, &weak, 8);
    memcpy(cx + 24, g_type, 16);
    click_actions_note_chat_bar(cx, channel);
}

int main() {
    cinder_fault_handler_install();
    CHECK(click_actions_install());
    CHECK(!click_actions_on());   // nothing to run them with: QuickReply leaves its keys to Phoenix
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"5"}]})");
    CHECK(g_log.find("keybind commands dropped") != std::string::npos);
    g_frames = true;
    CHECK(click_actions_on());

    bar(1, 100);
    bar(2, 200);   // a thread open beside it, built last
    g_window[0x42] = 0;
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"55","mention":false}],"channel":"100"})");
    CHECK(g_ran.empty());   // not on the thread of the plugins
    frame();
    CHECK((g_ran == std::vector<Ran>{{'r', 1, 55, 1}}) && g_window[0x42] == 0);   // no mention: Shift, for the call only
    frame();
    CHECK(g_ran.size() == 1);
    click_actions_run_later(R"({"cmds":[{"cmd":"edit","id":"56"}],"channel":"200"})");
    frame();
    CHECK(g_ran.size() == 2 && g_ran[1] == (Ran{'e', 2, 56, 0}));

    // A jump in the same keypress: not before it settled, and a later press's instead.
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"57"}],"channel":"100","settle":150})");
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"58"}],"channel":"100"})");
    frame();
    Sleep(50);
    frame();
    CHECK(g_ran.size() == 2);
    for (int i = 0; i < 100 && g_ran.size() < 3; i++) { Sleep(10); frame(); }
    CHECK(g_ran.size() == 3 && g_ran[2].id == 58);

    // Dropped (the channel changed).
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"59"}],"channel":"100"})");
    CHECK(click_actions_drop_key_commands() && !click_actions_drop_key_commands());
    frame();
    CHECK(g_ran.size() == 3);

    // A fault in Phoenix's handler: off, and the keys go back to Phoenix.
    g_faults = true;
    click_actions_run_later(R"({"cmds":[{"cmd":"reply","id":"60"}],"channel":"100"})");
    frame();
    CHECK(!click_actions_on() && g_log.find("FAULT, message clicks off") != std::string::npos);
    if (g_fail) printf("%s", g_log.c_str());
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
