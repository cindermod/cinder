// CallTimer's native side on Linux (plugins/callTimer/native.cpp), without Phoenix: the time after the
// panel's label, in a String Phoenix frees, and what is redrawn each second: the view the panel is in
// and never the whole window, and nothing more once that turns out not to draw the panel.
//   sh test/calltimer_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "core/symbols.h"
#include "ui/native_page.h"
#include "core/plugins.h"
#include "json.hpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
using u64 = uint64_t;
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = true;
static std::vector<std::string> g_logs;

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
uint8_t* cinder_exe_base() { static uint8_t base; return &base; }
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "CallTimer") == 0 && g_enabled; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID) { return MH_OK; }

// MinHook: the original is the function itself, the detours are called through g_hooks.
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = target; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
template <class F> static F* hooked(F* f) { auto it = g_hooks.find((void*)f); return it == g_hooks.end() ? f : (F*)it->second; }
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static void start(std::map<std::string, void*> symbols) {
    g_symbols.clear();
    for (auto& [n, p] : symbols) g_symbols[n] = (uint8_t*)p;
    g_hooks.clear();
    g_logs.clear();
    cinder_install_native_patches(true);
}

static std::string g_format = "stopwatch";
nlohmann::json cinder_setting(const char*, const char*) { return g_format; }
static int g_frees = 0;
static void dealloc(void* p, size_t, size_t) { g_frees++; free(p); }
void* native_alloc(size_t, size_t size) { return malloc(size); }
static long long g_in_call = 42000;   // since this account joined, as JS says
bool cinder_js_voice_elapsed(long long& ms) { ms = g_in_call; return true; }

// The view the panel is drawn in, as ui/modal.cpp has it.
static u64 g_drawn_in = 0x100000007ull, g_view = 0;
static int g_asked = 0, g_whole = 0;
static uint32_t g_done = 0;
static bool g_frames = true, g_reaches = true;   // the window makes frames; the view's redraw draws the panel
void modal_redraw_note_voice() { g_view = g_drawn_in; }
u64 modal_voice_view(uint32_t* done) { *done = g_done; return g_view; }
void modal_redraw_voice() { g_asked++; }
void native_page_request_redraw() { g_whole++; }

// The clock, and the plugin's thread: run here, one step a Sleep.
static ULONGLONG g_now = 1000000;
static LPTHREAD_START_ROUTINE g_thread = nullptr;
static int g_steps = 0;
static void frame();
static int g_turn = 0;   // the plugin is switched after that many seconds
struct Stop {};
ULONGLONG GetTickCount64() { return g_now; }
void Sleep(DWORD ms) {
    frame();
    if (!g_steps--) throw Stop{};
    if (g_turn && !--g_turn) g_enabled = !g_enabled;
    g_now += ms;
}
HANDLE CreateThread(void*, size_t, LPTHREAD_START_ROUTINE fn, LPVOID, DWORD, DWORD*) { g_thread = fn; return nullptr; }
BOOL CloseHandle(HANDLE) { return TRUE; }

// Phoenix's: the label as a String, and the panel's text, which copies and frees it.
struct Text { size_t cap; char* ptr; size_t len; };
static uint8_t g_status = 1;
static std::string g_shown;
[[gnu::noinline]] static u64 label(Text* out, u64 status, u64) {
    static const char* const names[] = {"No Voice Engine", "Voice Connected", "Video Connected", "Connecting"};
    const char* s = names[status & 0xff];
    *out = {strlen(s), (char*)malloc(strlen(s)), strlen(s)};
    memcpy(out->ptr, s, out->len);
    return (u64)out;
}
[[gnu::noinline]] static u64 panel(std::string* out, u64) {
    Text t;
    hooked(label)(&t, 0xabcd00 | g_status, 0);   // junk above the byte
    out->assign(t.ptr, t.len);
    dealloc(t.ptr, t.cap, 1);
    return (u64)out;
}
static std::string draw() {
    g_frees = 0;
    if (hooked(panel)(&g_shown, 0) != (u64)&g_shown) return "the panel's answer is lost";
    return g_shown;
}
static void frame() {
    if (!g_frames || !g_asked) return;
    g_asked = 0;
    g_done++;
    if (g_reaches) draw();
}
// The plugin's thread for some seconds: how often it asked for the view.
static int seconds(int n) {
    const uint32_t was = g_done;
    g_asked = 0;
    g_steps = n;
    try { g_thread(nullptr); } catch (Stop) {}
    return (int)(g_done - was) + g_asked;
}

int main() {
    const std::map<std::string, void*> all = {{"rtc_panel_text", (void*)&panel}, {"rtc_status_label", (void*)&label}, {"rust_dealloc", (void*)&dealloc}};
    start(all);
    CHECK(g_hooks.size() == 2 && g_thread && logged("CallTimer: hooks MH_OK"));
    if (!g_thread) return 1;

    CHECK(seconds(3) == 0);                                   // no call: nothing is asked for
    CHECK(draw() == "Voice Connected  00:42" && g_frees == 2);   // Phoenix's String and the new one
    g_status = 2;
    CHECK(draw() == "Video Connected  00:42");
    g_in_call = ((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000ll;
    CHECK(draw() == "Video Connected  2d 03:04:05");
    g_format = "human";
    CHECK(draw() == "Video Connected  2d 3h 4m 5s");
    g_format = "stopwatch";
    Text t;
    CHECK(hooked(label)(&t, 1, 0) == (u64)&t && std::string(t.ptr, t.len) == "Voice Connected");   // elsewhere (the overlay): as it is
    dealloc(t.ptr, t.cap, 1);

    // In a call: the panel's view once a second, never the whole window.
    g_status = 1;
    draw();
    CHECK(seconds(10) == 10 && g_whole == 0);
    // A hidden window makes no frames: asked again, not given up, and not for longer than half a minute.
    g_frames = false;
    CHECK(seconds(10) >= 1 && !logged("does not redraw"));
    CHECK((g_asked = 0, seconds(60), g_asked) <= 30);
    g_frames = true;
    draw();
    CHECK(seconds(10) == 10);

    // The panel is not in that view after all: a few tries, then none, until it is drawn in another.
    g_reaches = false;
    CHECK(seconds(20) <= 4 && seconds(20) == 0);
    draw();
    CHECK(seconds(20) <= 4 && !logged("does not redraw"));   // (it could have been the next call)
    draw();
    CHECK(seconds(20) <= 4 && logged("does not redraw the voice panel"));
    g_reaches = true;
    g_drawn_in++;
    draw();
    CHECK(seconds(10) == 10);
    // The call ends, its panel goes without a last drawing; the next call has its time again, in the same view.
    g_logs.clear();
    for (int i = 0; i < 3; i++) {
        g_reaches = false;
        CHECK(seconds(10) <= 4);
        g_reaches = true;
        draw();
        CHECK(seconds(10) == 10 && !logged("does not redraw"));
    }
    // No view known (the map lacks it): the time moves with Discord's own drawings.
    g_view = 0;
    CHECK(seconds(10) == 0 && g_whole == 0);

    // Off: Phoenix's text, and nothing asked for.
    g_enabled = false;
    CHECK(draw() == "Voice Connected" && g_frees == 1 && seconds(5) == 0);
    // Turned on and off while nothing else draws the panel: the time comes, and goes, within a second.
    g_now += 60000;
    g_turn = 1;
    g_shown.clear();
    CHECK(seconds(3) >= 1 && g_enabled && g_shown == "Voice Connected  2d 03:04:05");
    g_turn = 2;
    CHECK(seconds(5) == 2 && !g_enabled && g_shown == "Voice Connected");   // one more second, then the one without it
    g_enabled = true;
    // The call ends.
    draw();
    g_status = 3;
    CHECK(draw() == "Connecting" && seconds(5) == 0);

    for (const char* gone : {"rtc_panel_text", "rtc_status_label", "rust_dealloc"}) {
        auto some = all;
        some.erase(gone);
        start(some);
        CHECK(g_hooks.empty() && logged("not found on this build"));
    }
    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
