#pragma once
#include <cstdint>
// cb is called as cb(ctx, a0, a1, a2, a3, rsp_at_entry) before the hooked function runs: a0 to a3 are its
// first four integer arguments (rcx, rdx, r8, r9 on Windows; rdi, rsi, rdx, rcx on Linux). They are saved
// below the return address, the first at rsp_at_entry - 8, the second at - 0x10 and so on, and restored
// from there: one that cb changes there is what the function gets. A stack argument is at another place
// on each system (Windows has four slots of shadow space first).
using prehook_cb = void(__cdecl*)(uintptr_t ctx, uintptr_t a0, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t entry_rsp);
#ifdef __linux__
// xmm0 on entry is saved at rsp_at_entry - kPrehookXmm0 and restored from there, xmm1 16 bytes further, up to xmm7.
constexpr intptr_t kPrehookXmm0 = 0xc8;
#endif
// Returns an executable stub to pass as MinHook's detour; *tramp_slot must receive MinHook's trampoline.
void* make_prehook_stub(void* cb, uintptr_t ctx, void** tramp_slot);
