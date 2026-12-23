// core/symbols.cpp with a stand-in for MinHook and an image of our own: every hook that goes into a batch has
// a name in the log and in the health list, also one whose caller gave none (test/hook_names_test.mjs reads the callers).
//   test\hook_names_test.cmd (from runtime\)
#include <windows.h>
#include "core/health.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <set>
#include <string>
#include <vector>

static std::vector<std::string> g_log, g_off;
void vp_log(const char* fmt, ...) {
    char buf[2048];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_log.push_back(buf);
}
void cinder_health(const char*, const char* name, bool ok, const std::string&) { if (!ok) g_off.push_back(name); }

static std::set<void*> g_refuse;   // these can't be written
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID t) { return g_refuse.count(t) ? MH_ERROR_MEMORY_PROTECT : MH_OK; }
MH_STATUS WINAPI MH_DisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_ApplyQueued() { return g_refuse.empty() ? MH_OK : MH_ERROR_MEMORY_PROTECT; }
const char* WINAPI MH_StatusToString(MH_STATUS s) { return s == MH_OK ? "MH_OK" : "MH_ERROR_MEMORY_PROTECT"; }

static int g_checks = 0, g_fail = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL line %d: %s\n", __LINE__, #c); } } while (0)

int main() {
    alignas(16) static unsigned char image[0x1000] = {};
    ((IMAGE_DOS_HEADER*)image)->e_lfanew = 0x40;
    ((IMAGE_NT_HEADERS*)(image + 0x40))->OptionalHeader.SizeOfImage = sizeof image;
    cinder_symbols_load(R"({"version": "1", "symbols": {"toast_current": {"rva": 1024, "head": "00"},
        "row_a": {"rva": 1280, "head": "00"}, "row_b": {"rva": 1280, "head": "00"}}})", image);
    int not_in_map = 0;
    g_refuse = {image + 0x400, image + 0x500, &not_in_map, image + 0x700};

    cinder_hooks_begin("Cinder");
    CHECK(cinder_enable_hook(image + 0x400) == MH_OK);               // the map's name
    CHECK(cinder_enable_hook(image + 0x500) == MH_OK);               // two names, one function
    CHECK(cinder_enable_hook(&not_in_map, "SetOverlayIcon") == MH_OK);   // the caller's name
    CHECK(cinder_enable_hook(image + 0x700, "") == MH_OK);           // neither: its address
    cinder_hooks_apply();
    const std::string line = g_log.empty() ? "" : g_log.back();
    CHECK(line.find("hooks: batch Cinder: ") == 0);
    CHECK(line.find("toast_current @ +0x400") != std::string::npos);
    CHECK(line.find("row_a/row_b @ +0x500") != std::string::npos);
    CHECK(line.find("SetOverlayIcon @ ") != std::string::npos);
    CHECK((std::multiset<std::string>(g_off.begin(), g_off.end()) ==
           std::multiset<std::string>{"toast_current", "row_a/row_b", "SetOverlayIcon", "+0x700"}));
    printf("%s\n", line.c_str());
    printf(g_fail ? "hook_names_test: %d of %d checks failed\n" : "hook_names_test: ok (%d checks)\n",
           g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
