// Probe: research tool. Only in a build made with CINDER_PROBES (build.cmd probes), never in a release, and there off
// unless %LOCALAPPDATA%\Cinder\probes.txt exists, and on any build but the baseline.
// Hooks each listed function (one hex RVA per line) with a generic stub that keeps
// every argument register (rcx, rdx, r8, r9, xmm0-3) intact, then looks through the
// four integer args (and one pointer deref of each) for the marker text "CNDRPRB".
// The first hits per function are written to cindercore.log, so a message containing the
// marker shows which functions handle message text on its way to the screen.
#ifdef CINDER_PROBES
#include "core/probe.h"
#include "core/prehook.h"
#include <windows.h>
#include "core/seh.h"
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include "MinHook.h"

#include "core/log.h"
#include "core/symbols.h"

namespace {

constexpr int kMaxProbes = 4096;
constexpr int kHitsPerProbe = 3;
char kMarker[32] = "CNDRPRB";   // override with a first line "marker=XYZ" in probes.txt
size_t kMarkerLen = 7;

struct Probe {
    uintptr_t rva;
    void* trampoline;
    volatile LONG hits;
    volatile LONG calls;
    bool deep;   // dump=<rva>: big dumps on a hit (args, their pointers, stack args)
};
Probe g_probes[kMaxProbes];
int g_count = 0;
uint8_t* g_base = nullptr;

// Returns offset of the marker in [p, p+n) or -1. Caller wraps in SEH.
int find_marker(const uint8_t* p, size_t n) {
    for (size_t i = 0; i + kMarkerLen <= n; i++)
        if (p[i] == (uint8_t)kMarker[0] && memcmp(p + i, kMarker, kMarkerLen) == 0) return (int)i;
    return -1;
}

bool plausible(uintptr_t v) { return v > 0x10000 && v < 0x00007FFFFFFFFFFFull; }

// where: -1 = arg points at marker directly; k>=0 = *(arg + 8k) points at it
int scan_arg(uintptr_t a, int* where, int* at) {
    SEH_TRY {
        if (!plausible(a)) return 0;
        int o = find_marker((const uint8_t*)a, 192);
        if (o >= 0) { *where = -1; *at = o; return 1; }
        for (int k = 0; k < 8; k++) {
            uintptr_t q = ((const uintptr_t*)a)[k];
            if (!plausible(q)) continue;
            o = find_marker((const uint8_t*)q, 192);
            if (o >= 0) { *where = k; *at = o; return 1; }
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    return 0;
}

void dump_hex(const char* tag, uintptr_t a) {
    char buf[200]; buf[0] = 0;
    SEH_TRY {
        const uint8_t* p = (const uint8_t*)a;
        int n = 0;
        for (int i = 0; i < 64; i++) n += sprintf_s(buf + n, sizeof buf - n, "%02x", p[i]);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { strcpy_s(buf, "(unreadable)"); }
    vp_log("      %s %p: %s", tag, (void*)a, buf);
}

void dump_deep(const char* tag, uintptr_t a, int bytes, int follow) {
    for (int off = 0; off < bytes; off += 64) {
        char t[48]; sprintf_s(t, "%s+%03x", tag, off); dump_hex(t, a + off);
    }
    if (!follow) return;
    for (int k = 0; k < follow; k++) {
        uintptr_t q = 0;
        SEH_TRY { q = ((const uintptr_t*)a)[k]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return; }
        if (!plausible(q)) continue;
        char t[48]; sprintf_s(t, "%s[%02x]->", tag, k * 8);
        dump_deep(t, q, 128, 0);
    }
}

} // namespace

extern "C" void __cdecl probe_on_call(uintptr_t id, uintptr_t a0, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t entry_rsp) {
    Probe& pr = g_probes[id];
    LONG n = InterlockedIncrement(&pr.calls);
    if (n == 1 || n == 100 || n == 1000)
        vp_log("probe call #%ld fn +%#llx tid=%lu  rcx=%p rdx=%p r8=%p r9=%p", n, (unsigned long long)pr.rva,
               GetCurrentThreadId(), (void*)a0, (void*)a1, (void*)a2, (void*)a3);
    if (pr.hits >= kHitsPerProbe) return;
    uintptr_t args[4] = {a0, a1, a2, a3};
    for (int i = 0; i < 4; i++) {
        int where = 0, at = 0;
        if (!scan_arg(args[i], &where, &at)) continue;
        if (InterlockedIncrement(&pr.hits) > kHitsPerProbe) return;
        DWORD tid = GetCurrentThreadId();
        vp_log("probe HIT fn +%#llx arg%d %s%d marker@+%d tid=%lu  rcx=%p rdx=%p r8=%p r9=%p",
               (unsigned long long)pr.rva, i, where < 0 ? "direct" : "deref*", where < 0 ? 0 : where * 8, at, tid,
               (void*)a0, (void*)a1, (void*)a2, (void*)a3);
        if (!pr.deep) {
            for (int j = 0; j < 4; j++) { char t[8]; sprintf_s(t, "arg%d", j); dump_hex(t, args[j]); }
            return;
        }
        for (int j = 0; j < 4; j++) { char t[8]; sprintf_s(t, "arg%d", j); dump_deep(t, args[j], 256, 32); }
        dump_deep("stack", entry_rsp + 0x28, 128, 8);   // stack args 5.. (after return address + shadow space)
        return;
    }
}

void probes_install(const std::wstring& list_path, uint8_t* exe_base) {
    FILE* f = _wfopen(list_path.c_str(), L"rb");
    if (!f) return;
    if (!cinder_is_baseline()) {
        fclose(f);
        vp_log("probes: probes.txt is not used: probes run on %s, not on %s", kCinderBaseline, *cinder_build() ? cinder_build() : "this build");
        return;
    }
    g_base = exe_base;
    char line[128]; int ok = 0, bad = 0;
    while (fgets(line, sizeof line, f) && g_count < kMaxProbes) {
        if (strncmp(line, "marker=", 7) == 0) {
            size_t n = strcspn(line + 7, "\r\n");
            if (n >= 4 && n < sizeof kMarker) { memcpy(kMarker, line + 7, n); kMarker[n] = 0; kMarkerLen = n; }
            continue;
        }
        bool deep = strncmp(line, "dump=", 5) == 0;
        uintptr_t rva = strtoull(line + (deep ? 5 : 0), nullptr, 16);
        if (!rva) continue;
        bool dup = false;
        for (int i = 0; i < g_count; i++) if (g_probes[i].rva == rva) { g_probes[i].deep |= deep; dup = true; }
        if (dup) continue;
        Probe& pr = g_probes[g_count];
        pr.rva = rva;
        pr.deep = deep;
        void* stub = make_prehook_stub((void*)&probe_on_call, (uintptr_t)g_count, &pr.trampoline);
        uint8_t* target = exe_base + rva;
        MH_STATUS st = stub ? MH_CreateHook(target, stub, &pr.trampoline) : MH_ERROR_MEMORY_ALLOC;
        if (st == MH_OK) st = MH_QueueEnableHook(target);
        if (st == MH_OK) { ok++; g_count++; }
        else { bad++; vp_log("probe +%#llx: %s", (unsigned long long)rva, MH_StatusToString(st)); }
    }
    fclose(f);
    MH_ApplyQueued();
    vp_log("probes: %d installed, %d failed. DON'T SHARE THIS LOG: probes.txt puts pieces of messages into it", ok, bad);
}
#endif
