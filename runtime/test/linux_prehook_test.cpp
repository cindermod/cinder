// platform/linux/prehook.cpp under the real hooks (platform/linux/minhook.cpp): the callback sees the first
// four integer arguments, one it changes is what the function gets, and everything else a function can
// be called with or answer comes through. Then the plugins built on it, and the other native plugins that wait
// for finders on Linux, on stand-ins for Phoenix's functions with the shapes their files describe.
//   sh test/linux_prehook_test.sh   (from runtime/; Linux x86-64)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/symbols.h"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
#define PHX __attribute__((noinline, noclone, noipa))   // called and written as a function of Phoenix's is
#if defined(__clang__)
#undef PHX
#define PHX __attribute__((noinline, optnone))
#endif

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char b[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    g_log += std::string(b) + "\n";
}

// ---- Cinder's own
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = false;
static unsigned g_gen = 1;
static uint8_t g_exe[16];
const char* cinder_build() { return "test"; }
bool cinder_is_baseline() { return false; }
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
uint8_t* cinder_symbol(const char* name) { return cinder_symbol_opt(name); }
bool cinder_hook(const char* name, void* detour, void** orig) {
    uint8_t* fn = cinder_symbol_opt(name);
    return fn && MH_CreateHook(fn, detour, orig) == MH_OK && MH_EnableHook(fn) == MH_OK;
}
MH_STATUS cinder_enable_hook(void* target, const char*) { return MH_EnableHook(target); }
bool cinder_plugin_enabled(const char*, bool) { return g_enabled; }
bool cinder_setting_bool(const char*, const char*, bool def) { return def; }
unsigned cinder_settings_generation() { return g_gen; }
void cinder_feature(const char*, bool) {}   // core/health.cpp
static void enable(bool on) { g_enabled = on; g_gen++; }

// ---- the stub by itself
struct Two { uint64_t a; double b; };   // answered in rax and xmm0, as the dots' animation driver does
static Two g_two;
static uint64_t g_args[9];
static double g_floats[8];
PHX static Two many(uint64_t a, uint64_t b, uint64_t c, uint64_t d, uint64_t e, uint64_t f, double x0, double x1, double x2, double x3,
                    double x4, double x5, double x6, double x7, uint64_t s1, uint64_t s2) {
    uint64_t args[8] = {a, b, c, d, e, f, s1, s2};
    double floats[8] = {x0, x1, x2, x3, x4, x5, x6, x7};
    memcpy(g_args, args, sizeof args);
    memcpy(g_floats, floats, sizeof floats);
    return g_two;
}
PHX static double sum(int n, ...) {   // variadic: al says that floats are in registers
    va_list ap;
    va_start(ap, n);
    double t = 0;
    for (int i = 0; i < n; i++) t += va_arg(ap, double);
    va_end(ap);
    return t;
}
static uint64_t g_seen[6], g_calls = 0, g_change = 0;
static double g_change_float = 0;
static bool g_aligned = false;
static void on_many(uintptr_t ctx, uintptr_t a0, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t rsp) {
    g_calls++;
    g_aligned = (uintptr_t)__builtin_frame_address(0) % 16 == 0;
    uint64_t seen[6] = {ctx, a0, a1, a2, a3, *(uint64_t*)(rsp + 8)};   // (the first stack argument)
    memcpy(g_seen, seen, sizeof seen);
    if (g_change) *(uint64_t*)(rsp - 0x10) = g_change;
    if (g_change_float) *(double*)(rsp - kPrehookXmm0) = g_change_float;
    // What a callback may leave behind in the registers that aren't its caller's.
    asm volatile("mov $-1, %%rax\n mov %%rax, %%rcx\n mov %%rax, %%rdx\n mov %%rax, %%rsi\n mov %%rax, %%rdi\n mov %%rax, %%r8\n"
                 "mov %%rax, %%r9\n mov %%rax, %%r10\n mov %%rax, %%r11\n movq %%rax, %%xmm0\n movq %%rax, %%xmm1\n movq %%rax, %%xmm2\n"
                 "movq %%rax, %%xmm3\n movq %%rax, %%xmm4\n movq %%rax, %%xmm5\n movq %%rax, %%xmm6\n movq %%rax, %%xmm7\n" ::: "rax", "rcx",
                 "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11", "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7");
}
static bool prehook(void* fn, void* cb, uintptr_t ctx, void** tramp) {
    void* stub = make_prehook_stub(cb, ctx, tramp);
    return stub && MH_CreateHook(fn, stub, tramp) == MH_OK && MH_EnableHook(fn) == MH_OK;
}

static void stub_checks() {
    static void *many_tramp, *sum_tramp;
    CHECK(prehook((void*)&many, (void*)&on_many, 0x123456789abcull, &many_tramp));
    CHECK(prehook((void*)&sum, (void*)&on_many, 2, &sum_tramp));
    g_two = {0xfedcba9876543210ull, 2.5};
    auto call = [] { return many(11, 12, 13, 14, 15, 16, .5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 17, 18); };
    auto arrived = [](uint64_t second) {
        const uint64_t want[8] = {11, second, 13, 14, 15, 16, 17, 18};
        bool ok = !memcmp(g_args, want, sizeof want);
        for (int i = 0; i < 8; i++) ok &= g_floats[i] == i + .5;
        return ok;
    };
    Two r = call();
    const uint64_t seen[6] = {0x123456789abcull, 11, 12, 13, 14, 17};
    CHECK(g_calls == 1 && g_aligned && !memcmp(g_seen, seen, sizeof seen));
    CHECK(arrived(12) && r.a == g_two.a && r.b == 2.5);
    g_change = 99;
    r = call();
    CHECK(g_calls == 2 && arrived(99) && r.a == g_two.a && r.b == 2.5);
    g_change = 0;
    g_change_float = 0.25;   // the first float argument, where the stub saved it
    r = call();
    CHECK(g_calls == 3 && g_floats[0] == .25 && g_floats[1] == 1.5 && r.b == 2.5);
    g_change_float = 0;
    CHECK(sum(9, 1., 2., 3., 4., 5., 6., 7., 8., 9.) == 45. && g_calls == 4 && g_seen[0] == 2 && g_seen[1] == 9);
}

// ---- NoTypingAnimation: the dots' render and another animation ask the driver
struct Spec { uint64_t secs; uint32_t nanos, pad; uint64_t repeat; uint32_t state, pad2; uint64_t easing[6]; };
static_assert(sizeof(Spec) == 0x50);
struct Anim { uint32_t running; float progress; };
static Spec g_got;
PHX static Two anim(uint64_t id, const Spec* spec) {
    g_got = *spec;
    const bool still = (!spec->secs && !spec->nanos) || spec->state == 1000000000;
    return {still ? 0u : 1u, still ? 0. : id * .25};
}
static uint8_t* g_from = nullptr;
PHX static Two learn(uint64_t, const Spec*) { g_from = (uint8_t*)__builtin_return_address(0); return {}; }
PHX static Two dots(Two (*driver)(uint64_t, const Spec*), const Spec* s) { Two r = driver(2, s); r.a += 100; return r; }
PHX static Two other(Two (*driver)(uint64_t, const Spec*), const Spec* s) { Two r = driver(3, s); r.a += 200; return r; }

static void typing_checks() {
    const Spec spec{1, 200000000, 7, 2, 400000000, 8, {1, 2, 3, 4, 5, 6}}, before = spec;
    dots(&learn, &spec);
    g_symbols["typing_dots_anim"] = (uint8_t*)&anim;
    g_symbols["typing_dots_anim_ret"] = g_from;
    cinder_install_native_patches(true);
    Two r = dots(&anim, &spec);
    CHECK(r.a == 101 && r.b == .5);   // off: as Phoenix has it
    enable(true);
    r = dots(&anim, &spec);
    CHECK(r.a == 100 && r.b == 0 && g_got.secs == 0 && g_got.nanos == 0 && g_got.state == 1000000000);
    CHECK(g_got.repeat == 2 && g_got.easing[5] == 6 && !memcmp(&spec, &before, sizeof spec));
    r = other(&anim, &spec);
    CHECK(r.a == 201 && r.b == .75 && g_got.secs == 1);   // no other animation stops
    enable(false);
    CHECK(dots(&anim, &spec).a == 101);
}

// ---- NoSystemBadge: the tray's icon by a state byte
PHX static uint64_t tray(uint64_t out, uint8_t state, uint64_t third) { return out * 1000 + state * 10 + third; }
// ---- ImageLink
static volatile bool g_yes = true;
PHX static bool hide(void*, uintptr_t, void*, uintptr_t, uintptr_t, uintptr_t) { return g_yes; }
PHX static bool reply(void*) { return g_yes; }
// ---- NoUnblockToJump: writes the reason, or allowed
PHX static void* rejected(void* out, void*, void*) { memset(out, 7, 24); return out; }
// ---- AlwaysTrust: getOnClick asks both, another caller too
PHX static bool trusted(void*, const char*, uintptr_t len, void* key) { return len == 3 && key == nullptr; }
PHX static void* download(void* out, const char*, uintptr_t) { memset(out, 5, 24); return out; }
PHX static bool learn_trusted(void*, const char*, uintptr_t, void*) { g_from = (uint8_t*)__builtin_return_address(0); return false; }
PHX static void* learn_download(void* out, const char*, uintptr_t) { g_from = (uint8_t*)__builtin_return_address(0); return out; }
using Trusted = bool (*)(void*, const char*, uintptr_t, void*);
using Download = void* (*)(void*, const char*, uintptr_t);
PHX static int click_domain(Trusted t) { int r = t(nullptr, "https://example.com", 19, nullptr); return r + 10; }
PHX static int save_domain(Trusted t) { int r = t(nullptr, "https://example.com", 19, nullptr); return r + 20; }
PHX static int64_t click_file(Download d) { int64_t out[3] = {}; d(out, "x.exe", 5); return out[0]; }
PHX static int64_t other_file(Download d) { int64_t out[3] = {}; d(out, "x.exe", 5); return out[0]; }

static void other_checks() {
    CHECK(tray(3, 1, 4) == 3014 && tray(3, 5, 4) == 3054 && hide(nullptr, 1, nullptr, 1, 0, 0) && reply(nullptr));
    int64_t reason[3];
    CHECK(rejected(reason, nullptr, nullptr) == reason && reason[0] == 0x0707070707070707);
    CHECK(click_domain(&trusted) == 10 && click_file(&download) == 0x0505050505050505);
    enable(true);
    CHECK(tray(3, 1, 4) == 3004 && tray(3, 5, 4) == 3054);
    CHECK(!hide(nullptr, 1, nullptr, 1, 0, 0) && !reply(nullptr));
    CHECK(rejected(reason, nullptr, nullptr) == reason && reason[0] == INT64_MIN);
    CHECK(click_domain(&trusted) == 11 && save_domain(&trusted) == 20);
    CHECK(click_file(&download) == -1 && other_file(&download) == 0x0505050505050505);
    enable(false);
    CHECK(tray(3, 1, 4) == 3014 && hide(nullptr, 1, nullptr, 1, 0, 0) && click_domain(&trusted) == 10);
}

int main(int argc, char** argv) {
    CHECK(MH_Initialize() == MH_OK);
    if (argc > 1) {   // a map without the symbols, as every Linux one is today: nothing is hooked, and that is said
        cinder_install_native_patches(true);
        enable(true);
        CHECK(tray(3, 1, 4) == 3014 && reply(nullptr) && click_domain(&trusted) == 10);
        for (const char* p : {"ImageLink", "NoUnblockToJump", "AlwaysTrust", "NoTypingAnimation", "NoSystemBadge"})
            CHECK(g_log.find(std::string(p) + ": ") != std::string::npos);
        CHECK(g_log.find("not found on this build") != std::string::npos && g_log.find("off on this platform") == std::string::npos);
    } else {
        stub_checks();
        click_domain(&learn_trusted);
        g_symbols["masked_link_domain_trusted_ret"] = g_from;
        click_file(&learn_download);
        g_symbols["masked_link_download_ret"] = g_from;
        g_symbols.insert({{"masked_link_domain_trusted", (uint8_t*)&trusted}, {"masked_link_download_warning", (uint8_t*)&download},
                          {"tray_icon_load", (uint8_t*)&tray}, {"msg_image_link_hide", (uint8_t*)&hide},
                          {"msg_image_link_reply", (uint8_t*)&reply}, {"jump_rejection_for_message", (uint8_t*)&rejected}});
        typing_checks();   // (installs them all)
        other_checks();
    }
    if (g_fail) printf("%s", g_log.c_str());
    printf("%s%d checks, %d failed\n", argc > 1 ? "no symbols: " : "", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
