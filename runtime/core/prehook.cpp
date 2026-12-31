// Register-preserving "pre" hook: run a C callback on entry, then continue into the
// original function through its MinHook trampoline. Nothing about the hooked
// function's signature needs to be known (float args in xmm0-3 survive too).
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <initializer_list>
#include "core/prehook.h"

// Machine-code stub:
//   push rcx/rdx/r8/r9; sub rsp,0x78 (0x30 call frame + 4 xmm saves; rsp stays 16-aligned at the call)
//   save xmm0-3; call cb(ctx, rcx, rdx, r8, r9, entry rsp); restore everything; jmp [trampoline]
void* make_prehook_stub(void* cb, uintptr_t id, void** target_trampoline_slot) {
    uint8_t* m = (uint8_t*)VirtualAlloc(nullptr, 160, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!m) return nullptr;
    uint8_t* p = m;
    auto emit = [&](std::initializer_list<uint8_t> b) { for (uint8_t x : b) *p++ = x; };
    auto emit64 = [&](uint64_t v) { memcpy(p, &v, 8); p += 8; };
    emit({0x51, 0x52, 0x41, 0x50, 0x41, 0x51});                 // push rcx, rdx, r8, r9
    emit({0x48, 0x83, 0xEC, 0x78});                             // sub rsp, 0x78
    emit({0xF3, 0x0F, 0x7F, 0x44, 0x24, 0x30});                 // movdqu [rsp+0x30], xmm0
    emit({0xF3, 0x0F, 0x7F, 0x4C, 0x24, 0x40});                 // movdqu [rsp+0x40], xmm1
    emit({0xF3, 0x0F, 0x7F, 0x54, 0x24, 0x50});                 // movdqu [rsp+0x50], xmm2
    emit({0xF3, 0x0F, 0x7F, 0x5C, 0x24, 0x60});                 // movdqu [rsp+0x60], xmm3
    emit({0x4C, 0x89, 0x4C, 0x24, 0x20});                       // mov [rsp+0x20], r9   (arg 5 = orig r9)
    emit({0x48, 0x8D, 0x84, 0x24, 0x98, 0x00, 0x00, 0x00});     // lea rax, [rsp+0x98]  (rsp at function entry)
    emit({0x48, 0x89, 0x44, 0x24, 0x28});                       // mov [rsp+0x28], rax  (arg 6)
    emit({0x4D, 0x89, 0xC1});                                   // mov r9, r8
    emit({0x49, 0x89, 0xD0});                                   // mov r8, rdx
    emit({0x48, 0x89, 0xCA});                                   // mov rdx, rcx
    emit({0x48, 0xB9}); emit64(id);                             // mov rcx, id
    emit({0x48, 0xB8}); emit64((uint64_t)cb);                   // mov rax, cb
    emit({0xFF, 0xD0});                                         // call rax
    emit({0xF3, 0x0F, 0x6F, 0x44, 0x24, 0x30});                 // movdqu xmm0, [rsp+0x30]
    emit({0xF3, 0x0F, 0x6F, 0x4C, 0x24, 0x40});
    emit({0xF3, 0x0F, 0x6F, 0x54, 0x24, 0x50});
    emit({0xF3, 0x0F, 0x6F, 0x5C, 0x24, 0x60});
    emit({0x48, 0x83, 0xC4, 0x78});                             // add rsp, 0x78
    emit({0x41, 0x59, 0x41, 0x58, 0x5A, 0x59});                 // pop r9, r8, rdx, rcx
    emit({0x48, 0xB8}); emit64((uint64_t)target_trampoline_slot); // mov rax, &trampoline
    emit({0xFF, 0x20});                                         // jmp [rax]
    DWORD old; VirtualProtect(m, 160, PAGE_EXECUTE_READ, &old);
    FlushInstructionCache(GetCurrentProcess(), m, 160);
    return m;
}

// mov rax, ret; cmp [rsp], rax; jne other; mov rax, cb; jmp rax; other: mov rax, slot; jmp [rax]
void* make_return_stub(void* cb, void* ret, void** target_trampoline_slot) {
    uint8_t* m = (uint8_t*)VirtualAlloc(nullptr, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!m) return nullptr;
    uint8_t* p = m;
    auto emit = [&](std::initializer_list<uint8_t> b) { for (uint8_t x : b) *p++ = x; };
    auto emit64 = [&](uint64_t v) { memcpy(p, &v, 8); p += 8; };
    emit({0x48, 0xB8}); emit64((uint64_t)ret);                    // mov rax, ret
    emit({0x48, 0x39, 0x04, 0x24});                               // cmp [rsp], rax
    emit({0x75, 0x0C});                                           // jne +12
    emit({0x48, 0xB8}); emit64((uint64_t)cb);                     // mov rax, cb
    emit({0xFF, 0xE0});                                           // jmp rax
    emit({0x48, 0xB8}); emit64((uint64_t)target_trampoline_slot); // mov rax, &trampoline
    emit({0xFF, 0x20});                                           // jmp [rax]
    DWORD old; VirtualProtect(m, 64, PAGE_EXECUTE_READ, &old);
    FlushInstructionCache(GetCurrentProcess(), m, 64);
    return m;
}
