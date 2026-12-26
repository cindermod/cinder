// Logs fatal-looking exceptions (access violations etc.) with the module and offset where they
// happened, so a Phoenix crash caused by a hook leaves a trace in cindercore.log. First-chance:
// handled exceptions (our own SEH_TRY blocks) are logged too, at most a few times.
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstdio>
#include "core/log.h"

namespace {
volatile long g_count = 0;

// What address a names: a module and the offset in it, a small number (null, or an offset from it) as it is, and
// of anything else only whether there is memory. The value itself is data of the program's then, and people share this log.
const char* place(uint64_t a, char* out, size_t n) {
    if (a < 0x10000) { snprintf(out, n, "0x%llx", (unsigned long long)a); return out; }
    HMODULE m = nullptr;
    char path[MAX_PATH] = "?";
    if (GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)a, &m) && m) {
        GetModuleFileNameA(m, path, MAX_PATH);
        const char* base = path;
        for (const char* p = path; *p; p++) if (*p == '\\') base = p + 1;
        snprintf(out, n, "%.60s+0x%llx", base, (unsigned long long)(a - (uint64_t)m));
        return out;
    }
    MEMORY_BASIC_INFORMATION mi;
    const bool readable = VirtualQuery((void*)a, &mi, sizeof mi) && mi.State == MEM_COMMIT && !(mi.Protect & (PAGE_NOACCESS | PAGE_GUARD));
    snprintf(out, n, "%s", readable ? "readable" : "not readable");
    return out;
}

LONG CALLBACK on_exception(EXCEPTION_POINTERS* e) {
    DWORD code = e->ExceptionRecord->ExceptionCode;
    if (code != EXCEPTION_ACCESS_VIOLATION && code != EXCEPTION_ILLEGAL_INSTRUCTION &&
        code != EXCEPTION_STACK_OVERFLOW && code != 0xC0000409 /* fast fail */ &&
        code != EXCEPTION_INT_DIVIDE_BY_ZERO && code != 0xC0000374 /* heap corruption */)
        return EXCEPTION_CONTINUE_SEARCH;
    if (InterlockedIncrement(&g_count) > 8) return EXCEPTION_CONTINUE_SEARCH;
    char at[100];
    vp_log("crash? exception %08lx at %s tid=%lu", code, place((uint64_t)e->ExceptionRecord->ExceptionAddress, at, sizeof at), GetCurrentThreadId());
    if ((code == EXCEPTION_ACCESS_VIOLATION || code == EXCEPTION_STACK_OVERFLOW) && e->ExceptionRecord->NumberParameters > 1) {
        const ULONG_PTR how = e->ExceptionRecord->ExceptionInformation[0];
        vp_log("crash?   %s: %s", how == 1 ? "writing" : how == 8 ? "running" : "reading", place(e->ExceptionRecord->ExceptionInformation[1], at, sizeof at));
    }
#if defined(_M_ARM64)
    // ARM64: the first four argument registers, the link register (the caller, for a leaf), and
    // the stack's return addresses below.
    const CONTEXT* r = e->ContextRecord;
    const struct { const char* name; uint64_t v; } regs[] = {{"x0", r->X0}, {"x1", r->X1}, {"x2", r->X2}, {"x3", r->X3}, {"x8", r->X8}, {"lr", r->Lr}};
    const uint64_t* sp = (const uint64_t*)r->Sp;
#else
    const CONTEXT* r = e->ContextRecord;
    const struct { const char* name; uint64_t v; } regs[] = {{"rcx", r->Rcx}, {"rdx", r->Rdx}, {"r8", r->R8}, {"r9", r->R9}};
    // return addresses on the stack that point into code
    const uint64_t* sp = (const uint64_t*)r->Rsp;
#endif
    for (const auto& g : regs) vp_log("crash?   %s %s", g.name, place(g.v, at, sizeof at));
    int shown = 0;
    for (int i = 0; i < 64 && shown < 8; i++) {
        uint64_t v;
        SEH_TRY { v = sp[i]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { break; }
        MEMORY_BASIC_INFORMATION mi;
        if (v < 0x10000 || !VirtualQuery((void*)v, &mi, sizeof mi)) continue;
        if (!(mi.Protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE))) continue;
        vp_log("crash?   stack[%d] %s", i, place(v, at, sizeof at));
        shown++;
    }
    cinder_log_flush();   // Discord may be gone in a moment
    return EXCEPTION_CONTINUE_SEARCH;
}
}  // namespace

void crashlog_install() { AddVectoredExceptionHandler(1, on_exception); }
