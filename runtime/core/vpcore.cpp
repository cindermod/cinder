// cindercore.dll - Vencord Phoenix runtime.
// Windows: loaded by a stub the patcher adds to Discord.exe's startup code (LoadLibraryExW from the
// app folder). Linux: libcinder.so, preloaded into Phoenix by the launcher (LD_PRELOAD).
// Reads vp-symbols.json, verifies each symbol's first bytes against this build, then installs
// hooks with MinHook (platform/linux/minhook.cpp on Linux).
#include <windows.h>
#include "core/seh.h"
#include "core/log.h"
#include "core/log_file.h"
#include "core/log_queue.h"
#include "core/no_throw.h"
#include "core/wpath.h"
#include "core/app_access.h"
#include "core/asset_overrides.h"
#include "ui/login_first.h"
#include "ui/theme_boost.h"
#include "ui/theme_home.h"
#include "ui/theme_icons.h"
#include "ui/theme_sounds.h"
#include "ui/theme_pages.h"
#include "core/loading_quotes.h"
#ifdef _WIN32
#include <shlobj.h>
#include <intrin.h>
#else
#include <dlfcn.h>
#include <limits.h>
#include <stdlib.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <fcntl.h>
#include <unistd.h>
#endif
#include "core/platform.h"
#ifdef __linux__
#include "platform/linux/first.h"
#endif
#include "core/data_dir.h"
#include "core/notify.h"
#include "core/health.h"
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <string>
#include <mutex>
#include <atomic>
#include <thread>
#include <unordered_map>
#include "MinHook.h"
#include <deque>
#include <vector>
#include <algorithm>
#include "plugins/messageLogger/logger.h"
#include "plugins/messageLogger/render.h"
#include "core/safe_mode.h"
#include "core/settings.h"
#include "ui/settings_ui.h"
#ifdef CINDER_PROBES
#include "core/probe.h"
#endif
#include "core/gateway.h"
#include "core/context_menu.h"
#include "core/plugins.h"
#include "core/js.h"
#include "core/js_bundle.h"
#include "core/broken.h"
#include "core/symbols.h"
#include "core/gateway_events.h"
#include "core/hook_batch.h"
#include "core/compared_builds.h"
#include "core/features.h"
#include "core/inline_icons.h"
#include "ui/ui_inject.h"

static FILE* g_log = nullptr;
static int g_log_fd = -1;
// Made when it is first asked for: on Linux the log is opened before this file's own objects are made. Never freed: its
// thread runs until the process is gone.
static LogQueue<>& log_q() { static LogQueue<>& q = *new LogQueue<>; return q; }
static void log_write(const char* text, size_t n) { cinder_log_put(g_log_fd, text, n); }

static bool g_log_ids = false;   // log-ids.txt is there: ids are shown
#ifdef __linux__
static char g_log_home[2][PATH_MAX];   // the user's home folder, as it is written and where it is. (No objects: see log_q)
#endif

// Something else is where cindercore.log should be (core/log_file.h): the log viewer says so.
static bool g_log_refused = false;
bool cinder_log_refused() { return g_log_refused; }

// The first line of every start, before the first hook: "start: Cinder 0.94.2 (1a2b3c4d), 2026-12-23". The lines
// themselves only have the time, and the hooks are logged long before "vpcore loaded". The version is the one the
// bundled JS has (tools/embed_js.py). A tool that reads the log finds a start by "start: Cinder ".
static void log_start() {
    auto text = [](std::string_view js, std::string_view name) -> std::string {
        size_t at = js.find(std::string(name) + " = \"");
        if (at == js.npos) return "";
        at += name.size() + 4;
        return std::string(js.substr(at, js.find('"', at) - at));
    };
    std::string version, hash;
    for (const EmbeddedJs* f = cinder_js_files; f->path; f++)
        if (strcmp(f->path, "js/cinder/version.js") == 0) {
            version = text({f->data, f->size}, "version");
            hash = text({f->data, f->size}, "gitHash");
        }
    char date[16] = "";
    const time_t now = time(nullptr);
    if (const tm* t = localtime(&now)) strftime(date, sizeof date, "%Y-%m-%d", t);
    vp_log("start: Cinder %s%s%s%s, %s", version.empty() ? "(unknown version)" : version.c_str(), hash.empty() ? "" : " (",
           hash.c_str(), hash.empty() ? "" : ")", date);
}

// After the check that this is the only Cinder here: a second one would start the log again, and say what is in it for the
// first one, which goes on writing.
static void open_log(const std::wstring& dir, CinderLogUse use) {
    if (FILE* f = _wfopen((dir + L"/log-ids.txt").c_str(), L"rb")) { g_log_ids = true; fclose(f); }
#ifdef __linux__
    if (const char* home = getenv("HOME"); home && strlen(home) < PATH_MAX) {
        if (!realpath(home, g_log_home[0])) g_log_home[0][0] = 0;
        strcpy(g_log_home[1], home);
    }
#endif
    std::vector<std::string> refused;
    g_log = cinder_log_open(wpath(dir), "cindercore.log", g_log_ids, use, &refused);
    g_log_refused = !g_log;
    if (g_log) {
#ifdef _WIN32
        g_log_fd = _fileno(g_log);
#else
        g_log_fd = fileno(g_log);
        cinder_before_crash(cinder_log_flush);
#endif
        log_q().open(log_write);
        // The process ends the normal way. Not a destructor: on Linux none runs then (platform/linux/exit.cpp).
#ifdef _WIN32
        atexit([] { log_q().finish(0); });   // the log's thread is gone by then: nothing to wait for
        log_q().start();   // (Linux: cinder_linux_start_main)
#else
        atexit([] { log_q().finish(); });
#endif
    }
    log_start();
    for (const std::string& name : refused) vp_log("logs: %s isn't a plain file or folder of Cinder's: it is left as it is, and nothing is written to it", name.c_str());
}

#ifdef __linux__
// What the constructor of a Discord that may be the second one has to say, line after line, each with its NUL: it goes into
// the log if this one gets Cinder after all (linux_start_late). Only Discord's first thread is there then.
static char g_before_log[4096];   // (its last two bytes stay 0)
static size_t g_before_log_len = 0;
static bool g_keep_lines = false;
#endif

void vp_log(const char* fmt, ...) {
#ifdef __linux__
    if (!g_log && g_keep_lines && g_before_log_len < sizeof g_before_log - 2) {
        const size_t room = sizeof g_before_log - 1 - g_before_log_len;
        va_list ap; va_start(ap, fmt); const int n = vsnprintf(g_before_log + g_before_log_len, room, fmt, ap); va_end(ap);
        if (n > 0) g_before_log_len += std::min((size_t)n + 1, room);
    }
#endif
    if (!g_log) return;
    std::lock_guard<std::mutex> lk(log_q().mu);
    static char line[16384];   // not on the stack: a crash is logged with what is left of it
    va_list ap; va_start(ap, fmt); int n = vsnprintf(line, sizeof line, fmt, ap); va_end(ap);
    if (n < 0) n = snprintf(line, sizeof line, "(a line that could not be written: %s)", fmt);
    size_t len = (size_t)n < sizeof line ? (size_t)n : sizeof line - 1;
#ifdef __linux__
    for (const char* home : g_log_home) len = cinder_log_clean_home(line, len, home);
#endif
    len = cinder_log_clean(line, len, g_log_ids);
    SYSTEMTIME t; GetLocalTime(&t);
    char at[16];
    snprintf(at, sizeof at, "%02d:%02d:%02d.%03d ", t.wHour % 24, t.wMinute % 60, t.wSecond % 100, t.wMilliseconds % 1000);
    log_q().add(at, strlen(at), line, len);
}
void cinder_log_flush() { if (g_log) log_q().flush(); }
#ifndef _WIN32
int cinder_log_fd() { return g_log_fd; }   // for platform/linux/crash_trace.cpp, which can't use stdio
#endif

#ifdef _WIN32
static std::wstring module_dir(HMODULE m) {
    wchar_t buf[MAX_PATH]; GetModuleFileNameW(m, buf, MAX_PATH);
    std::wstring s(buf); return s.substr(0, s.find_last_of(L"\\/"));
}
#else
static std::wstring module_dir(HMODULE) {
    Dl_info info{};
    if (!dladdr((void*)&module_dir, &info) || !info.dli_fname) return L".";
    std::string s(info.dli_fname);
    size_t k = s.find_last_of('/');
    return cinder_wide(k == std::string::npos ? "." : s.substr(0, k));
}
#endif

// --- gateway parsers: fn(out, ptr, len) that deserialize one inbound gateway text frame.
// Hooking them lets a plugin hand Phoenix a different frame (e.g. MESSAGE_DELETE -> MESSAGE_UPDATE).
// The parsed value can borrow from the input slice, so replacement buffers are kept alive in a ring.
using gateway_parse_t = void*(__fastcall*)(void* out, const uint8_t* ptr, size_t len);
static gateway_parse_t g_parse_a_orig = nullptr, g_parse_b_orig = nullptr;
[[maybe_unused]] static bool g_events_on = false;   // what the gateway sends passes the plugins
// SEH wrapper kept free of C++ objects (C2712); a fault in our code must never take Phoenix down.
static const std::string* on_gateway_message_safe(const uint8_t* ptr, size_t len) {
    SEH_TRY { return cinder_gateway_frame(ptr, len); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        cinder_js_after_fault();   // without it the JS lock stays taken, and the next click waits for it for good
        return nullptr;
    }
}

// CINDER_DIAG=1: count how often each gateway hook runs (logged every 20 s) and, on Linux, log
// each from_utf8 call site that sees a gateway-shaped frame. For finding the parse path on a new build.
static bool g_diag = false;
static std::atomic<unsigned> g_n_parse_a{0}, g_n_on_message{0}, g_n_utf8_ab{0};
static std::atomic<unsigned long long> g_n_utf8_all{0};

static void* __fastcall parse_a_hook(void* out, const uint8_t* ptr, size_t len) {
    g_n_parse_a.fetch_add(1, std::memory_order_relaxed);
    if (const std::string* r = on_gateway_message_safe(ptr, len)) return g_parse_a_orig(out, (const uint8_t*)r->data(), r->size());
    return g_parse_a_orig(out, ptr, len);
}
static void* __fastcall parse_b_hook(void* out, const uint8_t* ptr, size_t len) {
    if (const std::string* r = on_gateway_message_safe(ptr, len)) return g_parse_b_orig(out, (const uint8_t*)r->data(), r->size());
    return g_parse_b_orig(out, ptr, len);
}

#ifndef _WIN32
// Linux: the second parser is inlined into gateway_decode, so both parse paths are reached through
// the GOT slot of core::str::from_utf8(out, ptr, len) -> Result<&str, Utf8Error> { u32 tag (0 Ok),
// ptr +8, len +16 }, which each calls on the frame right before peeking it. The slot serves every
// from_utf8 call through the GOT in Phoenix; only the two gateway call sites (by return address)
// are looked at. A replacement frame is checked by from_utf8 itself, so Phoenix gets a real Ok.
static gateway_parse_t g_utf8_orig = nullptr;
static uint8_t* g_utf8_ret_a = nullptr;
static uint8_t* g_utf8_ret_b = nullptr;
// Logs where a gateway-like frame was parsed, its op and its length; never its text (an outgoing
// IDENTIFY carries the account token).
static void diag_utf8_site(uint8_t* ret, const uint8_t* ptr, size_t len) {
    static std::mutex mu;
    static std::vector<uint8_t*> seen;
    if (len < 16 || ptr[0] != '{') return;
    const uint8_t* op = (const uint8_t*)memmem(ptr, len < 96 ? len : 96, "\"op\":", 5);
    if (!op) return;
    int opn = -1;
    if (op + 5 < ptr + len && op[5] >= '0' && op[5] <= '9') {
        opn = op[5] - '0';
        if (op + 6 < ptr + len && op[6] >= '0' && op[6] <= '9') opn = opn * 10 + (op[6] - '0');
    }
    std::lock_guard<std::mutex> lk(mu);
    if (std::find(seen.begin(), seen.end(), ret) != seen.end() || seen.size() > 64) return;
    seen.push_back(ret);
    vp_log("diag: gateway-like frame via from_utf8, return address +0x%llx (op %d, %zu bytes)",
           (unsigned long long)(ret - (uint8_t*)cinder_exe_lo()), opn, len);
}

static void* utf8_hook(void* out, const uint8_t* ptr, size_t len) {
    void* r = g_utf8_orig(out, ptr, len);
    uint8_t* ret = (uint8_t*)__builtin_return_address(0);
    if (g_diag) { g_n_utf8_all.fetch_add(1, std::memory_order_relaxed); if (*(uint32_t*)out == 0) diag_utf8_site(ret, ptr, len); }
    if (ret != g_utf8_ret_a && ret != g_utf8_ret_b) return r;
    g_n_utf8_ab.fetch_add(1, std::memory_order_relaxed);
    if (*(uint32_t*)out != 0) return r;   // not UTF-8: Phoenix reports it as before
    if (const std::string* rep = on_gateway_message_safe(ptr, len)) {
        alignas(16) uint8_t res[24];
        g_utf8_orig(res, (const uint8_t*)rep->data(), rep->size());
        if (*(uint32_t*)res == 0) memcpy(out, res, sizeof res);
        else vp_log("rewrite: replacement frame is not UTF-8, original kept");
    }
    return r;
}

// Both gateway parse paths through from_utf8's GOT slot (symbol gateway_utf8_got: the slot, its
// "head" the bytes it holds, i.e. from_utf8's rva) and the two call sites' return addresses.
static bool utf8_install(uint8_t* exe) {   // whether it is in; tried once
    static bool done = false, ok = false;
    if (done) return ok;
    done = true;
    auto off = [](const char* why) {
        vp_log("hook gateway_utf8: %s", why);
        cinder_health("hook", "gateway_utf8", false, why);
        return false;
    };
    uint8_t* slot = cinder_symbol_unchecked("gateway_utf8_got");
    uint8_t* ra = cinder_symbol_opt("gateway_utf8_ret_a");
    uint8_t* rb = cinder_symbol_opt("gateway_utf8_ret_b");
    std::string head = cinder_symbol_head("gateway_utf8_got");
    if (!slot || !ra || !rb || head.size() < 16) return off("not in symbol map or bytes changed");
    uint64_t want = __builtin_bswap64(strtoull(head.substr(0, 16).c_str(), nullptr, 16));   // little-endian rva
    void** p = (void**)slot;
    if ((uint8_t*)*p != exe + want) return off("GOT slot does not hold from_utf8, skipped");
    extern bool cinder_got_swap(void** slot, void* value, void** old);
    g_utf8_ret_a = ra; g_utf8_ret_b = rb;
    g_utf8_orig = (gateway_parse_t)*p;
    ok = cinder_got_swap(p, (void*)&utf8_hook, (void**)&g_utf8_orig);
    vp_log("hook gateway_utf8 @ +%#llx: %s (a GOT slot)", (unsigned long long)(slot - exe), ok ? "MH_OK" : "FAILED");
    cinder_health("hook", "gateway_utf8", ok, ok ? "" : "its GOT slot can't be written");
    g_events_on = ok;
    return ok;
}
#endif

// --- frame injection. gateway_on_message(out, transport, ptr, len, a5, a6) runs on the gateway
// task for every inbound websocket message; gateway_decode_text(out, transport, ptr, len, a5, a6)
// decodes one uncompressed text frame into the transport's event queue. Queued frames are decoded
// inside gateway_on_message with that call's transport and trailing arguments; ws_next_hook below
// makes that happen right away instead of with the next real message.
// It takes 6 arguments; a7 and a8 are passed on in case a new Discord adds some.
using on_message_t = void*(__fastcall*)(void* out, void* transport, void* r8, size_t nbytes, uint64_t a5, uint64_t a6, uint64_t a7, uint64_t a8);
using decode_text_t = void*(__fastcall*)(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6);
static on_message_t g_on_message_orig = nullptr;
static decode_text_t g_decode_text = nullptr;
static std::mutex g_inject_mu;
static std::deque<std::string> g_inject_queue;

#if defined(_M_ARM64)   // gateway_can_inject and gateway_inject: platform/win_arm64/gateway_arm64.cpp
static void wake_gateway();
#else
bool gateway_can_inject() { return g_on_message_orig && g_decode_text; }

static void wake_gateway();
void gateway_inject(std::string frame) {
    { std::lock_guard<std::mutex> lk(g_inject_mu); g_inject_queue.push_back(std::move(frame)); }
    wake_gateway();
}
#endif

static bool decode_one(void* transport, const std::string* f, uint64_t a5, uint64_t a6) {
    alignas(16) uint8_t out[0x100] = {};
    cinder_gateway_set_injecting(true);
    bool ok = true;
    SEH_TRY { g_decode_text(out, transport, (const uint8_t*)f->data(), f->size(), a5, a6); }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { ok = false; }
    cinder_gateway_set_injecting(false);
    return ok;
}

static void drain_injected(void* transport, uint64_t a5, uint64_t a6) {
    std::deque<std::string> q;
    { std::lock_guard<std::mutex> lk(g_inject_mu); q.swap(g_inject_queue); }
    for (std::string& f : q) {
        const std::string* kept;
        {   // the decoded event may borrow from the text, so it lives in the same ring as rewrites
            kept = cinder_gateway_keep(std::move(f));
        }
        bool ok = decode_one(transport, kept, a5, a6);
        vp_log("inject: %s %zu bytes%s", cinder_gateway_event_name((const uint8_t*)kept->data(), kept->size()).c_str(), kept->size(), ok ? "" : " FAULTED");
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
constexpr int64_t kWsPending = -2, kMsgBinary = 3;
// The stream's Ready(Message) tag: 26 on 2.0.101321 and 2.0.101652, 27 on 2.0.101989, whose stream item
// enum grew (the patcher reads it from gateway_poll's dispatch: field ws_message_tag).
static int64_t g_ws_message = 26;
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
    SEH_TRY { return ((void**(*)(void*))vt[0])(data) == vt; }
    SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
static void drop_waker(void** vt, void* data) {
    SEH_TRY { ((void(*)(void*))vt[3])(data); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
}
static bool read_waker(void* cx, void*& data, void**& vt) {
    SEH_TRY {
        void** waker = *(void***)cx;              // &Waker = RawWaker { data, vtable } in some order
        void* a = waker[0]; void* b = waker[1];
        auto in_exe = [](void* p) { return (uint8_t*)p >= g_exe_lo && (uint8_t*)p < g_exe_hi; };
        if (in_exe(b) && !in_exe(a)) { data = a; vt = (void**)b; return true; }
        if (in_exe(a) && !in_exe(b)) { data = b; vt = (void**)a; return true; }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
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
    SEH_TRY { ((void(*)(void*))vt[2])(data); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
}
static void wake_gateway() {
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if (g_wake_vt) wake_by_ref(g_wake_vt, g_wake_data);
}

static bool inject_pending() { std::lock_guard<std::mutex> lk(g_inject_mu); return !g_inject_queue.empty(); }

static void* __fastcall ws_next_hook(void* out, void* stream, void* cx) {
    void* r = g_ws_next_orig(out, stream, cx);
#ifdef _WIN32
    uint8_t* ret = (uint8_t*)_ReturnAddress();
#else
    uint8_t* ret = (uint8_t*)__builtin_return_address(0);
#endif
    if (!g_gw_poll || ret < g_gw_poll || ret > g_gw_poll + 0x20000) return r;   // another stream
    capture_waker(cx);
    int64_t* q = (int64_t*)out;
    if (q[0] != kWsPending || !inject_pending()) return r;
    if (g_empty_sent && GetTickCount64() - g_empty_at < 5000) return r;          // one in flight
    q[0] = g_ws_message; q[1] = kMsgBinary;                     // Ready(message: Binary(Vec { cap, ptr, len }))
    q[2] = 0; q[3] = (int64_t)(uintptr_t)kEmptyMessage; q[4] = 0; q[5] = 0;      // cap 0: never freed
    g_empty_sent = true; g_empty_at = GetTickCount64();
    return r;
}


static void* __fastcall on_message_hook(void* out, void* transport, void* r8, size_t nbytes, uint64_t a5, uint64_t a6, uint64_t a7, uint64_t a8) {
    g_n_on_message.fetch_add(1, std::memory_order_relaxed);
    if (inject_pending() && g_decode_text) drain_injected(transport, a5, a6);
    if (r8 == (void*)kEmptyMessage) {   // ours (see ws_next_hook): nothing of its own to decode
        g_empty_sent = false;
        *(int64_t*)out = -1;            // None
        return out;
    }
    return g_on_message_orig(out, transport, r8, nbytes, a5, a6, a7, a8);
}


#if !defined(_WIN32) && !defined(__APPLE__)
static bool g_map_early = false, g_crash_off = false;

// Writes over Phoenix's code (constructor time: no other thread runs it yet).
static bool patch_code(uint8_t* at, const uint8_t* bytes, size_t n) {
    long pg = sysconf(_SC_PAGESIZE);
    uint8_t* lo = (uint8_t*)((uintptr_t)at & ~(uintptr_t)(pg - 1));
    size_t len = (size_t)(at + n - lo);
    if (mprotect(lo, len, PROT_READ | PROT_WRITE | PROT_EXEC) != 0) return false;
    memcpy(at, bytes, n);
    mprotect(lo, len, PROT_READ | PROT_EXEC);
    __builtin___clear_cache((char*)at, (char*)at + n);
    return true;
}

// Phoenix's crash reporter uploads to Sentry with every loaded library listed, Cinder's included.
// Its gate has a "no DSN in this build" outcome: the DSN checks into it (crash_reports_gate_branch,
// _2..., one per path through CRASH_REPORTS; phxpatch _lx_crash_gate) become unconditional, so
// Phoenix logs "crash reports off". cinder_symbol has already checked each site's bytes.
static bool crash_reports_off() {
    int patched = 0;
    for (int i = 0; i < 4; i++) {
        std::string name = i ? "crash_reports_gate_branch_" + std::to_string(i + 1) : "crash_reports_gate_branch";
        uint8_t* at = i ? cinder_symbol_opt(name.c_str()) : cinder_symbol(name.c_str());
        if (!at) break;
        uint8_t b[6];
        size_t n;
        if (at[0] == 0x0f && at[1] == 0x84) {   // je rel32 -> jmp rel32; nop
            int32_t rel;
            memcpy(&rel, at + 2, 4);
            int32_t to = rel + 1;   // same target from an instruction one byte shorter
            b[0] = 0xe9; memcpy(b + 1, &to, 4); b[5] = 0x90; n = 6;
        } else if (at[0] == 0x74) {             // je rel8 -> jmp rel8
            b[0] = 0xeb; b[1] = at[1]; n = 2;
        } else {
            return false;
        }
        if (!patch_code(at, b, n)) return false;
        patched++;
    }
    return patched > 0;
}

// Constructor time: the symbol map (beside libcinder.so), then the crash-report gate.
static void load_map_early() {
    std::string path = cinder_utf8(module_dir(nullptr) + L"/vp-symbols.json");
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return;
    std::string json; char buf[4096]; size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) json.append(buf, n);
    fclose(f);
    cinder_symbols_load(std::move(json), cinder_exe_lo());
    g_map_early = true;
    g_crash_off = crash_reports_off();
}
#endif

static uint64_t g_started_ms = 0;   // vp_main's start (Linux: session_hooks'), for the log's timings

// The hooks through which Discord's session passes go in first, before anything else is looked up
// or hooked. Batch "gateway": inbound events (parse_a/parse_b, Linux: from_utf8), outgoing commands
// (ws_buffer_frame_a/b: IDENTIFY and presence) and injection (on_message, ws_next). Linux has the first two in already
// (session_hooks below); this puts them in if that didn't come to it. Phoenix
// identifies about a second after Cinder's start on a slow machine: an IDENTIFY that leaves before
// ws_buffer_frame is in keeps the client's cached versions (the hook makes it ask for everything:
// core/identify_state.h identify_full), and Discord answers with a READY without most channels; a READY handled before parse_a/_b is lost to the
// plugins until the next session (core/gateway_events.cpp says which). Then batch "rest": the REST
// client (typing, read receipts), whose lookups take longer. Once.
static bool g_gateway_hooked = false;
static void gateway_hooks(uint8_t* exe) {
    if (g_gateway_hooked) return;
    g_gateway_hooked = true;
    const uint64_t t0 = plat::now_ms();
    cinder_hooks_begin("gateway");
    // The gateway parsers take (out, text, len): plugins see and rewrite events as JSON, whatever
    // the build's structs look like.
#ifdef _WIN32
    {
        HookUnit unit;   // each event passes one or the other: both or neither
        const bool a = cinder_hook("gateway_parse_a", (void*)&parse_a_hook, (void**)&g_parse_a_orig);
        g_events_on = cinder_hook("gateway_parse_b", (void*)&parse_b_hook, (void**)&g_parse_b_orig) && a;
    }
#else
    // Linux: the from_utf8 hook sees parse_a's frames too (its ret_a site is inside parse_a), so
    // hooking parse_a as well would hand every ordinary frame to the plugins twice.
    utf8_install(exe);
#endif
    // Outgoing frames: tungstenite's Frame keeps its payload Bytes {vtable, ptr, len, data} at +0 on
    // both builds (2.0.101652 even drops it inline with those offsets). Links hook Win32 only.
    gateway_out_install();
    // Injection: Phoenix's own decode_text turns our frame into an event; the websocket result tags
    // (Pending -2, Binary 3) and on_message's None are the same on 2.0.101321, 2.0.101652 and
    // 2.0.101989 (only the transport's own fields moved, which we pass through untouched); the
    // Message tag comes from the map (26, 27 on 2.0.101989).
    {
        if (uint8_t* decode_text = cinder_symbol_opt("gateway_decode_text")) {
            if (cinder_hook("gateway_on_message", (void*)&on_message_hook, (void**)&g_on_message_orig)) {
                g_decode_text = (decode_text_t)decode_text;
                // queued and then not written: injection off again, or injected events would pile up
                cinder_hooks_when_out(cinder_symbol("gateway_on_message"), [] { g_decode_text = nullptr; });
            }
            {
                g_exe_lo = exe; g_exe_hi = cinder_exe_end();
                g_gw_poll = cinder_symbol("gateway_poll");
                // A Linux map from before 1.2.0 has no gateway_ws_next: ask for the tag only where it is hooked.
                int64_t tag = g_gw_poll && cinder_symbol_opt("gateway_ws_next") ? cinder_field("ws_message_tag", 26) : kNoField;
                if (tag != kNoField) g_ws_message = tag;
                if (tag == kNoField ||
                    !cinder_hook("gateway_ws_next", (void*)&ws_next_hook, (void**)&g_ws_next_orig))
                    vp_log("inject: no instant delivery, injected events wait for the next gateway message");
            }
        } else vp_log("inject: gateway_decode_text missing or changed, injection off");
    }
    int in = cinder_hooks_apply();
    const uint64_t t1 = plat::now_ms();
    cinder_gateway_hooks_in(t1);
    vp_log("hooks: gateway hooks in (%d), %llu ms after Cinder started, %llu ms for this step", in,
           (unsigned long long)(t1 - g_started_ms), (unsigned long long)(t1 - t0));
    // Phoenix's REST client: the request side (rest_request's arguments, the future's path and
    // state fields, RequestOpts) is decoded or compared per build; response reads are guarded.
    cinder_hooks_begin("rest");
    http_install();
    { extern void rest_install(); rest_install(); }
    in = cinder_hooks_apply();
    vp_log("hooks: REST hooks in (%d), %llu ms after Cinder started, %llu ms for this step", in,
           (unsigned long long)(plat::now_ms() - g_started_ms), (unsigned long long)(plat::now_ms() - t1));
}

// A part of the start that fails doesn't keep the others from being done.
template <class F> static void start_step(const char* what, F&& run) {
    try { run(); }
    catch (const std::exception& e) { vp_log("start: %s: %s", what, cinder_error_kind(e).c_str()); }   // (never what(): it can have a path)
    catch (...) { vp_log("start: %s: failed", what); }
}

#ifndef __APPLE__
// What has to be in before Phoenix draws its first frame. Every system's early start calls this (early_hooks, session_hooks),
// and vp_main does when that didn't come to it: what is put in here is in on all of them. The themes are read later: until
// then these pass everything on as it is, but for the login picture. Once. Returns how many went in.
static int first_frame_hooks() {
    static bool done = false;
    if (done) return 0;
    done = true;
    int in = 0;
    cinder_hooks_begin("first frame");
    start_step("connecting screen", [] { loading_quotes_install(); });
    start_step("pictures", [] { asset_overrides_install(); });   // before Phoenix draws its icons
    start_step("login picture", [] { login_first_load(); });     // the themes' own, kept from the last start
    start_step("tray icon", [] { theme_icons_early(); });        // before Phoenix makes it
    start_step("first frame", [&] { in = cinder_hooks_apply(); });
    return in;
}
#endif

// Set when early_hooks (Windows) already loaded the map / started MinHook.
[[maybe_unused]] static bool g_map_loaded = false;
static bool g_mh_ready = false;
[[maybe_unused]] static void* g_text_colours[kRenderKinds] = {};   // the hooks that give a name in a text its colour, by kind
#ifdef _WIN32

static bool read_map(const std::wstring& path, std::string* json) {
    FILE* f = _wfopen(path.c_str(), L"rb");
    if (!f) return false;
    char buf[4096]; size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) json->append(buf, n);
    fclose(f);
    return true;
}

// Before the plugins start: the symbol map, MinHook, and the hooks that must be in before
// Phoenix's first frames (the connecting screen's tips). What it cannot do, vp_main does later.
static void early_hooks(HMODULE self, uint8_t* exe) {
    const uint64_t t0 = plat::now_ms();
    std::string json;
    if (!read_map(module_dir(self) + L"/vp-symbols.json", &json)) return;
    cinder_symbols_load(std::move(json), exe);
    cinder_broken_apply(g_dir);
    g_map_loaded = true;
    if (MH_STATUS st = MH_Initialize(); st != MH_OK && st != MH_ERROR_ALREADY_INITIALIZED) return;
    g_mh_ready = true;
    vp_log("vpcore: symbol map read and MinHook up in %llu ms (%llu ms after Cinder started)",
           (unsigned long long)(plat::now_ms() - t0), (unsigned long long)(plat::now_ms() - g_started_ms));
#if !defined(_M_ARM64)   // x64 hooks (see vp_main)
    gateway_hooks(exe);
    first_frame_hooks();
#endif
}
#endif

#ifndef _WIN32
// Asked once, before anything else runs: with a second answer Cinder could run in a folder it holds no lock for.
// (In a function: the constructor below runs before this file's own objects are made.)
static const std::filesystem::path& linux_data_dir() {
    static const std::filesystem::path dir = plat::data_dir();
    return dir;
}
#endif

#if !defined(_WIN32) && !defined(__APPLE__)
// Whether hooks may go in, with the hook library up. (The conditions are those for every hook, in vp_main.)
static bool hooks_allowed() {
    if (!g_map_early || !g_crash_off) return false;
    const MH_STATUS st = MH_Initialize();   // (already done: here, or by platform/linux/keys.cpp on Wayland)
    return g_mh_ready = st == MH_OK || st == MH_ERROR_ALREADY_INITIALIZED;
}

// Discord's "No Access" page (core/app_access.h): before Phoenix's main() runs, so before the first page is decided. Without
// it Discord's page stays, and the log and `cinder --status` (health.json, kind "access") say why.
static void app_access_open(const std::filesystem::path& dir) {
    std::error_code ec;
    const std::filesystem::path file = dir / "launcher.json";
    const bool there = std::filesystem::symlink_status(file, ec).type() != std::filesystem::file_type::not_found;   // (ec is set for that too)
    std::string text;
    app_access::Choice choice = app_access::Choice::unknown;
    if (!there || plat::read_file(file, text)) choice = app_access::choice(there ? &text : nullptr);
    auto stays = [](const char* why) {
        vp_log("access: Discord's \"No Access\" page stays as it is: %s", why);
        cinder_health("access", "app_access", false, why);
    };
    if (choice == app_access::Choice::leave) {
        vp_log("access: Discord's \"No Access\" page stays as it is, as the user chose");
        return;
    }
    if (choice == app_access::Choice::unknown) return stays("launcher.json can't be read, so Cinder doesn't know what you chose");
    if (!g_map_early) return stays("there is no symbol map");
    if (!g_crash_off) return stays("Discord's crash reports could not be turned off");   // (the rule for every change, vp_main)
    uint8_t* at = cinder_symbol_opt("app_access_answer");
    if (!at || !app_access::asks(at)) return stays("Cinder can't find the place on this version of Discord");
    if (!patch_code(at, app_access::kYes, sizeof app_access::kYes)) return stays("the system didn't let Cinder change it");
    vp_log("access: open: Discord lets this account in where it would show \"No Access\"");
    cinder_health("access", "app_access", true);
}

// What Discord's session passes through, both ways, before Phoenix's main() runs: from the library's last constructor, on
// Phoenix's own thread. On a thread of Cinder's this was a race: a READY that Phoenix read first was lost to the plugins
// until the next session, and an IDENTIFY sent first asked for less. Only what the hooks need to be right is read before
// them, all of it small (the settings, which plugins protect a presence; what is off for this Discord): a few
// milliseconds, in the log. JS isn't there yet: READY waits for it, and other events are kept (core/js.cpp).
// In a Discord that is opened again while the last one ends, this runs at the beginning of main() (linux_start_late below).
static bool g_start_late = false;
static void session_hooks(const std::filesystem::path& dir) {
    if (dir.empty()) return;
    g_dir = cinder_wide(dir.native());   // (the login picture of the last start is in it, and the first frame needs that)
    const uint64_t t0 = plat::now_ms();
    // One that fails (no thread to be had for the settings' backup) doesn't keep the others from being done: vp_main doesn't
    // do them again, and hooks mustn't go in without the list of those that are off.
    auto step = [](const char* what, auto&& run) { start_step(what, run); };
    cinder_js_expect();
    step("settings", [&] { cinder_settings_init(dir / "settings.json"); });
    step("message log", [&] { msglog_open(dir / "msglog.jsonl"); });
    extern void crashlog_install();
    crashlog_install();   // before the hooks: a crash in one leaves its trace
    vp_log("vpcore: crash log on");
    cinder_broken_apply(dir);   // (load_map_early read the map)
    step("access", [&] { app_access_open(dir); });
    if (!hooks_allowed()) return;
    bool in = false;
    int out = 0;
    step("incoming events", [&] { in = utf8_install(cinder_exe_lo()); });
    cinder_hooks_begin("session");
    step("outgoing events", [] { gateway_out_install(); });
    step("outgoing events", [&] { out = cinder_hooks_apply(); });
    const uint64_t t1 = plat::now_ms();
    cinder_gateway_hooks_in(t1);
    if (in && out == 2) vp_log("hooks: Discord's session is hooked before %s, in %llu ms", g_start_late ? "it goes on" : "its main() runs", (unsigned long long)(t1 - t0));
    else vp_log("hooks: Discord's session is NOT hooked as it should be (what it gets: %s, what it sends: %s; %llu ms): the lines above say why",
                in ? "yes" : "no", out == 2 ? "yes" : "no", (unsigned long long)(t1 - t0));
    // After those, in a batch of their own: whatever happens here, the session is hooked.
    const int first = first_frame_hooks();
    vp_log("hooks: %d for Discord's first frame in, %llu ms more", first, (unsigned long long)(plat::now_ms() - t1));
}
#endif

// The features whose installers put in several, once the hooks are written (core/features.h; the others say so where they
// are installed). needs: the functions they stand on, for the reason when one is off. all: without any one of them the
// feature is off; else `on` has looked at them.
static void feature_is(std::initializer_list<const char*> ids, bool on, std::initializer_list<const char*> needs, bool all = true) {
    cinder_feature_try(ids, [&] {
        for (const char* n : needs) {
            uint8_t* at = cinder_symbol_unchecked(n);
            if (all && at && cinder_hook_not_in(at)) on = false;
        }
        return on;
    });
}
static void record_features() {
    extern bool gateway_out_on();                                              // core/gateway_out.cpp
    extern bool cinder_rest_hooks_on(), cinder_rest_bodies_on(), cinder_url_rewrites_on();   // core/http.cpp
    extern bool message_author_names_on(), message_author_colors_on();         // ui/message_header.cpp
    extern bool nav_menus_has(const char*);                                    // ui/nav_menus.cpp
    extern bool ui_inject_site_on(const char*);                                // ui/ui_inject.cpp
#ifdef __linux__
    feature_is({"gateway.events", "gateway.rewrite"}, g_events_on, {"gateway_utf8_got", "gateway_utf8_ret_a", "gateway_utf8_ret_b"});
#else
    feature_is({"gateway.events", "gateway.rewrite"}, g_events_on, {"gateway_parse_a", "gateway_parse_b"});
#endif
    feature_is({"gateway.inject"}, gateway_can_inject(), {"gateway_decode_text", "gateway_on_message"});
    feature_is({"gateway.send"}, gateway_out_on(), {"ws_buffer_frame_a", "ws_buffer_frame_b"});
    feature_is({"http.response", "http.block"}, cinder_rest_hooks_on(), {"rest_future_poll", "rest_future_drop"});
    feature_is({"http.request", "message.send"}, cinder_rest_bodies_on(), {"rest_future_poll", "rest_future_drop", "rest_encode_body"});
    feature_is({"http.url"}, cinder_rest_hooks_on() && cinder_url_rewrites_on(), {"rest_future_poll", "rest_future_drop"});
    feature_is({"text.authorName"}, message_author_names_on(), {"header_author_name"});
    cinder_feature_try("message.authorColor", [] {
        const bool on = message_author_colors_on();
        if (!on) cinder_symbol_unchecked("header_author_name"), cinder_name_color_compared();
        return on;
    });
#ifdef __linux__
    feature_is({"color.user"}, inline_line_colours(), {"paint_line", "rich_text_glyph_runs"});   // (it needs both, core/inline_icons.cpp)
#else
    feature_is({"color.user"}, cinder_features::states()["color.voice"].state == "yes" || render_colours_on(g_text_colours),
               {"text_paint", "wrapped_line_paint", "shaped_line_paint", "shaped_line_paint_runs", "rich_text_glyph_runs"}, false);
#endif
    cinder_feature_try("image.paint", inline_pictures_on);
    feature_is({"slot.chatbar"}, ui_inject_site_on("chatbar"), {"ui_site_chatbar_gift"});
    feature_is({"slot.channelToolbar"}, ui_inject_site_on("channel_toolbar"), {"ui_site_channel_toolbar"});
    feature_is({"slot.serverList"}, ui_inject_site_on("rail_item"), {"ui_site_rail_item"});
    feature_is({"slot.memberList"}, ui_inject_site_on("member_list"), {"member_list_child_call"});
    feature_is({"slot.account"}, ui_inject_site_on("account_panel"), {"user_panels_child_call"});
    feature_is({"composer.text"}, ui_inject_can_write_draft(), {"ui_site_chatbar_gift", "entity_read_rich_text", "rich_text_set_text", "ui_update_entity", "entity_handle_clone", "entity_weak_drop"});
    feature_is({"loading.quotes"}, loading_quotes_active(), {"loading_tip_text"});
    feature_is({"assets"}, asset_overrides_active(), {"asset_embedded_get"});
#if defined(_WIN32) || defined(__linux__)
    for (const char* m : {"user", "channel", "guild", "role", "expression", "element"})
        cinder_feature_try((std::string("menu.") + m).c_str(), [&] { return nav_menus_has(m); });
    cinder_feature_try("profile.open", [] { return nav_menus_has("profile"); });
#endif
#ifdef __linux__
    extern bool cinder_keys_on(), cinder_link_hook_on();                       // platform/linux/os.cpp
    cinder_feature_try("keys", cinder_keys_on);
    cinder_feature_try("links.hook", cinder_link_hook_on);
#endif
}

static DWORD WINAPI vp_main(LPVOID self) {
#ifdef _WIN32
    g_started_ms = plat::now_ms();
    // %LOCALAPPDATA%\Cinder, or CINDER_DATA_DIR (plat::data_dir)
    if (std::wstring dir = plat::data_dir().wstring(); !dir.empty()) {
        g_dir = dir;
    }
    uint8_t* exe = (uint8_t*)GetModuleHandleW(nullptr);
    // Phoenix is single-instance: a second Discord.exe (some menu actions and links start one)
    // hands its arguments to the running client and exits. Only the first process gets Cinder.
    // Per app: PTB (DiscordPTB.exe) and canary run beside stable, each with its own Cinder.
    const wchar_t* const kCores[] = {L"Local\\CinderCore", L"Local\\CinderCore-ptb", L"Local\\CinderCore-canary"};
    int core = 0;
    {
        wchar_t path[MAX_PATH];
        DWORD n = GetModuleFileNameW(nullptr, path, MAX_PATH);
        std::wstring base = (n && n < MAX_PATH) ? std::wstring(path, n) : std::wstring();
        size_t slash = base.find_last_of(L"\\/");
        if (slash != std::wstring::npos) base = base.substr(slash + 1);
        if (_wcsicmp(base.c_str(), L"DiscordPTB.exe") == 0) core = 1;
        else if (_wcsicmp(base.c_str(), L"DiscordCanary.exe") == 0) core = 2;
    }
    HANDLE core_mutex = CreateMutexW(nullptr, FALSE, kCores[core]);
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        // Only the active process keeps the name alive: a helper that outlives it (after "Relaunch
        // Discord" ends it) must not make the next Discord.exe think Cinder already runs.
        if (core_mutex) CloseHandle(core_mutex);
        return 0;
    }
    if (!g_dir.empty()) {
        CinderLogUse use = core_mutex ? CinderLogUse::alone : CinderLogUse::unknown;   // the channels share one log
        for (int i = 0; i < 3; i++)
            if (i != core) use = cinder_log_look(use, kCores[i]);
        open_log(g_dir, use);
    }
#else
    // $XDG_DATA_HOME/cinder (~/.local/share/cinder), CINDER_DATA_DIR overrides (plat::data_dir).
    if (g_dir.empty()) g_dir = cinder_wide(linux_data_dir().native());   // (session_hooks has it already)
    uint8_t* exe = cinder_exe_lo();
#endif
    // Without its folder Cinder stays off: a path built on an empty one lands in the working directory
    // or at the root of the drive.
    if (g_dir.empty()) {
        vp_log("vpcore: no data folder, Discord runs without Cinder");
#ifdef _WIN32
        if (const std::wstring set = plat::data_dir_setting(); !set.empty())
            MessageBoxW(nullptr, (std::wstring(L"Cinder cannot use the folder that CINDER_DATA_DIR names:\n\n") + set +
                                  L"\n\nIt has to be the full path of a folder that Cinder can write to, and not a whole drive. Discord runs without Cinder.").c_str(),
                        L"Cinder", MB_OK | MB_ICONWARNING);
#elif defined(__linux__)
        // The log would be in that folder.
        const std::string why = plat::data_dir_problem();
        fprintf(stderr, "%s Discord runs without Cinder.\n", why.c_str());
        cinder_notify("Discord runs without Cinder", why, nullptr);
#endif
        return 0;
    }
    {
#ifdef _WIN32
        const std::filesystem::path dir(g_dir);
        cinder_settings_init(dir / "settings.json");
        msglog_open(dir / "msglog.jsonl");
        {
            // Before the first hook, so that a crash in one at start leaves its trace (one handler: microseconds).
            const uint64_t c0 = plat::now_ms();
            extern void crashlog_install();
            crashlog_install();
            vp_log("vpcore: crash log on in %llu ms", (unsigned long long)(plat::now_ms() - c0));
        }
        cinder_js_expect();   // a READY that comes before the plugins have started waits for them
        // The gateway hooks go in first, then the connecting screen's tip, while JS and the plugins
        // below still start: the tip shows the quotes saved last time (core/loading_quotes.cpp).
        early_hooks((HMODULE)self, exe);
#else
        const std::filesystem::path& dir = linux_data_dir();
#ifndef __APPLE__
        // The gateway hooks and Discord's requests first, as on Windows: what Discord sends (a login that isn't seen isn't
        // filtered) and what it receives, and what the first frame needs (session_hooks has them in already), then the rest. Every plugin is compiled
        // below, and a READY that came before the hook would be lost to them until the next session.
        if (hooks_allowed()) {
            gateway_hooks(exe);
            first_frame_hooks();
        }
#endif
#endif
        if (!cinder_js_init(dir / "userplugins")) vp_log("js: runtime failed to start, JS plugins off");
        { extern void cinder_import_vencord_file(const std::filesystem::path&); cinder_import_vencord_file(dir); }
    }
    settings_ui_start();   // own thread; Ctrl+Shift+F10 opens Cinder Settings
    vp_log("vpcore loaded: pid=%lu exe_base=%p", (unsigned long)GetCurrentProcessId(), (void*)exe);

#if !defined(_WIN32) && !defined(__APPLE__)
    // The constructor loaded the map and turned crash reports off before Phoenix's main() ran.
    if (!g_map_early) { vp_log("no symbol map beside libcinder.so"); return 0; }
    vp_log("cinder: crash reports %s", g_crash_off ? "off (gate patched)" : "NOT turned off");
    // A fault in a hooked function would be reported with Cinder in it: no hooks unless the
    // reporter is off (as on Windows and macOS).
    if (!g_crash_off) { vp_log("cinder: hooks off (crash reports could not be turned off)"); return 0; }
#else
    if (!g_map_loaded) {
        std::wstring map = module_dir((HMODULE)self) + L"/vp-symbols.json";
        std::string json;
        if (!read_map(map, &json)) { vp_log("no symbol map beside cindercore.dll"); return 0; }
        cinder_symbols_load(std::move(json), exe);
        cinder_broken_apply(g_dir);
    }
#endif
    if (!g_mh_ready) {
        MH_STATUS st = MH_Initialize();
        if (st != MH_OK && st != MH_ERROR_ALREADY_INITIALIZED) { vp_log("MH_Initialize failed"); return 0; }
    }
    vp_log("vpcore: Phoenix %s%s", *cinder_build() ? cinder_build() : "(unknown version)",
           cinder_is_baseline() ? "" : ", not the version Cinder was first written for: every part checks what it needs before it starts");
    if (*cinder_release()) vp_log("vpcore: Discord's release number is %s", cinder_release());
#if defined(_M_ARM64)
    // Windows on ARM64: every hook below is written for the x64 Rust ABI (results through a first
    // pointer argument where AArch64 Rust uses x8, x64 code stubs), so none starts until it is
    // ported (platform/mac/*_mac.cpp has the arm64 versions to start from). The symbol map is
    // loaded and the hook library is up; settings, the settings window and the crash log run.
    // JS plugins run: every native that reaches Phoenix waits for its part's install and answers
    // "not available" until then. Plugins' native.cpp (patches and helpers) stays off entirely.
    vp_log("vpcore: Windows ARM64: Phoenix hooks are not ported yet; settings, the settings window and JS plugins start");
    cinder_log_native_patches_skipped("not ported to Windows ARM64 yet");
    // Ported parts (platform/win_arm64): off unless CINDER_ARM64_HOOKS is passthru or on. One batch:
    // the other threads are listed and stopped once for all of their hooks.
    cinder_hooks_begin("arm64");
    { extern void gateway_arm64_install(); gateway_arm64_install(); }
    { extern void http_arm64_install(); http_arm64_install(); }
    { extern void rest_arm64_install(); rest_arm64_install(); }   // after http's: it needs its poll and drop
    { extern void settings_entry_arm64_install(); settings_entry_arm64_install(); }
    cinder_hooks_apply();
    cinder_js_start();
    return 0;
#endif
    gateway_hooks(exe);   // first (normally in already: above, and in early_hooks on Windows)
#ifndef __APPLE__
    first_frame_hooks();  // (the same)
#endif
    // Everything else in one batch (core/hook_batch.h), written before the plugins start.
    const uint64_t t_rest = plat::now_ms();
    cinder_hooks_begin("Cinder");
    // Parts whose offsets are found per build (cinder_field, or learned at run time) start on every
    // build; what still uses fixed ones checks for the baseline itself, further down.
    cinder_feature_try("menu.message", context_menu_install);
    // The settings entry decodes its offsets from the code it hooks; its native pages use only
    // GPUI builders found per build and fall back part by part (native_page_init).
    { extern void settings_entry_install(); extern bool settings_entry_on();
      cinder_feature_try("settings.pages", [] { settings_entry_install(); return settings_entry_on(); }); }
    if (const char* d = getenv("CINDER_DIAG"); d && *d == '1') {
        g_diag = true;
        cinder_gateway_diag(true);
        std::thread([] {
            for (;;) {
                Sleep(20000);
                vp_log("diag: on_message=%u parse_a=%u utf8_gateway_sites=%u from_utf8_calls=%llu", g_n_on_message.load(),
                       g_n_parse_a.load(), g_n_utf8_ab.load(), g_n_utf8_all.load());
                cinder_gateway_diag_report();
#ifdef __linux__
                { extern void cinder_http_diag_report(); cinder_http_diag_report(); }
#endif
            }
        }).detach();
    }
    { extern void links_install(); links_install(); }   // Linux: keeps discord:// links on the launcher
#ifdef __linux__
    { extern void autostart_install(); autostart_install(); }   // and Discord's start at login
#endif
    // Themes: the patcher takes the functions from what ManaTheme's setters call, and where a
    // ThemeDef has its id (theme_def_id); its table is at +0x60 on every build so far.
    theme_pages::install();   // first: a theme says on its card what this Discord can't show
    { extern bool themes_init(uint8_t*); cinder_feature_try("theme", [&] { return themes_init(exe); }); }
    theme_icons_install();   // a theme's taskbar, badge and tray icons
    theme_sounds_install();  // and its sounds
    theme_boost_install();   // and its boost character and boost row
    // Toasts (after themes: both hook theme_current, and themes checks its bytes first):
    // toast_show(target, app, &SmolStr, kind) and theme_current(app) are the same code on
    // 2.0.101321 and 2.0.101652; SmolStr::new is the patcher's dominant-copy pick.
    { extern bool toast_install(uint8_t*); cinder_feature_try("toast", [&] { return toast_install(exe); }); }
    // Message header: header_time_build keeps 20 arguments with the visible time String moved in as
    // argument 10, and the name producer takes (id, ArcInner*, len) on both builds (port_symbols
    // match, argument use compared). Both hooks check the values and turn themselves off otherwise.
    { extern bool message_header_install(); cinder_feature_try("text.messageHeader", message_header_install); }
    // DM rows: the render (dms.rs) reads its row struct at +0x48/+0x58/+0x78 and its view at
    // +0x198/+0x1b8/+0x1c8 on both builds; the hook checks the ids it reads.
    { extern bool dm_row_install(); cinder_feature_try("text.dmRow", dm_row_install); }
    // Member list rows: MemberRowProps has the same fields (+0x220..+0x2a5: name +0x240, user
    // +0x270, is_owner +0x29e) in all three builders on both builds; they take 5-6 arguments.
    { extern bool member_row_install(); cinder_feature_try("text.memberRow", member_row_install); }
    { extern bool member_row_colors_on(); cinder_feature_try("color.memberRow", member_row_colors_on); }
    // Voice name colours: the voice user row still takes 9 arguments with the user id at
    // *(a5 + 0x48), and its name leaf is still (out, in, env) styling a 0x88-byte Div.
    { extern bool role_colors_install(); cinder_feature_try("color.voice", role_colors_install); }
    // Channel list names: the text row builder takes 7 arguments on both builds; its item's
    // name and id offsets are read per build (fields channel_item_name/channel_item_id).
    { extern bool channel_list_install(); cinder_feature_try("text.channelRow", channel_list_install); }
    // Opened spoilers: only on the builds it lists itself.
    { extern bool spoilers_install(); cinder_feature_try("spoilers.reveal", spoilers_install); }
    // Clicks on channel rows: only on the builds it lists itself.
    { extern bool channel_click_install(); cinder_feature_try("channel.click", channel_click_install); }
    // Slash commands: submit_classify is the same 0x71-byte function on both builds (out, client,
    // channel, text, len) and its send-path caller handles the outcome the same way.
    { extern bool composer_install(); cinder_feature_try({"commands", "composer.refuse", "message.cancel"}, composer_install); }
    // A picked sticker, sent or put in the message box: only on the builds it lists itself.
    { extern bool composer_sticker_install(); cinder_feature_try("composer.stickerToDraft", composer_sticker_install); }
    // Notices: shown_notice get/set/clear and String::clone are unchanged on 2.0.101652, and
    // MessageNotice keeps its layout (second button +0x58, handler +0x70/+0x78, colour +0x90).
    // The renderer's get return address is a per-build symbol.
    { extern bool notice_install(uint8_t*); cinder_feature_try("notice", [&] { return notice_install(exe); }); }
    // Paint-time hooks: text_paint, the shaped/wrapped line paints, rich_text_glyph_runs and
    // Window::paint_svg are gpui functions, identical on 2.0.101321 and 2.0.101652 but for
    // register allocation (same struct offsets; the patcher checks the 0x38/0x5c strides).
#ifndef __linux__   // Linux has none of them as functions of their own: paint_line, below
    {
        // Paint-time recolor (Vencord look). Message bodies go through WrappedLine::paint; the
        // other two cover plain text blocks and single shaped lines.
        const char* names[5] = {"text_paint", "wrapped_line_paint", "shaped_line_paint", "shaped_line_paint_runs",
                                "rich_text_glyph_runs"};
        bool body = false;
        for (int k = 0; k < 5; k++) {
            uint8_t* at = cinder_symbol(names[k]);
            if (!at) continue;
            bool ok = render_install(k, names[k], at);
            if (ok) g_text_colours[k] = at;
            if (k == 1) body = ok;
        }
        if (body) msglog_set_styled(true);   // Vencord look from here on
        else vp_log("render: message body paint hook missing, MessageLogger stays text-only");
    }
#endif
    { extern bool inline_icons_init(uint8_t*); inline_icons_init(exe); }
    theme_home_install();    // a theme's picture on the Home button, drawn as inline_icons.cpp draws pictures
#ifdef __linux__
    // The recolour runs where every line is painted (core/inline_icons.cpp's paint_line hook).
    { extern bool inline_line_colours(); if (inline_line_colours()) msglog_set_styled(true);
      else vp_log("render: message body paint hook missing, MessageLogger stays text-only"); }
#endif
    // Styled display names paint their glyphs in a canvas while their effect runs (a hovered DM
    // row), past text_paint: their icons are drawn from the canvas's glyphs (ui/display_name.cpp).
    // Painter and glyph loop found per build by the patcher; without them the feature stays off.
    { extern bool display_name_install(); display_name_install(); }
    // Message clicks: handlers and the row's message id found per build (patcher, fields); where
    // Phoenix inlines gpui's listener push, Cinder pushes with Phoenix's allocator.
    { extern bool click_actions_install(); cinder_feature_try({"message.click", "slot.message"}, click_actions_install); }
#ifdef _WIN32
    { extern void msglog_keep_own_install(); msglog_keep_own_install(); }   // plugins/messageLogger/native.cpp
    { extern bool message_popover_install(); cinder_feature_try("slot.messagePopover", message_popover_install); }
#endif
    // Modals: the hooks are confirmed in Phoenix's hook table and the lookup, options vtable and
    // FieldState backing entity are found per build (patcher); App's entity slots are checked by
    // shape before use and replaced by the handle Phoenix's own lookup resolves.
    { extern bool modal_install(); cinder_feature_try("modal", modal_install); }
    // Plugin element sites (chat bar, server list, account panel, typing row) and DraftStore: every
    // function comes from the symbol map and every struct offset from its fields (or the baseline),
    // each part turning itself off when one is missing.
#ifdef _WIN32
    // Plugin elements need only the Div builders: start them where the settings entry did not
    // (2.0.101989 has no settings_set_page; native_page_init does nothing the second time).
    { extern bool native_page_init(uint8_t*); native_page_init(exe); }
#endif
    { extern bool ui_inject_install(uint8_t*); ui_inject_install(exe); }
#ifdef _WIN32
    { extern void page_title_install(); page_title_install(); }   // Friends, forums and pages without a chat, too
#endif
#ifdef __linux__
    { extern void open_channel_install(); open_channel_install(); }   // forums and pages without a chat, too
    { extern void a11y_text_install(); a11y_text_install(); }   // screen readers get texts without Cinder's marks
#endif
#if defined(_WIN32) || defined(__linux__)
    { extern void rail_heights_install(); rail_heights_install(); }   // room for plugins' parts in the server list
    // Plugin items in the user, channel, group DM and server menus: every function from the symbol
    // map, and off the baseline only on items whose layout Cinder proved (ui/nav_menus.cpp). Linux
    // is never the baseline, so there every item is read back before it is used.
    { extern bool nav_menus_install(); nav_menus_install(); }
#endif
    cinder_hooks_apply();
    record_features();
    vp_log("hooks: Cinder's own hooks looked up and in after %llu ms", (unsigned long long)(plat::now_ms() - t_rest));
    cinder_hooks_begin("plugins");   // the plugins' own native hooks at start; later ones go in at once
#if !defined(_WIN32) && !defined(__linux__)
    // Past the baseline these are proved on Windows and Linux only (above).
    { extern bool nav_menus_install(); if (cinder_offsets_checked("plugin items in Phoenix's own menus")) nav_menus_install(); }
#endif
    // JS plugins start on every build: what they reach natively is gated part by part (REST, inject,
    // toasts, drafts and native helpers answer "not available" until their part is installed). So do the
    // plugins' native sides that are portable (core/plugins.h), which all of Cinder's own are; each checks
    // its plugin's switch. One that isn't waits for the baseline build, and only then is there something to report.
    const bool baseline = cinder_is_baseline();
    if (baseline)
        for (const PluginDef& p : cinder_plugins())
            if (p.start) p.start();   // registers the plugin's patches; each checks its own enabled flag
    cinder_user_native_start();
    if (const std::string waiting = cinder_install_native_patches(!baseline); !waiting.empty())
        cinder_health("offsets", ("native plugin hooks: " + waiting).c_str(), false, std::string("struct offsets checked on ") + kCinderBaseline + " only");
    cinder_hooks_apply();
    cinder_js_start();
#ifdef CINDER_PROBES
    if (!g_dir.empty()) probes_install(g_dir + L"/probes.txt", exe);
#endif
    return 0;
}

// Cinder's start reads what people write: settings, themes, plugins. Whatever is in there, Discord goes on.
static DWORD WINAPI vp_start(LPVOID self) {
    if (!cinder_no_throw("vpcore: the start", [&] { vp_main(self); })) cinder_js_not_started();
    return 0;
}

extern "C" __declspec(dllexport) int vp_init() { return 1; }

#ifdef _WIN32
BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(h);
        // "Relaunch Discord" (ui/native_page.cpp) started this process and is quitting: wait for it
        // to be gone before Phoenix's own single-instance check (and Cinder's) runs, or this one
        // would hand its arguments to the old one and exit. Before Discord.exe's entry point, so
        // nothing else runs yet; the variable is not passed on to the processes Phoenix starts.
        wchar_t wait[16];
        DWORD n = GetEnvironmentVariableW(L"CINDER_RELAUNCH_WAIT", wait, 16);
        if (n > 0 && n < 16) {
            SetEnvironmentVariableW(L"CINDER_RELAUNCH_WAIT", nullptr);
            if (HANDLE old = OpenProcess(SYNCHRONIZE, FALSE, wcstoul(wait, nullptr, 10))) {
                WaitForSingleObject(old, 15000);
                CloseHandle(old);
            }
        }
        HANDLE t = CreateThread(nullptr, 0, vp_start, h, 0, nullptr);  // never work under the loader lock
        if (t) CloseHandle(t);
    }
    return TRUE;
}
#else
// cinder_linux_init below runs before the globals of every file linked after this one are constructed. vp_main must not
// start there: on a thread of its own it raced them, and when it won, Discord crashed at start (msglog_open filled a path
// that didn't exist yet), or an initialiser could reset what it had just loaded. platform/linux/init_last.cpp starts it,
// after session_hooks.
static bool g_start_main = false;   // constant-initialised

void cinder_linux_start_main() {
    if (!g_start_main) return;
    g_start_main = false;
    g_started_ms = plat::now_ms();
    try { session_hooks(linux_data_dir()); }   // (an exception that leaves a constructor ends Discord before it began)
    catch (...) { vp_log("hooks: Discord's session couldn't be hooked at once, Cinder's thread goes on with it"); }
    HANDLE t = CreateThread(nullptr, 0, vp_start, nullptr, 0, nullptr);
    if (t) CloseHandle(t);
    else {
        vp_log("cinder: its thread could not be started; Discord runs without Cinder");
        cinder_js_start();   // JS that was never set up: a READY doesn't wait for it, and no event is kept
    }
    // The log's thread too, for the same reason. After the other one: test/init_last_test.sh holds the first thread made.
    if (g_log) log_q().start();
}

// What only the Discord that stays gets. cinder_linux_start_main does the rest.
static void linux_start() {
    // (absent in an older map: a stopped panic of Phoenix's then leaves its memory behind)
    if (uint8_t* fn = cinder_symbol_opt("rust_panic_cleanup")) cinder_panic_cleanup(fn, cinder_exe_base(), cinder_exe_end());
    { extern void linux_keys_install(); linux_keys_install(); }   // before Phoenix makes its keyboard
    g_start_main = true;
}

// Another Cinder held the lock when this Discord started, but Discord found itself to be the only one (platform/linux/first.cpp):
// the other one is ending. It still writes its last changes, so this one waits until it is gone, usually less than half a
// second. (Its last steps have 10 seconds at most, platform/linux/exit.cpp.) Or it is a Discord with a folder of its own
// that uses the same Cinder: that one goes on, and this one stays without Cinder, as nothing here is made for two.
static void linux_start_late() {
    const std::filesystem::path& dir = linux_data_dir();
    const uint64_t t0 = plat::now_ms();
    CinderLock lock;
    int unknown = 0;
    while ((lock = cinder_take_lock(dir / "core.lock")) == CinderLock::others && plat::now_ms() - t0 < 12000) {
        const CinderHolder holder = cinder_lock_holder((dir / "core.lock").c_str());
        // Not known once: it may have ended between the two looks. Still not known while the lock stays taken: nobody waits
        // for a program that may go on for hours.
        unknown = holder == CinderHolder::unknown ? unknown + 1 : 0;
        if (holder == CinderHolder::runs || unknown == 5) {
            fprintf(stderr, "Discord runs without Cinder: another Discord has it\n");
            return;
        }
        usleep(5000);
    }
    if (lock == CinderLock::others) {   // (no log: the other one has it)
        const std::string why = "The last Discord hasn't ended yet. Quit Discord, wait a moment and open it again.";
        fprintf(stderr, "Discord runs without Cinder: %s\n", why.c_str());
        cinder_notify("Discord runs without Cinder", why, nullptr);
        return;
    }
    open_log(cinder_wide(dir.native()), lock == CinderLock::mine ? CinderLogUse::alone : CinderLogUse::unknown);
    vp_log("start: the last Discord was still ending, waited %llu ms for it", (unsigned long long)(plat::now_ms() - t0));
    for (const char* kept = g_before_log; *kept; kept += strlen(kept) + 1) vp_log("%s", kept);
    g_start_late = true;
    linux_start();
    cinder_linux_start_main();
}

// Preloaded into every process started from Phoenix's environment too (its crash handler,
// media helpers, xdg-open for links): only Phoenix itself, the program the launcher named in
// CINDER_TARGET, gets the runtime, and LD_PRELOAD is taken out of the environment so the
// processes Phoenix starts never load it.
__attribute__((constructor)) static void cinder_linux_init() {
    const char* target = getenv("CINDER_TARGET");
    char exe[4096] = {};
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    bool ours = target && *target && n > 0 && strcmp(exe, target) == 0;
    // Children (helpers, the crash reporter, xdg-open) must not load Cinder: drop our entry from
    // LD_PRELOAD but keep anyone else's (entries are separated by ':' or spaces). A runtime built
    // with CINDER_SANITIZE=address also drops the libasan the launcher put first for it (linux.py
    // write_preload): the children are not instrumented, and LeakSanitizer would change their exit
    // codes.
#if defined(__SANITIZE_ADDRESS__)
    const bool asan = true;
#else
    const bool asan = false;
#endif
    if (const char* pre = getenv("LD_PRELOAD"); pre && strstr(pre, "libcinder")) {
        std::string kept, item;
        for (const char* p = pre;; ++p) {
            if (*p && *p != ':' && *p != ' ') { item += *p; continue; }
            bool drop = item.find("libcinder") != std::string::npos || (asan && item.find("/libasan.so") != std::string::npos);
            if (!item.empty() && !drop) kept += (kept.empty() ? "" : ":") + item;
            item.clear();
            if (!*p) break;
        }
        if (kept.empty()) unsetenv("LD_PRELOAD");
        else setenv("LD_PRELOAD", kept.c_str(), 1);
    }
    unsetenv("CINDER_TARGET");
    if (!ours) return;
    cinder_safe_mode_begin();
    bool second = false;
    if (const std::filesystem::path& dir = linux_data_dir(); !dir.empty()) {
        // Single instance, as on Windows. Without the lock nobody knows whether this one is alone: Cinder runs, but the log
        // is left as it is.
        const CinderLock lock = cinder_take_lock(dir / "core.lock");
        second = lock == CinderLock::others;
        if (!second) open_log(cinder_wide(dir.native()), lock == CinderLock::mine ? CinderLogUse::alone : CinderLogUse::unknown);
    }
    g_keep_lines = second;
    load_map_early();   // for the second one too: it turns Phoenix's crash reports off
    g_keep_lines = false;
    cinder_fault_handler_install();
    if (second) cinder_when_discord_is_first(linux_start_late);
    else linux_start();
}
#endif
