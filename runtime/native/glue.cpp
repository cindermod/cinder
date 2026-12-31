// Compiled into every user plugin with C++ (native/api.h): Cinder's headers, over the table of plain C functions. A function of
// Cinder's that isn't here isn't offered to plugins: the build then says so (core/user_native.h).
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <exception>
#include <string>
#include <vector>
#include "core/features.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "native/api.h"

static const CinderNativeApi* g_api = nullptr;   // set before anything of the plugin's runs, but not while its statics are made
static void take(void* to, const char* text, size_t size) { ((std::string*)to)->assign(text, size); }
static std::vector<const NativePatch*>& patches() { static std::vector<const NativePatch*> v; return v; }
static std::vector<const NativeHelper*>& helpers() { static std::vector<const NativeHelper*> v; return v; }

NativePatch::NativePatch(const char* p, NativeInstallFn i, bool portable, const char* feature)
    : plugin(p), install(std::move(i)), portable(portable), feature(feature) { patches().push_back(this); }
NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool portable)
    : plugin(p), name(n), fn(std::move(f)), portable(portable) { helpers().push_back(this); }

void vp_log(const char* fmt, ...) {
    if (!g_api) return;
    char line[2048];
    va_list a;
    va_start(a, fmt);
    vsnprintf(line, sizeof line, fmt, a);
    va_end(a);
    g_api->log(line);
}

uint8_t* cinder_symbol(const char* name) { return g_api ? g_api->symbol(name, 0) : nullptr; }
uint8_t* cinder_symbol_opt(const char* name) { return g_api ? g_api->symbol(name, 1) : nullptr; }
uint8_t* cinder_symbol_unchecked(const char* name) { return g_api ? g_api->symbol(name, 2) : nullptr; }
std::string cinder_symbol_head(const char* name) { std::string s; if (g_api) g_api->symbol_head(name, take, &s); return s; }
uint8_t* cinder_exe_base() { return g_api ? g_api->exe(0) : nullptr; }
uint8_t* cinder_exe_end() { return g_api ? g_api->exe(1) : nullptr; }
const char* cinder_build() { return g_api ? g_api->build(0) : ""; }
const char* cinder_release() { return g_api ? g_api->build(1) : ""; }
bool cinder_is_baseline() { return g_api && g_api->is_baseline(); }
bool cinder_offsets_checked(const char* what) { return g_api && g_api->offsets_checked(what); }
int64_t cinder_field(const char* name, int64_t baseline) { return g_api ? g_api->field(name, baseline, 0) : kNoField; }
int64_t cinder_field_opt(const char* name, int64_t absent) { return g_api ? g_api->field(name, absent, 1) : absent; }

bool cinder_hook(const char* name, void* detour, void** orig) { return g_api && g_api->hook(name, detour, orig); }
MH_STATUS cinder_enable_hook(void* target, const char* name) { return g_api ? (MH_STATUS)g_api->enable_hook(target, name) : MH_ERROR_NOT_INITIALIZED; }
void cinder_hooks_unit_begin() { if (g_api) g_api->hook_unit(0); }
void cinder_hooks_unit_end() { if (g_api) g_api->hook_unit(1); }
void cinder_hooks_unit_fail() { if (g_api) g_api->hook_unit(2); }
void cinder_hooks_when_out(void* target, void (*fn)()) { if (g_api) g_api->hook_when_out(target, fn); }
void* make_prehook_stub(void* cb, uintptr_t ctx, void** slot) { return g_api ? g_api->prehook(cb, ctx, slot) : nullptr; }
void* make_return_stub(void* cb, void* ret, void** slot) { return g_api ? g_api->return_stub(cb, ret, slot) : nullptr; }
static MH_STATUS minhook(int what, void* target, void* detour = nullptr, void** orig = nullptr) {
    return g_api ? (MH_STATUS)g_api->minhook(what, target, detour, orig) : MH_ERROR_NOT_INITIALIZED;
}
#ifndef WINAPI
#define WINAPI
#endif
extern "C" {
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { return minhook(0, target, detour, orig); }
MH_STATUS WINAPI MH_EnableHook(LPVOID target) { return minhook(1, target); }
MH_STATUS WINAPI MH_DisableHook(LPVOID target) { return minhook(2, target); }
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { return minhook(3, target); }
const char* WINAPI MH_StatusToString(MH_STATUS status) {
    static thread_local char text[16];
    snprintf(text, sizeof text, "error %d", (int)status);
    return status == MH_OK ? "MH_OK" : text;
}
}

bool cinder_plugin_enabled(const char* plugin, bool def) { return g_api ? g_api->plugin_enabled(plugin, def) != 0 : def; }
static nlohmann::json setting(const char* plugin, const char* key, bool raw) {
    std::string s;
    if (g_api) g_api->setting(plugin, key, raw, take, &s);
    return s.empty() ? nlohmann::json() : nlohmann::json::parse(s, nullptr, false);
}
nlohmann::json cinder_setting(const char* plugin, const char* key) { return setting(plugin, key, false); }
nlohmann::json cinder_setting_raw(const char* plugin, const char* key) { return setting(plugin, key, true); }
nlohmann::json cinder_plugin_settings(const char* plugin) { return setting(plugin, nullptr, true); }
bool cinder_setting_bool(const char* plugin, const char* key, bool def) {
    const nlohmann::json v = setting(plugin, key, false);
    return v.is_boolean() ? v.get<bool>() : def;
}
bool cinder_setting_set(const char* plugin, const char* key, const nlohmann::json& value) {
    return g_api && g_api->setting_set(plugin, key, value.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace).c_str());
}
unsigned cinder_settings_generation() { return g_api ? g_api->settings_generation() : 0; }

static constexpr int kFilters = 4;
static SmolStrFilter g_filters[kFilters];
template <int I> static int filter(const char* text, size_t size, CinderPut put, void* to) {
    std::string other;
    try { if (!g_filters[I](text, size, other)) return 0; } catch (...) { return 0; }
    put(to, other.data(), other.size());
    return 1;
}
bool cinder_smolstr_filter(SmolStrFilter fn) {
    static int count = 0;
    static const CinderSmolStr c[kFilters] = {filter<0>, filter<1>, filter<2>, filter<3>};
    if (!g_api || count == kFilters) return false;
    g_filters[count] = fn;
    return g_api->smolstr_filter(c[count++]) != 0;
}
bool cinder_smolstr_make(void* out, const char* text, size_t size) { return g_api && out && g_api->smolstr_make(out, text, size); }
bool cinder_smolstr_can_make() { return g_api && g_api->smolstr_make(nullptr, "", 0); }
void cinder_smolstr_drop(void* s) { if (g_api) g_api->smolstr_drop(s); }

// (declared where they are used, as in Cinder's own plugins)
void* native_alloc(size_t size, size_t align) { return g_api ? g_api->alloc(size, align) : nullptr; }
void native_page_request_redraw() { if (g_api) g_api->redraw(); }
int cinder_clock_hours() { return g_api ? g_api->clock_hours() : 0; }
bool cinder_js_message_reply_name(uint64_t answered, uint64_t author, uint64_t reply, const std::string& name, std::string& out) {
    return g_api && g_api->reply_name(answered, author, reply, name.data(), name.size(), take, &out);
}

#ifdef __linux__
// Cinder's own functions, by name: a fault inside SEH_TRY has to end in the one handler there is.
template <class F> static F* system_fn(F*, const char* name) { return (F*)g_api->system(name); }
#define CINDER_SYSTEM(name) (*system_fn(&name, #name))
CinderFaultGuard::CinderFaultGuard() { ((void (*)(CinderFaultGuard*))g_api->system("guard"))(this); }
CinderFaultGuard::~CinderFaultGuard() { ((void (*)(CinderFaultGuard*))g_api->system("~guard"))(this); }
void CinderFaultGuard::caught() noexcept { ((void (*)(CinderFaultGuard*))g_api->system("caught"))(this); }
void CinderFaultGuard::stopped() noexcept { ((void (*)(CinderFaultGuard*))g_api->system("stopped"))(this); }
void cinder_exception_stopped(const void* where) noexcept { CINDER_SYSTEM(cinder_exception_stopped)(where); }
DWORD GetExceptionCode() { return CINDER_SYSTEM(GetExceptionCode)(); }
void AcquireSRWLockShared(SRWLOCK* l) { CINDER_SYSTEM(AcquireSRWLockShared)(l); }
void ReleaseSRWLockShared(SRWLOCK* l) { CINDER_SYSTEM(ReleaseSRWLockShared)(l); }
void AcquireSRWLockExclusive(SRWLOCK* l) { CINDER_SYSTEM(AcquireSRWLockExclusive)(l); }
void ReleaseSRWLockExclusive(SRWLOCK* l) { CINDER_SYSTEM(ReleaseSRWLockExclusive)(l); }
HANDLE CreateThread(void* a, size_t stack, LPTHREAD_START_ROUTINE fn, LPVOID arg, DWORD flags, DWORD* id) { return CINDER_SYSTEM(CreateThread)(a, stack, fn, arg, flags, id); }
HANDLE CreateEventW(void* a, BOOL manual, BOOL initial, LPCWSTR name) { return CINDER_SYSTEM(CreateEventW)(a, manual, initial, name); }
BOOL SetEvent(HANDLE h) { return CINDER_SYSTEM(SetEvent)(h); }
BOOL ResetEvent(HANDLE h) { return CINDER_SYSTEM(ResetEvent)(h); }
DWORD WaitForSingleObject(HANDLE h, DWORD ms) { return CINDER_SYSTEM(WaitForSingleObject)(h, ms); }
BOOL CloseHandle(HANDLE h) { return CINDER_SYSTEM(CloseHandle)(h); }
void Sleep(DWORD ms) { CINDER_SYSTEM(Sleep)(ms); }
ULONGLONG GetTickCount64() { return CINDER_SYSTEM(GetTickCount64)(); }
DWORD GetCurrentThreadId() { return CINDER_SYSTEM(GetCurrentThreadId)(); }
DWORD GetCurrentProcessId() { return CINDER_SYSTEM(GetCurrentProcessId)(); }
#endif

extern "C" CINDER_NATIVE_EXPORT int cinder_plugin_load(const CinderNativeApi* api, const CinderNativeParts* parts) {
    if (!api || api->version != CINDER_NATIVE_API || api->size != sizeof(CinderNativeApi)) return 0;
    g_api = api;
    for (size_t i = 0; i < patches().size(); i++)
        if (const NativePatch* p = patches()[i]; p->install) parts->patch(parts->to, (int)i, p->plugin, p->portable, p->feature);
    for (size_t i = 0; i < helpers().size(); i++)
        if (const NativeHelper* h = helpers()[i]; h->fn) parts->helper(parts->to, (int)i, h->plugin, h->name, h->portable);
    return CINDER_NATIVE_API;
}
extern "C" CINDER_NATIVE_EXPORT int cinder_plugin_patch(int i) {
    using namespace cinder_features;
    Attempt a;   // (this library's own: Cinder keeps the hooks and the symbols that are missing, and is told the rest)
    attempt() = &a;
    int fine = 1;
    try { patches().at((size_t)i)->install(); } catch (...) { fine = 0; }
    attempt() = nullptr;
    if (a.said >= 0) g_api->feature(0, a.said);
    if (a.none) g_api->feature(1, 1);
    return fine;
}
extern "C" CINDER_NATIVE_EXPORT int cinder_plugin_helper(int i, const char* args, CinderPut put, void* to) {
    std::string s;
    int fine = 1;
    try {
        s = helpers().at((size_t)i)->fn(nlohmann::json::parse(args)).dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
    } catch (const std::exception& e) { fine = 0; s = e.what(); } catch (...) { fine = 0; s = "it failed"; }
    put(to, s.data(), s.size());
    return fine;
}
