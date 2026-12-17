// vpcore.dll - Vencord Phoenix runtime.
// Loaded by a stub the patcher adds to Discord.exe's startup code
// (LoadLibraryExW from the app folder). Reads vp-symbols.json, verifies each
// symbol's first bytes against this build, then installs hooks with MinHook.
#include <windows.h>
#include <shlobj.h>
#include <cstdio>
#include <cstring>
#include <string>
#include <mutex>
#include <atomic>
#include <intrin.h>
#include <unordered_map>
#include "MinHook.h"
#include <deque>
#include "plugins/messageLogger/logger.h"
#include "plugins/messageLogger/render.h"
#include "core/settings.h"
#include "ui/settings_ui.h"
#include "core/probe.h"
#include "core/gateway.h"
#include "core/context_menu.h"
#include "core/plugins.h"
#include "core/js.h"
#include "core/symbols.h"

static FILE* g_log = nullptr;
static std::mutex g_log_mu;

void vp_log(const char* fmt, ...) {
    if (!g_log) return;
    std::lock_guard<std::mutex> lk(g_log_mu);
    SYSTEMTIME t; GetLocalTime(&t);
    fprintf(g_log, "%02d:%02d:%02d.%03d ", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
    va_list ap; va_start(ap, fmt); vfprintf(g_log, fmt, ap); va_end(ap);
    fputc('\n', g_log); fflush(g_log);
}

static std::wstring module_dir(HMODULE m) {
    wchar_t buf[MAX_PATH]; GetModuleFileNameW(m, buf, MAX_PATH);
    std::wstring s(buf); return s.substr(0, s.find_last_of(L"\\/"));
}

// --- tiny lookup in our own generated JSON: "name": {"rva": N, "head": "hex"}
struct Symbol { uintptr_t rva = 0; std::string head; };

static bool find_symbol(const std::string& json, const char* name, Symbol& out) {
    std::string key = std::string("\"") + name + "\"";
    size_t at = json.find(key);
    if (at == std::string::npos) return false;
    size_t r = json.find("\"rva\"", at), h = json.find("\"head\"", at);
    if (r == std::string::npos || h == std::string::npos) return false;
    out.rva = strtoull(json.c_str() + json.find(':', r) + 1, nullptr, 10);
    size_t q1 = json.find('"', json.find(':', h) + 1), q2 = json.find('"', q1 + 1);
    out.head = json.substr(q1 + 1, q2 - q1 - 1);
    return out.rva != 0 && !out.head.empty();
}

static bool head_matches(const uint8_t* p, const std::string& hex) {
    for (size_t i = 0; i + 1 < hex.size(); i += 2) {
        unsigned v; sscanf_s(hex.c_str() + i, "%2x", &v);
        if (p[i / 2] != (uint8_t)v) return false;
    }
    return true;
}

// --- gateway parsers: fn(out, ptr, len) that deserialize one inbound gateway text frame.
// Hooking them lets a plugin hand Phoenix a different frame (e.g. MESSAGE_DELETE -> MESSAGE_UPDATE).
// The parsed value can borrow from the input slice, so replacement buffers are kept alive in a ring.
using gateway_parse_t = void*(__fastcall*)(void* out, const uint8_t* ptr, size_t len);
static gateway_parse_t g_parse_a_orig = nullptr, g_parse_b_orig = nullptr;
static std::unordered_map<std::string, unsigned> g_event_counts;
static std::mutex g_events_mu;
static std::deque<std::string> g_kept;   // replacement frames, newest at the back
static std::mutex g_kept_mu;
constexpr size_t kKeptFrames = 4096;

static std::string event_name(const uint8_t* p, size_t len) {
    static const char key[] = "\"t\":\"";
    size_t lim = len < 4096 ? len : 4096;
    const char* s = (const char*)p;
    for (size_t i = 0; i + sizeof(key) - 1 < lim; i++) {
        if (memcmp(s + i, key, sizeof(key) - 1) == 0) {
            size_t b = i + sizeof(key) - 1, e = b;
            while (e < lim && s[e] != '"' && e - b < 64) e++;
            return std::string(s + b, e - b);
        }
    }
    return "(no t)";
}

// Returns a replacement frame (stable pointer) or nullptr.
static thread_local bool g_injecting = false;

static const std::string* on_gateway_message(const uint8_t* ptr, size_t len) {
    if (g_injecting) return nullptr;   // our own frame: already in its final form
    std::string name = event_name(ptr, len);
    unsigned n;
    { std::lock_guard<std::mutex> lk(g_events_mu); n = ++g_event_counts[name]; }
    if (n <= 3 || (n & (n - 1)) == 0)  // first few, then powers of two
        vp_log("gateway: %s #%u (%zu bytes)", name.c_str(), n, len);
    std::string js = cinder_js_gateway_rewrite(name, ptr, len);
    if (!js.empty()) {
        ptr = (const uint8_t*)js.data(); len = js.size();
        name = event_name(ptr, len);
    }
    cinder_js_gateway_event(name, ptr, len);
    std::string repl = msglog_on_event(name, ptr, len);
    if (repl.empty()) repl = std::move(js);
    if (repl.empty()) return nullptr;
    vp_log("rewrite: %s -> %zu bytes", name.c_str(), repl.size());
    std::lock_guard<std::mutex> lk(g_kept_mu);
    g_kept.push_back(std::move(repl));
    if (g_kept.size() > kKeptFrames) g_kept.pop_front();   // deque keeps element addresses stable on push/pop at the ends
    return &g_kept.back();
}

// SEH wrapper kept free of C++ objects (C2712); a fault in our code must never take Phoenix down.
static const std::string* on_gateway_message_safe(const uint8_t* ptr, size_t len) {
    __try { return on_gateway_message(ptr, len); } __except (EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

static void* __fastcall parse_a_hook(void* out, const uint8_t* ptr, size_t len) {
    if (const std::string* r = on_gateway_message_safe(ptr, len)) return g_parse_a_orig(out, (const uint8_t*)r->data(), r->size());
    return g_parse_a_orig(out, ptr, len);
}
static void* __fastcall parse_b_hook(void* out, const uint8_t* ptr, size_t len) {
    if (const std::string* r = on_gateway_message_safe(ptr, len)) return g_parse_b_orig(out, (const uint8_t*)r->data(), r->size());
    return g_parse_b_orig(out, ptr, len);
}

// --- frame injection. gateway_on_message(out, transport, ptr, len, a5, a6) runs on the gateway
// task for every inbound websocket message; gateway_decode_text(out, transport, ptr, len, a5, a6)
// decodes one uncompressed text frame into the transport's event queue. Queued frames are decoded
// inside gateway_on_message with that call's transport and trailing arguments; ws_next_hook below
// makes that happen right away instead of with the next real message.
using on_message_t = void*(__fastcall*)(void* out, void* transport, void* r8, size_t nbytes, uint64_t a5, uint64_t a6);
using decode_text_t = void*(__fastcall*)(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6);
static on_message_t g_on_message_orig = nullptr;
static decode_text_t g_decode_text = nullptr;
static std::mutex g_inject_mu;
static std::deque<std::string> g_inject_queue;

bool gateway_can_inject() { return g_on_message_orig && g_decode_text; }

static void wake_gateway();
void gateway_inject(std::string frame) {
    { std::lock_guard<std::mutex> lk(g_inject_mu); g_inject_queue.push_back(std::move(frame)); }
    wake_gateway();
}

static bool decode_one(void* transport, const std::string* f, uint64_t a5, uint64_t a6) {
    alignas(16) uint8_t out[0x100] = {};
    g_injecting = true;
    bool ok = true;
    __try { g_decode_text(out, transport, (const uint8_t*)f->data(), f->size(), a5, a6); }
    __except (EXCEPTION_EXECUTE_HANDLER) { ok = false; }
    g_injecting = false;
    return ok;
}

static void drain_injected(void* transport, uint64_t a5, uint64_t a6) {
    std::deque<std::string> q;
    { std::lock_guard<std::mutex> lk(g_inject_mu); q.swap(g_inject_queue); }
    for (std::string& f : q) {
        const std::string* kept;
        {   // the decoded event may borrow from the text, so it lives in the same ring as rewrites
            std::lock_guard<std::mutex> lk(g_kept_mu);
            g_kept.push_back(std::move(f));
            if (g_kept.size() > kKeptFrames) g_kept.pop_front();
            kept = &g_kept.back();
        }
        bool ok = decode_one(transport, kept, a5, a6);
        vp_log("inject: %s %zu bytes%s", event_name((const uint8_t*)kept->data(), kept->size()).c_str(), kept->size(), ok ? "" : " FAULTED");
    }
}

static std::wstring g_dir;
std::wstring native_page_cinder_dir() { return g_dir; }

// --- instant delivery. Queued frames are decoded inside gateway_on_message, which only runs when
// the gateway task receives a websocket message. gateway_ws_next(out, stream, cx) is the task's
// poll of its merged input stream (websocket messages and internal commands). When frames are
// queued and it has nothing, it returns an empty binary message instead; gateway_on_message
// recognises it by its data pointer, decodes the queued frames and reports "no event", so the
// task processes them exactly as if they had arrived with a real message.
// The task is woken through its Waker (Context's first field -> Waker), see capture_waker.
using ws_next_t = void*(__fastcall*)(void* out, void* stream, void* cx);
static ws_next_t g_ws_next_orig = nullptr;
static uint8_t* g_gw_poll = nullptr;              // gateway_poll start: ws_next's caller check
static const uint8_t kEmptyMessage[1] = {0};      // dangling-but-valid pointer of the empty message
constexpr int64_t kWsPending = -2, kWsMessage = 26, kMsgBinary = 3;
static std::atomic<bool> g_empty_sent{false};
static std::atomic<ULONGLONG> g_empty_at{0};
static uint8_t* g_exe_lo = nullptr; static uint8_t* g_exe_hi = nullptr;

// We keep our own reference to the task's waker (RawWakerVTable { clone, wake, wake_by_ref, drop }),
// so waking it later from another thread can never touch a freed task. Phoenix's (tokio) waker
// clone returns RawWaker in rax:rdx as (its own vtable, the same data pointer); any other waker is
// not owned and not woken (the frames then wait for the next real message).
static std::mutex g_wake_mu;
static void* g_wake_data = nullptr;
static void** g_wake_vt = nullptr;

static bool clone_waker(void** vt, void* data) {
    __try { return ((void**(*)(void*))vt[0])(data) == vt; }
    __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}
static void drop_waker(void** vt, void* data) {
    __try { ((void(*)(void*))vt[3])(data); } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
static bool read_waker(void* cx, void*& data, void**& vt) {
    __try {
        void** waker = *(void***)cx;              // &Waker = RawWaker { data, vtable } in some order
        void* a = waker[0]; void* b = waker[1];
        auto in_exe = [](void* p) { return (uint8_t*)p >= g_exe_lo && (uint8_t*)p < g_exe_hi; };
        if (in_exe(b) && !in_exe(a)) { data = a; vt = (void**)b; return true; }
        if (in_exe(a) && !in_exe(b)) { data = b; vt = (void**)a; return true; }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
    return false;
}

static void capture_waker(void* cx) {
    void* data; void** vt;
    if (!read_waker(cx, data, vt)) return;
    static void** rejected = nullptr;   // a waker kind whose clone did not behave as expected
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if ((data == g_wake_data && vt == g_wake_vt) || vt == rejected) return;
    if (!clone_waker(vt, data)) {   // a reference may have leaked; never try this kind again
        rejected = vt;
        vp_log("inject: gateway waker not recognised, instant delivery off");
        return;
    }
    if (g_wake_vt) drop_waker(g_wake_vt, g_wake_data);
    g_wake_data = data; g_wake_vt = vt;
}

static void wake_by_ref(void** vt, void* data) {
    __try { ((void(*)(void*))vt[2])(data); } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
static void wake_gateway() {
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if (g_wake_vt) wake_by_ref(g_wake_vt, g_wake_data);
}

static bool inject_pending() { std::lock_guard<std::mutex> lk(g_inject_mu); return !g_inject_queue.empty(); }

static void* __fastcall ws_next_hook(void* out, void* stream, void* cx) {
    void* r = g_ws_next_orig(out, stream, cx);
    uint8_t* ret = (uint8_t*)_ReturnAddress();
    if (!g_gw_poll || ret < g_gw_poll || ret > g_gw_poll + 0x20000) return r;   // another stream
    capture_waker(cx);
    int64_t* q = (int64_t*)out;
    if (q[0] != kWsPending || !inject_pending()) return r;
    if (g_empty_sent && GetTickCount64() - g_empty_at < 5000) return r;          // one in flight
    q[0] = kWsMessage; q[1] = kMsgBinary;                     // Ready(message: Binary(Vec { cap, ptr, len }))
    q[2] = 0; q[3] = (int64_t)(uintptr_t)kEmptyMessage; q[4] = 0; q[5] = 0;      // cap 0: never freed
    g_empty_sent = true; g_empty_at = GetTickCount64();
    return r;
}


static void* __fastcall on_message_hook(void* out, void* transport, void* r8, size_t nbytes, uint64_t a5, uint64_t a6) {
    if (inject_pending() && g_decode_text) drain_injected(transport, a5, a6);
    if (r8 == (void*)kEmptyMessage) {   // ours (see ws_next_hook): nothing of its own to decode
        g_empty_sent = false;
        *(int64_t*)out = -1;            // None
        return out;
    }
    return g_on_message_orig(out, transport, r8, nbytes, a5, a6);
}


static std::string g_symbols_json;
static uint8_t* g_exe = nullptr;
uint8_t* cinder_exe_base() { return g_exe; }

uint8_t* cinder_symbol(const char* name) {
    Symbol s;
    if (!g_exe || !find_symbol(g_symbols_json, name, s)) { vp_log("symbol %s: not in symbol map", name); return nullptr; }
    if (!head_matches(g_exe + s.rva, s.head)) { vp_log("symbol %s: bytes at +%#llx do not match this build", name, (unsigned long long)s.rva); return nullptr; }
    return g_exe + s.rva;
}

// Like cinder_symbol, but silent when the name is not in the map (optional symbols).
uint8_t* cinder_symbol_opt(const char* name) {
    Symbol s;
    if (!g_exe || !find_symbol(g_symbols_json, name, s)) return nullptr;
    return cinder_symbol(name);
}

static std::string g_build;

const char* cinder_build() {
    if (g_build.empty() && !g_symbols_json.empty()) {
        size_t k = g_symbols_json.find("\"version\"");
        size_t q1 = k == std::string::npos ? k : g_symbols_json.find('"', g_symbols_json.find(':', k) + 1);
        size_t q2 = q1 == std::string::npos ? q1 : g_symbols_json.find('"', q1 + 1);
        if (q2 != std::string::npos) g_build = g_symbols_json.substr(q1 + 1, q2 - q1 - 1);
    }
    return g_build.c_str();
}

bool cinder_is_baseline() { return strcmp(cinder_build(), kCinderBaseline) == 0; }

bool cinder_offsets_checked(const char* what) {
    if (cinder_is_baseline()) return true;
    vp_log("%s off: its struct offsets are checked on %s, not on %s", what, kCinderBaseline,
           *cinder_build() ? cinder_build() : "this build");
    return false;
}

int64_t cinder_field(const char* name, int64_t baseline) {
    size_t at = g_symbols_json.find("\"fields\"");
    if (at != std::string::npos) {
        std::string key = std::string("\"") + name + "\":";
        size_t k = g_symbols_json.find(key, at);
        if (k != std::string::npos) {
            const char* p = g_symbols_json.c_str() + k + key.size();
            while (*p == ' ') p++;
            char* end = nullptr;
            long long v = strtoll(p, &end, 10);
            if (end != p) return v;
        }
    }
    if (cinder_is_baseline()) return baseline;
    vp_log("field %s: not found for %s", name, *cinder_build() ? cinder_build() : "this build");
    return kNoField;
}

bool cinder_hook(const char* name, void* detour, void** orig) {
    uint8_t* target = cinder_symbol(name);
    if (!target) return false;
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("hook %s @ +%#llx: %s", name, (unsigned long long)(target - g_exe), MH_StatusToString(st));
    return st == MH_OK;
}

static bool install(const std::string& json, uint8_t* base, const char* name, void* detour, void** orig) {
    Symbol s;
    if (!find_symbol(json, name, s)) { vp_log("hook %s: not in symbol map", name); return false; }
    uint8_t* target = base + s.rva;
    if (!head_matches(target, s.head)) { vp_log("hook %s: bytes at +%#llx do not match this build, skipped", name, (unsigned long long)s.rva); return false; }
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("hook %s @ +%#llx: %s", name, (unsigned long long)s.rva, MH_StatusToString(st));
    return st == MH_OK;
}

static DWORD WINAPI vp_main(LPVOID self) {
    wchar_t* local = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) {
        std::wstring dir = std::wstring(local) + L"\\Cinder";
        CoTaskMemFree(local);
        CreateDirectoryW(dir.c_str(), nullptr);
        g_dir = dir;
        g_log = _wfsopen((dir + L"\\vpcore.log").c_str(), L"a", _SH_DENYNO);
    }
    uint8_t* exe = (uint8_t*)GetModuleHandleW(nullptr);
    // Phoenix is single-instance: a second Discord.exe (some menu actions and links start one)
    // hands its arguments to the running client and exits. Only the first process gets Cinder.
    CreateMutexW(nullptr, FALSE, L"Local\\CinderCore");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        vp_log("vpcore: second Discord.exe (pid=%lu, cmd=%ls), staying inactive", GetCurrentProcessId(), GetCommandLineW());
        return 0;
    }
    if (!g_dir.empty()) {
        cinder_settings_init(g_dir + L"\\settings.json");
        msglog_open(g_dir + L"\\msglog.jsonl");
        if (!cinder_js_init(g_dir + L"\\userplugins")) vp_log("js: runtime failed to start, JS plugins off");
        { extern void cinder_import_vencord_file(const std::wstring&); cinder_import_vencord_file(g_dir); }
    }
    { extern void crashlog_install(); crashlog_install(); }
    settings_ui_start();   // own thread; Ctrl+Shift+F10 opens Cinder Settings
    vp_log("vpcore loaded: pid=%lu exe_base=%p", GetCurrentProcessId(), (void*)exe);

    std::wstring map = module_dir((HMODULE)self) + L"\\vp-symbols.json";
    FILE* f = _wfopen(map.c_str(), L"rb");
    if (!f) { vp_log("no symbol map at %ls", map.c_str()); return 0; }
    std::string json; char buf[4096]; size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) json.append(buf, n);
    fclose(f);

    g_symbols_json = json;
    g_exe = exe;
    if (MH_Initialize() != MH_OK) { vp_log("MH_Initialize failed"); return 0; }
    vp_log("vpcore: Phoenix %s%s", *cinder_build() ? cinder_build() : "(unknown version)",
           cinder_is_baseline() ? "" : ", not the build Cinder's offsets were checked on: only checked parts start");
    // Parts whose offsets are found per build (cinder_field, or learned at run time) start on every
    // build; what comes after the check still uses fixed ones.
    context_menu_install();
    // The settings entry decodes its offsets from the code it hooks; its native pages use only
    // GPUI builders found per build and fall back part by part (native_page_init).
    { extern void settings_entry_install(); settings_entry_install(); }
    // The gateway parsers take (out, text, len): plugins see and rewrite events as JSON, whatever
    // the build's structs look like.
    install(json, exe, "gateway_parse_a", (void*)&parse_a_hook, (void**)&g_parse_a_orig);
    install(json, exe, "gateway_parse_b", (void*)&parse_b_hook, (void**)&g_parse_b_orig);
    // Phoenix's REST client: the request side (rest_request's arguments, the future's path and
    // state fields, RequestOpts) is decoded or compared per build; response reads are guarded.
    http_install();
    { extern void rest_install(); rest_install(); }
    // Injection: Phoenix's own decode_text turns our frame into an event; the websocket result tags
    // (Pending -2, Message 26, Binary 3) and on_message's None are the same on 2.0.101321 and
    // 2.0.101652 (only the transport's own fields moved, which we pass through untouched).
    {
        Symbol s;
        if (find_symbol(json, "gateway_decode_text", s) && head_matches(exe + s.rva, s.head)) {
            if (install(json, exe, "gateway_on_message", (void*)&on_message_hook, (void**)&g_on_message_orig))
                g_decode_text = (decode_text_t)(exe + s.rva);
            {
                auto* nt = (IMAGE_NT_HEADERS*)(exe + ((IMAGE_DOS_HEADER*)exe)->e_lfanew);
                g_exe_lo = exe; g_exe_hi = exe + nt->OptionalHeader.SizeOfImage;
                g_gw_poll = cinder_symbol("gateway_poll");
                if (!g_gw_poll || !cinder_hook("gateway_ws_next", (void*)&ws_next_hook, (void**)&g_ws_next_orig))
                    vp_log("inject: no instant delivery, injected events wait for the next gateway message");
            }
        } else vp_log("inject: gateway_decode_text missing or changed, injection off");
    }
    // Outgoing frames: tungstenite's Frame keeps its payload Bytes {vtable, ptr, len, data} at +0 on
    // both builds (2.0.101652 even drops it inline with those offsets). Links hook Win32 only.
    gateway_out_install();
    { extern void links_install(); links_install(); }
    // Themes: theme_resolve, theme_rebuild_derived, app_refresh_windows and theme_builtin's
    // ThemeDef indexing (0xc28 bytes, table +0x60) are the same on both builds.
    { extern bool themes_init(uint8_t*); themes_init(exe); }
    // Toasts (after themes: both hook theme_current, and themes checks its bytes first):
    // toast_show(target, app, &SmolStr, kind) and theme_current(app) are the same code on
    // 2.0.101321 and 2.0.101652; SmolStr::new is the patcher's dominant-copy pick.
    { extern bool toast_install(uint8_t*); toast_install(exe); }
    // Message header: header_time_build keeps 20 arguments with the visible time String moved in as
    // argument 10, and the name producer takes (id, ArcInner*, len) on both builds (port_symbols
    // match, argument use compared). Both hooks check the values and turn themselves off otherwise.
    { extern bool message_header_install(); message_header_install(); }
    // DM rows: the render (dms.rs) reads its row struct at +0x48/+0x58/+0x78 and its view at
    // +0x198/+0x1b8/+0x1c8 on both builds; the hook checks the ids it reads.
    { extern bool dm_row_install(); dm_row_install(); }
    // Member list rows: MemberRowProps has the same fields (+0x220..+0x2a5: name +0x240, user
    // +0x270, is_owner +0x29e) in all three builders on both builds; they take 5-6 arguments.
    { extern bool member_row_install(); member_row_install(); }
    // Voice name colours: the voice user row still takes 9 arguments with the user id at
    // *(a5 + 0x48), and its name leaf is still (out, in, env) styling a 0x88-byte Div.
    { extern bool role_colors_install(); role_colors_install(); }
    // Channel list names: the text row builder takes 7 arguments on both builds; its item's
    // name and id offsets are read per build (fields channel_item_name/channel_item_id).
    { extern bool channel_list_install(); channel_list_install(); }
    // Slash commands: submit_classify is the same 0x71-byte function on both builds (out, client,
    // channel, text, len) and its send-path caller handles the outcome the same way.
    { extern bool composer_install(); composer_install(); }
    // Notices: shown_notice get/set/clear and String::clone are unchanged on 2.0.101652, and
    // MessageNotice keeps its layout (second button +0x58, handler +0x70/+0x78, colour +0x90).
    // The renderer's get return address is a per-build symbol.
    { extern bool notice_install(uint8_t*); notice_install(exe); }
    // Paint-time hooks: text_paint, the shaped/wrapped line paints, rich_text_glyph_runs and
    // Window::paint_svg are gpui functions, identical on 2.0.101321 and 2.0.101652 but for
    // register allocation (same struct offsets; the patcher checks the 0x38/0x5c strides).
    {
        // Paint-time recolor (Vencord look). Message bodies go through WrappedLine::paint; the
        // other two cover plain text blocks and single shaped lines.
        const char* names[5] = {"text_paint", "wrapped_line_paint", "shaped_line_paint", "shaped_line_paint_runs",
                                "rich_text_glyph_runs"};
        bool any = false, body = false;
        for (int k = 0; k < 5; k++) {
            Symbol s;
            if (!find_symbol(json, names[k], s)) { vp_log("hook %s: not in symbol map", names[k]); continue; }
            if (!head_matches(exe + s.rva, s.head)) { vp_log("hook %s: bytes do not match this build, skipped", names[k]); continue; }
            bool ok = render_install(k, names[k], exe + s.rva);
            any |= ok;
            if (k == 1) body = ok;
        }
        if (body) msglog_set_styled(true);   // Vencord look from here on
        else vp_log("render: message body paint hook missing, MessageLogger stays text-only");
        (void)any;
    }
    { extern bool inline_icons_init(uint8_t*); inline_icons_init(exe); }
    // Message clicks: handlers and the row's message id found per build (patcher, fields); where
    // Phoenix inlines gpui's listener push, Cinder pushes with Phoenix's allocator.
    { extern bool click_actions_install(); click_actions_install(); }
    // Modals: the hooks are confirmed in Phoenix's hook table and the lookup, options vtable and
    // FieldState backing entity are found per build (patcher); App's entity slots are checked by
    // shape before use and replaced by the handle Phoenix's own lookup resolves.
    { extern bool modal_install(); modal_install(); }
    // Plugin element sites (chat bar, server list, account panel, typing row) and DraftStore: every
    // function comes from the symbol map and every struct offset from its fields (or the baseline),
    // each part turning itself off when one is missing.
    { extern bool ui_inject_install(uint8_t*); ui_inject_install(exe); }
    if (!cinder_offsets_checked("rendering and native UI hooks")) goto checked_only;
    { extern bool nav_menus_install(); nav_menus_install(); }
    for (const PluginDef& p : cinder_plugins())
        if (p.start) p.start();   // registers the plugin's patches; each checks its own enabled flag
    cinder_install_native_patches();   // TSX plugins' native.cpp (same: each checks its flag)
    cinder_js_start();
    if (!g_dir.empty()) probes_install(g_dir + L"\\probes.txt", exe);
    return 0;
checked_only:
    // JS plugins start on every build: what they reach natively is gated part by part (REST, inject,
    // toasts, drafts and native helpers answer "not available" until their part is installed), and
    // their message menu items need only the menu hooks installed above.
    cinder_js_start();
    return 0;
}

extern "C" __declspec(dllexport) int vp_init() { return 1; }

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(h);
        HANDLE t = CreateThread(nullptr, 0, vp_main, h, 0, nullptr);  // never work under the loader lock
        if (t) CloseHandle(t);
    }
    return TRUE;
}
