#pragma once
#include <cstdint>
// cb is called as cb(ctx, rcx, rdx, r8, r9, rsp_at_entry) before the hooked function runs.
using prehook_cb = void(__cdecl*)(uintptr_t ctx, uintptr_t a0, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t entry_rsp);
// Returns an executable stub to pass as MinHook's detour; *tramp_slot must receive MinHook's trampoline.
void* make_prehook_stub(void* cb, uintptr_t ctx, void** tramp_slot);
// A stub that goes to cb (same arguments and answer as the hooked function) when the call returns to ret, and to the
// original for every other caller, whose registers all come back untouched: for a function that answers in rax:rdx.
void* make_return_stub(void* cb, void* ret, void** tramp_slot);
