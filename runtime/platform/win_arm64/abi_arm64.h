#pragma once
// Windows on ARM64: calling Phoenix's AArch64 Rust functions and hooking them from detours written in
// the Windows x64 shape (out pointer first). The thunks are in abi_arm64.asm; see there and
// docs/mac-ui-abi.md ("sret") for the convention. Also the fault guard and safe reads the ports use
// where the macOS code has mac_guarded / mac_safe_read.
#include <cstddef>
#include <cstdint>
#include <type_traits>

extern "C" {
// Calls fn(a0..a5) with out in x8: for a function returning through x8 (one call, no thunk slot).
void cinder_call_sret(void* fn, void* out, const void* a0 = nullptr, const void* a1 = nullptr,
                      const void* a2 = nullptr, const void* a3 = nullptr, const void* a4 = nullptr,
                      const void* a5 = nullptr);
}

// Integer or pointer arguments for cinder_call_sret.
template <class T>
inline const void* arm64_word(T v) {
    if constexpr (std::is_pointer_v<T>) return (const void*)v;
    else return (const void*)(uintptr_t)v;
}
template <class... A>
inline void arm64_call_sret(void* fn, void* out, A... a) {
    static_assert(sizeof...(A) <= 6, "cinder_call_sret passes up to six arguments");
    cinder_call_sret(fn, out, arm64_word(a)...);
}

// A function pointer of the Windows shape fn(out, a0..a6) that calls target with out in x8 and
// a0..a6 in x0..x6. nullptr when all 64 slots are used.
void* arm64_sret_thunk(void* target);
// How many of the 64 are still free (to check that all a part needs are there before it takes one).
int arm64_sret_thunks_left();
// The address to hook a function returning through x8 with: it enters c_fn(out, x0..x6). nullptr
// when all 16 slots are used. A hook's original (the trampoline) is then called through
// arm64_sret_thunk(trampoline) or cinder_call_sret.
void* arm64_sret_entry(void* c_fn);
// Hooks a function that returns through x8 (cinder_symbol(name)) with c_fn(out, x0..x6); *orig
// becomes a Windows-shaped thunk to the original, set before the hook is enabled.
bool arm64_hook_sret(const char* name, void* c_fn, void** orig);

// Runs fn(ctx) under SEH. False if it faulted (or a Rust panic unwound into it); after a false
// return the callee's state is unknown: stop calling into that part.
bool arm64_guarded(void (*fn)(void*), void* ctx);
template <class F>
bool arm64_guarded(F&& f) {
    using T = std::remove_reference_t<F>;
    return arm64_guarded([](void* p) { (*(T*)p)(); }, (void*)&f);
}
// Copies n bytes that may be unmapped: false instead of a crash.
bool arm64_safe_read(void* dst, const void* src, size_t n);
// Phoenix's image (base .. base + SizeOfImage), for telling code and data pointers apart.
bool arm64_exe_range(uint8_t** lo, uint8_t** hi);
// The drop (vtable slot 4) of a bytes::Bytes {vtable, ptr, len, data} at b, or nullptr unless the
// vtable and its drop both lie in Phoenix's image and are readable (as core/http.cpp's bytes_drop
// does on x64): an offset that is wrong on some build leaves the Bytes alone instead of calling
// through a stray pointer.
void* arm64_bytes_drop_checked(const uint64_t* b);

// bytes' STATIC_VTABLE (its clone and drop do nothing), decoded from bytes_static_clone's
// `adrp x9; add x9, x9, #o` and checked by its slot 0 being the clone: replaced payloads and bodies
// are Bytes over Cinder's buffers with it. nullptr if not found.
const void* arm64_bytes_static_vtable();

// What Cinder's Phoenix hooks do on Windows ARM64 (CINDER_ARM64_HOOKS): off (the default until one
// run on an ARM64 PC has been seen), passthru (hooked, forward only, and log counts and kinds, never
// contents) or on.
enum class Arm64Hooks { off, passthru, on };
Arm64Hooks arm64_hooks_mode();
