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
#include <unordered_map>
#include "MinHook.h"
#include "msglog.h"

static FILE* g_log = nullptr;
static std::mutex g_log_mu;

static void vp_log(const char* fmt, ...) {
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

// --- gateway_peek: fn(out, ptr, len) over the raw JSON of each inbound gateway message
using gateway_peek_t = void(__fastcall*)(void* out, const uint8_t* ptr, size_t len);
static gateway_peek_t g_gateway_peek_orig = nullptr;
static std::unordered_map<std::string, unsigned> g_event_counts;
static std::mutex g_events_mu;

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

static void on_gateway_message(const uint8_t* ptr, size_t len) {
    std::string name = event_name(ptr, len);
    msglog_on_event(name, ptr, len);
    unsigned n;
    { std::lock_guard<std::mutex> lk(g_events_mu); n = ++g_event_counts[name]; }
    if (n <= 3 || (n & (n - 1)) == 0)  // first few, then powers of two
        vp_log("gateway: %s #%u (%zu bytes)", name.c_str(), n, len);
}

// SEH wrapper kept free of C++ objects (C2712); a fault in our code must never take Phoenix down.
static void on_gateway_message_safe(const uint8_t* ptr, size_t len) {
    __try { on_gateway_message(ptr, len); } __except (EXCEPTION_EXECUTE_HANDLER) {}
}

static void __fastcall gateway_peek_hook(void* out, const uint8_t* ptr, size_t len) {
    on_gateway_message_safe(ptr, len);
    g_gateway_peek_orig(out, ptr, len);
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
        g_log = _wfsopen((dir + L"\\vpcore.log").c_str(), L"a", _SH_DENYNO);
        msglog_open(dir + L"\\msglog.jsonl");
    }
    uint8_t* exe = (uint8_t*)GetModuleHandleW(nullptr);
    vp_log("vpcore loaded: pid=%lu exe_base=%p", GetCurrentProcessId(), (void*)exe);

    std::wstring map = module_dir((HMODULE)self) + L"\\vp-symbols.json";
    FILE* f = _wfopen(map.c_str(), L"rb");
    if (!f) { vp_log("no symbol map at %ls", map.c_str()); return 0; }
    std::string json; char buf[4096]; size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) json.append(buf, n);
    fclose(f);

    if (MH_Initialize() != MH_OK) { vp_log("MH_Initialize failed"); return 0; }
    install(json, exe, "gateway_peek", (void*)&gateway_peek_hook, (void**)&g_gateway_peek_orig);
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
