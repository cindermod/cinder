// The table that user plugins with C++ work over (native/api.h): Cinder's functions, as plain C.
#include "core/plugin_api.h"

#include <windows.h>
#include <MinHook.h>
#include <atomic>
#include <cstring>
#include <mutex>
#include <string>

#include "core/features.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/no_throw.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"

void* native_alloc(size_t size, size_t align);   // ui/native_page.cpp
void native_page_request_redraw();
int cinder_clock_hours();
bool cinder_js_message_reply_name(uint64_t answered_id, uint64_t author_id, uint64_t reply_id, const std::string& name, std::string& out);   // core/js.cpp

namespace {

template <class T, class F> T guarded(T otherwise, F fn) {
    cinder_no_throw("a plugin's own C++", [&] { otherwise = fn(); });
    return otherwise;
}
void give(CinderPut put, void* to, const std::string& s) { put(to, s.data(), s.size()); }

void log(const char* line) { vp_log("%s", line ? line : ""); }
uint8_t* symbol(const char* name, int kind) {
    return guarded<uint8_t*>(nullptr, [&] { return kind == 0 ? cinder_symbol(name) : kind == 1 ? cinder_symbol_opt(name) : cinder_symbol_unchecked(name); });
}
void symbol_head(const char* name, CinderPut put, void* to) { guarded(0, [&] { give(put, to, cinder_symbol_head(name)); return 0; }); }
uint8_t* exe(int end) { return end ? cinder_exe_end() : cinder_exe_base(); }
int hook(const char* name, void* detour, void** orig) { return guarded(0, [&] { return (int)cinder_hook(name, detour, orig); }); }
int enable_hook(void* target, const char* name) { return guarded((int)MH_UNKNOWN, [&] { return (int)cinder_enable_hook(target, name); }); }
void hook_unit(int what) { guarded(0, [&] { what == 0 ? cinder_hooks_unit_begin() : what == 1 ? cinder_hooks_unit_end() : cinder_hooks_unit_fail(); return 0; }); }
void hook_when_out(void* target, void (*fn)()) { guarded(0, [&] { cinder_hooks_when_out(target, fn); return 0; }); }
int hook_not_in(void* target) { return guarded(0, [&] { return (int)cinder_hook_not_in(target); }); }
int minhook(int what, void* target, void* detour, void** orig) {
    return what == 0 ? MH_CreateHook(target, detour, orig) : what == 1 ? MH_EnableHook(target) : what == 2 ? MH_DisableHook(target) : MH_RemoveHook(target);
}
void* prehook(void* cb, uintptr_t ctx, void** trampoline) { return guarded<void*>(nullptr, [&] { return make_prehook_stub(cb, ctx, trampoline); }); }
void* return_stub(void* cb, void* ret, void** trampoline) { return guarded<void*>(nullptr, [&] { return make_return_stub(cb, ret, trampoline); }); }
int64_t field(const char* name, int64_t other, int optional) {
    return guarded(optional ? other : kNoField, [&] { return optional ? cinder_field_opt(name, other) : cinder_field(name, other); });
}
const char* build(int release) { return release ? cinder_release() : cinder_build(); }
int is_baseline() { return cinder_is_baseline(); }
int offsets_checked(const char* what) { return guarded(0, [&] { return (int)cinder_offsets_checked(what); }); }
int plugin_enabled(const char* plugin, int def) { return guarded(0, [&] { return (int)cinder_plugin_enabled(plugin, def != 0); }); }
void setting(const char* plugin, const char* key, int raw, CinderPut put, void* to) {
    guarded(0, [&] {
        const nlohmann::json v = !key ? cinder_plugin_settings(plugin) : raw ? cinder_setting_raw(plugin, key) : cinder_setting(plugin, key);
        give(put, to, v.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace));
        return 0;
    });
}
int setting_set(const char* plugin, const char* key, const char* text) {
    return guarded(0, [&] {
        const nlohmann::json v = nlohmann::json::parse(text, nullptr, false);
        return (int)(!v.is_discarded() && cinder_setting_set(plugin, key, v));
    });
}
unsigned settings_generation() { return cinder_settings_generation(); }
void feature(int what, int value) { what == 0 ? cinder_feature_says(value != 0) : cinder_feature_none(); }

// core/smolstr.h's filters have no argument to tell them apart, so each place has a function of its own.
constexpr int kFilters = 8;
CinderSmolStr g_filters[kFilters];
template <int I> bool filter(const char* text, size_t size, std::string& other) {
    return g_filters[I](text, size, [](void* to, const char* s, size_t n) { guarded(0, [&] { ((std::string*)to)->assign(s, n); return 0; }); }, &other) != 0;
}
int smolstr_filter(CinderSmolStr fn) {
    return guarded(0, [&] {
        static std::mutex mu;
        static int count = 0;
        static const SmolStrFilter places[kFilters] = {filter<0>, filter<1>, filter<2>, filter<3>, filter<4>, filter<5>, filter<6>, filter<7>};
        std::lock_guard<std::mutex> lk(mu);
        if (count == kFilters) return 0;
        g_filters[count] = fn;
        return cinder_smolstr_filter(places[count]) ? (count++, 1) : 0;
    });
}
int smolstr_make(void* out, const char* text, size_t size) {
    return guarded(0, [&] { return (int)(out ? cinder_smolstr_make(out, text, size) : cinder_smolstr_can_make()); });
}
void smolstr_drop(void* s) { cinder_smolstr_drop(s); }

void* alloc(size_t size, size_t align) { return guarded<void*>(nullptr, [&] { return native_alloc(size, align); }); }
void redraw() { guarded(0, [] { native_page_request_redraw(); return 0; }); }
int clock_hours() { return guarded(0, [] { return cinder_clock_hours(); }); }
int reply_name(uint64_t answered, uint64_t author, uint64_t reply, const char* name, size_t size, CinderPut put, void* to) {
    return guarded(0, [&] {
        std::string out;
        if (!cinder_js_message_reply_name(answered, author, reply, std::string(name, size), out)) return 0;
        give(put, to, out);
        return 1;
    });
}

void* system_function(const char* name) {
#ifdef __linux__
    static void (*const guard)(CinderFaultGuard*) = [](CinderFaultGuard* g) { new (g) CinderFaultGuard; };
    static void (*const no_guard)(CinderFaultGuard*) = [](CinderFaultGuard* g) { g->~CinderFaultGuard(); };
    static void (*const caught)(CinderFaultGuard*) = [](CinderFaultGuard* g) { g->caught(); };
    static void (*const stopped)(CinderFaultGuard*) = [](CinderFaultGuard* g) { g->stopped(); };
#define F(name) {#name, (void*)&name}
    static const struct { const char* name; void* fn; } all[] = {
        {"guard", (void*)guard}, {"~guard", (void*)no_guard}, {"caught", (void*)caught}, {"stopped", (void*)stopped},
        F(cinder_exception_stopped), F(GetExceptionCode), F(AcquireSRWLockShared), F(ReleaseSRWLockShared), F(AcquireSRWLockExclusive),
        F(ReleaseSRWLockExclusive), F(CreateThread), F(CreateEventW), F(SetEvent), F(ResetEvent), F(WaitForSingleObject), F(CloseHandle),
        F(Sleep), F(GetTickCount64), F(GetCurrentThreadId), F(GetCurrentProcessId),
    };
#undef F
    for (const auto& f : all) if (!strcmp(f.name, name)) return f.fn;
#endif
    (void)name;
    return nullptr;
}

const CinderNativeApi g_table = {
    sizeof(CinderNativeApi), CINDER_NATIVE_API, log, symbol, symbol_head, exe, hook, enable_hook, hook_unit, hook_when_out, hook_not_in, minhook,
    prehook, return_stub, field, build, is_baseline, offsets_checked, plugin_enabled, setting, setting_set, settings_generation, feature, smolstr_filter,
    smolstr_make, smolstr_drop, alloc, redraw, clock_hours, reply_name, system_function,
};

}  // namespace

const CinderNativeApi* cinder_native_api() { return &g_table; }
