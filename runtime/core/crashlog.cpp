// Logs fatal-looking exceptions (access violations etc.) with the module and offset where they
// happened, so a Phoenix crash caused by a hook leaves a trace in vpcore.log. First-chance:
// handled exceptions (our own SEH_TRY blocks) are logged too, at most a few times.
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstdio>
#include "core/log.h"

namespace {
volatile long g_count = 0;

void where(uint64_t a, char* out, size_t n) {
    HMODULE m = nullptr;
    char path[MAX_PATH] = "?";
    if (GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)a, &m) && m) {
        GetModuleFileNameA(m, path, MAX_PATH);
        const char* base = path;
        for (const char* p = path; *p; p++) if (*p == '\\') base = p + 1;
        sprintf_s(out, n, "%s+0x%llx", base, (unsigned long long)(a - (uint64_t)m));
    } else {
        sprintf_s(out, n, "0x%llx", (unsigned long long)a);
    }
}

LONG CALLBACK on_exception(EXCEPTION_POINTERS* e) {
    DWORD code = e->ExceptionRecord->ExceptionCode;
    if (code != EXCEPTION_ACCESS_VIOLATION && code != EXCEPTION_ILLEGAL_INSTRUCTION &&
        code != EXCEPTION_STACK_OVERFLOW && code != 0xC0000409 /* fast fail */ &&
        code != EXCEPTION_INT_DIVIDE_BY_ZERO && code != 0xC0000374 /* heap corruption */)
        return EXCEPTION_CONTINUE_SEARCH;
    if (InterlockedIncrement(&g_count) > 8) return EXCEPTION_CONTINUE_SEARCH;
    char at[300];
    where((uint64_t)e->ExceptionRecord->ExceptionAddress, at, sizeof at);
    uint64_t info = e->ExceptionRecord->NumberParameters > 1 ? e->ExceptionRecord->ExceptionInformation[1] : 0;
#if defined(_M_ARM64)
    // ARM64: the first four argument registers, the link register (the caller, for a leaf), and
    // the stack's return addresses below.
    const CONTEXT* r = e->ContextRecord;
    vp_log("crash? exception %08lx at %s (addr %llx) tid=%lu x0=%llx x1=%llx x2=%llx x3=%llx x8=%llx", code, at, (unsigned long long)info,
           GetCurrentThreadId(), r->X0, r->X1, r->X2, r->X3, r->X8);
    where(r->Lr, at, sizeof at);
    vp_log("crash?   lr %s", at);
    const uint64_t* sp = (const uint64_t*)r->Sp;
#else
    vp_log("crash? exception %08lx at %s (addr %llx) tid=%lu rcx=%llx rdx=%llx r8=%llx r9=%llx", code, at, (unsigned long long)info, GetCurrentThreadId(),
           e->ContextRecord->Rcx, e->ContextRecord->Rdx, e->ContextRecord->R8, e->ContextRecord->R9);
    // return addresses on the stack that point into code
    const uint64_t* sp = (const uint64_t*)e->ContextRecord->Rsp;
#endif
    int shown = 0;
    for (int i = 0; i < 64 && shown < 8; i++) {
        uint64_t v;
        SEH_TRY { v = sp[i]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { break; }
        MEMORY_BASIC_INFORMATION mi;
        if (v < 0x10000 || !VirtualQuery((void*)v, &mi, sizeof mi)) continue;
        if (!(mi.Protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE))) continue;
        where(v, at, sizeof at);
        vp_log("crash?   stack[%d] %s", i, at);
        shown++;
    }
    return EXCEPTION_CONTINUE_SEARCH;
}
}  // namespace

void crashlog_install() { AddVectoredExceptionHandler(1, on_exception); }
