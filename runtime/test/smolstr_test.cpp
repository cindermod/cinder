// core/smolstr.cpp: which of the map's names a SmolStr is made with. Linux maps have the
// constructor as smol_str_new only; toasts asked for smolstr_new and failed on every one.
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <windows.h>
#include "MinHook.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/log.h"
#include "core/hook_batch.h"
#include "core/smolstr_status.h"

static void (*failed)() = nullptr;
MH_STATUS cinder_enable_hook(void* target, const char*) { return MH_EnableHook(target); }
void cinder_hooks_when_out(void*, void (*fn)()) { failed = fn; }

static bool g_main = false, g_alt = false;
static int g_hooks = 0;
static char g_used = 0;

static void make_main(void* out, const char*, size_t len) { g_used = 'm'; *(uint8_t*)out = (uint8_t)len; }
static void make_alt(void* out, const char*, size_t len) { g_used = 'a'; *(uint8_t*)out = (uint8_t)len; }

uint8_t* cinder_symbol_opt(const char* name) {
    if (g_main && !strcmp(name, "smolstr_new")) return (uint8_t*)(void*)make_main;
    if (g_alt && !strcmp(name, "smol_str_new")) return (uint8_t*)(void*)make_alt;
    return nullptr;
}
void vp_log(const char*, ...) {}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { g_hooks++; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }

static int g_fail = 0;
static void check(const char* what, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", what); g_fail += !ok; }

// One run per map: smolstr.cpp resolves a symbol once.
int main(int, char** argv) {
    g_main = strchr(argv[1], 'm') != nullptr;
    g_alt = strchr(argv[1], 'a') != nullptr;
    printf("map with%s%s\n", g_main ? " smolstr_new" : "", g_alt ? " smol_str_new" : "");
    uint8_t s[24] = {};
    bool made = cinder_smolstr_make(s, "copied", 6);
    check("makes a string exactly when a constructor is known", made == (g_main || g_alt));
    check("says so beforehand", cinder_smolstr_can_make() == made);
    check("with smolstr_new when it is there, else smol_str_new", g_used == (g_main ? 'm' : g_alt ? 'a' : 0));
    check("gives it the text's length", !made || s[0] == 6);
    bool filter = cinder_smolstr_filter([](const char*, size_t, std::string&) { return false; });
    check("filters hook smolstr_new only", filter == g_main && g_hooks == (g_main ? 1 : 0));
    check("filter availability follows registration", cinder_smolstr_filters_ready() == g_main);
    check("a queued filter watches for failure", (failed != nullptr) == g_main);
    if (failed) {
        failed();
        check("failed formatter stays disabled", !cinder_smolstr_filters_ready());
        check("new registrations see the failure", !cinder_smolstr_filter([](const char*, size_t, std::string&) { return false; }));
        check("plain text still works", cinder_smolstr_make(s, "copy", 4) && s[0] == 4);
    }
    return g_fail ? 1 : 0;
}
