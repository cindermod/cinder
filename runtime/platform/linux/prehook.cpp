// Register-preserving "pre" hook for System V x86-64 (core/prehook.cpp is Win64's): run a C callback on
// entry, then continue into the original function through its MinHook trampoline. Nothing about the
// hooked function's signature needs to be known: every register that can carry an argument, integer or
// float, comes through, and so do rax (the number of vector registers of a variadic call) and r10 (a
// closure's environment); the stack above is not touched.
#include <windows.h>
#include <sys/mman.h>
#include <cstdint>
#include <cstring>
#include <initializer_list>
#include "core/prehook.h"

// Machine-code stub:
//   push rdi/rsi/rdx/rcx/r8/r9, rax, r10; sub rsp,0x88 (8 xmm saves; rsp is 16-aligned at the call)
//   save xmm0-7 (xmm0 at entry rsp - 0xc8: kPrehookXmm0); call cb(ctx, rdi, rsi, rdx, rcx, entry rsp); restore everything; jmp [trampoline]
// The saved arguments are at entry rsp - 8 (the first) to - 0x30 (the sixth): one the callback changes
// there is what the function gets.
void* make_prehook_stub(void* cb, uintptr_t id, void** target_trampoline_slot) {
    constexpr size_t kSize = 4096;
    void* m = mmap(nullptr, kSize, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (m == MAP_FAILED) return nullptr;
    uint8_t* p = (uint8_t*)m;
    auto emit = [&](std::initializer_list<uint8_t> b) { for (uint8_t x : b) *p++ = x; };
    auto emit64 = [&](uint64_t v) { memcpy(p, &v, 8); p += 8; };
    emit({0x57, 0x56, 0x52, 0x51, 0x41, 0x50, 0x41, 0x51});      // push rdi, rsi, rdx, rcx, r8, r9
    emit({0x50, 0x41, 0x52});                                    // push rax, r10
    emit({0x48, 0x81, 0xEC, 0x88, 0x00, 0x00, 0x00});            // sub rsp, 0x88
    for (uint8_t i = 0; i < 8; i++)
        emit({0x0F, 0x29, (uint8_t)(0x44 | i << 3), 0x24, (uint8_t)(i * 0x10)});   // movaps [rsp+i*0x10], xmm<i>
    emit({0x49, 0x89, 0xC8});                                    // mov r8, rcx
    emit({0x48, 0x89, 0xD1});                                    // mov rcx, rdx
    emit({0x48, 0x89, 0xF2});                                    // mov rdx, rsi
    emit({0x48, 0x89, 0xFE});                                    // mov rsi, rdi
    emit({0x4C, 0x8D, 0x8C, 0x24, 0xC8, 0x00, 0x00, 0x00});      // lea r9, [rsp+0xc8]  (rsp at function entry)
    emit({0x48, 0xBF}); emit64(id);                              // mov rdi, id
    emit({0x48, 0xB8}); emit64((uint64_t)cb);                    // mov rax, cb
    emit({0xFF, 0xD0});                                          // call rax
    for (uint8_t i = 0; i < 8; i++)
        emit({0x0F, 0x28, (uint8_t)(0x44 | i << 3), 0x24, (uint8_t)(i * 0x10)});   // movaps xmm<i>, [rsp+i*0x10]
    emit({0x48, 0x81, 0xC4, 0x88, 0x00, 0x00, 0x00});            // add rsp, 0x88
    emit({0x41, 0x5A, 0x58});                                    // pop r10, rax
    emit({0x41, 0x59, 0x41, 0x58, 0x59, 0x5A, 0x5E, 0x5F});      // pop r9, r8, rcx, rdx, rsi, rdi
    emit({0x49, 0xBB}); emit64((uint64_t)target_trampoline_slot);  // mov r11, &trampoline
    emit({0x41, 0xFF, 0x23});                                    // jmp [r11]
    if (mprotect(m, kSize, PROT_READ | PROT_EXEC) != 0) { munmap(m, kSize); return nullptr; }
    return m;
}
