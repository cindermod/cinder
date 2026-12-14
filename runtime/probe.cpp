// Probe: research tool, off unless %LOCALAPPDATA%\Cinder\probes.txt exists.
// Hooks each listed function (one hex RVA per line) with a generic stub that keeps
// every argument register (rcx, rdx, r8, r9, xmm0-3) intact, then looks through the
// four integer args (and one pointer deref of each) for the marker text "CNDRPRB".
// The first hits per function are written to vpcore.log, so a message containing the
// marker shows which functions handle message text on its way to the screen.
#include "probe.h"
#include <windows.h>
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include "MinHook.h"

extern void vp_log(const char* fmt, ...);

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
    __try {
        if (!plausible(a)) return 0;
        int o = find_marker((const uint8_t*)a, 192);
        if (o >= 0) { *where = -1; *at = o; return 1; }
        for (int k = 0; k < 8; k++) {
            uintptr_t q = ((const uintptr_t*)a)[k];
            if (!plausible(q)) continue;
            o = find_marker((const uint8_t*)q, 192);
            if (o >= 0) { *where = k; *at = o; return 1; }
        }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
    return 0;
}

void dump_hex(const char* tag, uintptr_t a) {
    char buf[200]; buf[0] = 0;
    __try {
        const uint8_t* p = (const uint8_t*)a;
        int n = 0;
        for (int i = 0; i < 64; i++) n += sprintf_s(buf + n, sizeof buf - n, "%02x", p[i]);
    } __except (EXCEPTION_EXECUTE_HANDLER) { strcpy_s(buf, "(unreadable)"); }
    vp_log("      %s %p: %s", tag, (void*)a, buf);
}

} // namespace

extern "C" void __cdecl probe_on_call(uintptr_t id, uintptr_t a0, uintptr_t a1, uintptr_t a2, uintptr_t a3) {
    Probe& pr = g_probes[id];
    InterlockedIncrement(&pr.calls);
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
        for (int j = 0; j < 4; j++) { char t[8]; sprintf_s(t, "arg%d", j); dump_hex(t, args[j]); }
        return;
    }
}

// Machine-code stub, one per probe:
//   push rcx/rdx/r8/r9; sub rsp,0x68 (0x28 call frame + 4 xmm saves; rsp stays 16-aligned at the call)
//   save xmm0-3; call probe_on_call(id, rcx, rdx, r8, r9); restore everything; jmp [trampoline]
static void* make_stub(uintptr_t id, void* target_trampoline_slot) {
    uint8_t* m = (uint8_t*)VirtualAlloc(nullptr, 160, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!m) return nullptr;
    uint8_t* p = m;
    auto emit = [&](std::initializer_list<uint8_t> b) { for (uint8_t x : b) *p++ = x; };
    auto emit64 = [&](uint64_t v) { memcpy(p, &v, 8); p += 8; };
    emit({0x51, 0x52, 0x41, 0x50, 0x41, 0x51});                 // push rcx, rdx, r8, r9
    emit({0x48, 0x83, 0xEC, 0x68});                             // sub rsp, 0x68
    emit({0xF3, 0x0F, 0x7F, 0x44, 0x24, 0x28});                 // movdqu [rsp+0x28], xmm0
    emit({0xF3, 0x0F, 0x7F, 0x4C, 0x24, 0x38});                 // movdqu [rsp+0x38], xmm1
    emit({0xF3, 0x0F, 0x7F, 0x54, 0x24, 0x48});                 // movdqu [rsp+0x48], xmm2
    emit({0xF3, 0x0F, 0x7F, 0x5C, 0x24, 0x58});                 // movdqu [rsp+0x58], xmm3  (0x58+0x10 = 0x68)
    emit({0x4C, 0x89, 0x4C, 0x24, 0x20});                       // mov [rsp+0x20], r9   (arg 5 = orig r9)
    emit({0x4D, 0x89, 0xC1});                                   // mov r9, r8
    emit({0x49, 0x89, 0xD0});                                   // mov r8, rdx
    emit({0x48, 0x89, 0xCA});                                   // mov rdx, rcx
    emit({0x48, 0xB9}); emit64(id);                             // mov rcx, id
    emit({0x48, 0xB8}); emit64((uint64_t)&probe_on_call);       // mov rax, probe_on_call
    emit({0xFF, 0xD0});                                         // call rax
    emit({0xF3, 0x0F, 0x6F, 0x44, 0x24, 0x28});                 // movdqu xmm0, [rsp+0x28]
    emit({0xF3, 0x0F, 0x6F, 0x4C, 0x24, 0x38});
    emit({0xF3, 0x0F, 0x6F, 0x54, 0x24, 0x48});
    emit({0xF3, 0x0F, 0x6F, 0x5C, 0x24, 0x58});
    emit({0x48, 0x83, 0xC4, 0x68});                             // add rsp, 0x68
    emit({0x41, 0x59, 0x41, 0x58, 0x5A, 0x59});                 // pop r9, r8, rdx, rcx
    emit({0x48, 0xB8}); emit64((uint64_t)target_trampoline_slot); // mov rax, &trampoline
    emit({0xFF, 0x20});                                         // jmp [rax]
    DWORD old; VirtualProtect(m, 160, PAGE_EXECUTE_READ, &old);
    FlushInstructionCache(GetCurrentProcess(), m, 160);
    return m;
}

void probes_install(const std::wstring& list_path, uint8_t* exe_base) {
    FILE* f = _wfopen(list_path.c_str(), L"rb");
    if (!f) return;
    g_base = exe_base;
    char line[128]; int ok = 0, bad = 0;
    while (fgets(line, sizeof line, f) && g_count < kMaxProbes) {
        if (strncmp(line, "marker=", 7) == 0) {
            size_t n = strcspn(line + 7, "\r\n");
            if (n >= 4 && n < sizeof kMarker) { memcpy(kMarker, line + 7, n); kMarker[n] = 0; kMarkerLen = n; }
            continue;
        }
        uintptr_t rva = strtoull(line, nullptr, 16);
        if (!rva) continue;
        Probe& pr = g_probes[g_count];
        pr.rva = rva;
        void* stub = make_stub(g_count, &pr.trampoline);
        uint8_t* target = exe_base + rva;
        MH_STATUS st = stub ? MH_CreateHook(target, stub, &pr.trampoline) : MH_ERROR_MEMORY_ALLOC;
        if (st == MH_OK) st = MH_QueueEnableHook(target);
        if (st == MH_OK) { ok++; g_count++; }
        else { bad++; vp_log("probe +%#llx: %s", (unsigned long long)rva, MH_StatusToString(st)); }
    }
    fclose(f);
    MH_ApplyQueued();
    vp_log("probes: %d installed, %d failed (marker \"%s\")", ok, bad, kMarker);
}

void probes_report() {
    for (int i = 0; i < g_count; i++)
        if (g_probes[i].calls)
            vp_log("probe stats +%#llx calls=%ld hits=%ld", (unsigned long long)g_probes[i].rva, g_probes[i].calls, g_probes[i].hits);
}
