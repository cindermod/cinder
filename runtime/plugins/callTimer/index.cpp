// CallTimer: how long you have been in the call, after the voice panel's "Voice Connected" line, as
// Vencord's ("30d 23:00:42" or "30d 23h 00m 42s").
//
// Phoenix (2.0.101321), docs/research-text-injection.md section 1: the panel asks rtc_panel_text
// (0x82506fe) for its status line, which formats the label with status_label (0xc1b1b80)(out String,
// u8 status, locale); status 1 = voice connected, 2 = video connected. While rtc_panel_text runs,
// the label String is replaced with "label  00:42" (Phoenix frees it after copying it). The start is
// when this account joined its channel (VOICE_STATE_UPDATE, through JS). The panel only redraws on
// voice events, so a 1 s timer asks for a redraw while connected.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "ui/native_page.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_voice_elapsed(long long& ms);   // core/js.cpp

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn8_t = u64(__fastcall*)(ARGS8);
fn8_t g_panel_orig = nullptr, g_label_orig = nullptr;
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
Dealloc g_dealloc = nullptr;

struct Fn { const char* sym; uintptr_t rva; uint8_t head[32]; };
const Fn kPanel = {"rtc_panel_text", 0x82506fe,
    {0x55,0x41,0x57,0x41,0x56,0x56,0x57,0x53,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45,0x00,0xfe,0xff,0xff,0xff,0x48,0x89,0xd7,0x48,0x89,0xce,0x48}};
const Fn kLabel = {"rtc_status_label", 0xc1b1b80,
    {0x55,0x41,0x57,0x41,0x56,0x56,0x57,0x53,0x48,0x83,0xec,0x58,0x48,0x8d,0x6c,0x24,0x50,0x48,0xc7,0x45,0x00,0xfe,0xff,0xff,0xff,0x48,0x89,0xce,0x0f,0xb6,0xc2,0x48}};

thread_local bool t_in_panel = false;
std::atomic<ULONGLONG> g_start{0};       // GetTickCount64 when connected, 0 when not
std::atomic<ULONGLONG> g_last_seen{0};   // last panel render that saw "connected"
long long g_js_ms = -1;                 // last answer from JS (ms in the call), -1 unknown
ULONGLONG g_js_at = 0;                  // when it was given

bool enabled() { return cinder_plugin_enabled("CallTimer", false); }

std::string format(ULONGLONG ms) {   // Vencord's formatDuration
    bool human = cinder_setting("CallTimer", "format") == "human";
    ULONGLONG days = ms / 86400000, hours = ms % 86400000 / 3600000, minutes = ms % 3600000 / 60000,
              seconds = ms % 60000 / 1000;
    bool showDays = days != 0, showHours = showDays || hours != 0, showMinutes = showHours || minutes != 0 || !human;
    char buf[64];
    std::string out = showDays ? std::to_string(days) + "d " : "";
    auto part = [&](ULONGLONG n, const char* unit) {
        if (human) snprintf(buf, sizeof buf, "%llu%s", n, unit);
        else snprintf(buf, sizeof buf, "%02llu", n);
        if (!out.empty() && out.back() != ' ') out += human ? " " : ":";
        out += buf;
    };
    if (showHours) part(hours, "h");
    if (showMinutes) part(minutes, "m");
    part(seconds, "s");
    return out;
}

u64 __fastcall panel_hook(ARGS8) {
    bool was = t_in_panel;
    t_in_panel = true;
    u64 r = g_panel_orig(PASS8);
    t_in_panel = was;
    return r;
}

struct RString { size_t cap; char* ptr; size_t len; };

u64 __fastcall label_hook(ARGS8) {
    u64 r = g_label_orig(PASS8);
    if (!t_in_panel) return r;
    uint8_t status = (uint8_t)a2;
    ULONGLONG now = GetTickCount64();
    if (status != 1 && status != 2) { g_start = 0; g_js_ms = -1; g_js_at = 0; return r; }
    // The join time comes from this account's voice state (JS, VOICE_STATE_UPDATE): the panel stops
    // drawing while Phoenix is minimized, so its draws can't tell a new call from a hidden one.
    // Without it (Cinder started mid-call) the first connected draw is the start.
    ULONGLONG start = g_start.load();
    if (!start) g_start = start = now;
    g_last_seen = now;
    long long js = -1;
    if (cinder_js_voice_elapsed(js)) { g_js_ms = js; g_js_at = now; }
    if (g_js_ms >= 0 && g_js_at) start = now - ((ULONGLONG)g_js_ms + (now - g_js_at));
    if (!enabled() || !g_dealloc) return r;
    RString* s = (RString*)a1;
    if (!s || !s->ptr || s->len > 256) return r;
    std::string text(s->ptr, s->len);
    text += "  " + format(now - start);
    char* buf = (char*)native_alloc(1, text.size());
    if (!buf) return r;
    memcpy(buf, text.data(), text.size());
    if (s->cap) g_dealloc(s->ptr, s->cap, 1);
    *s = {text.size(), buf, text.size()};
    return r;
}

DWORD WINAPI ticker(void*) {
    for (;;) {
        Sleep(1000);
        ULONGLONG seen = g_last_seen.load();
        if (g_start.load() && seen && GetTickCount64() - seen < 30000 && enabled()) native_page_request_redraw();
    }
}

uint8_t* find(uint8_t* exe, const Fn& f) {
    uint8_t* p = cinder_symbol_opt(f.sym);
    if (!p && memcmp(exe + f.rva, f.head, 32) == 0) p = exe + f.rva;
    return p;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    uint8_t* panel = find(exe, kPanel);
    uint8_t* label = find(exe, kLabel);
    if (!panel || !label || !g_dealloc) { vp_log("CallTimer: voice panel not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(label, (void*)&label_hook, (void**)&g_label_orig);
    if (st == MH_OK) st = MH_EnableHook(label);
    if (st == MH_OK) st = MH_CreateHook(panel, (void*)&panel_hook, (void**)&g_panel_orig);
    if (st == MH_OK) st = MH_EnableHook(panel);
    if (st == MH_OK) CloseHandle(CreateThread(nullptr, 0, ticker, nullptr, 0, nullptr));
    vp_log("CallTimer: hooks %s", MH_StatusToString(st));
}

}  // namespace

const PluginDef& plugin_callTimer() {
    static const PluginDef def = {
        .name = "CallTimer",
        .description = "Adds a timer to vcs",
        .authors = {"Ven"},
        .options = {
            {"format", OptionType::Select, "The timer format", "stopwatch",
             {{"30d 23:00:42", "stopwatch"}, {"30d 23h 00m 42s", "human"}}},
        },
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
