// make_return_stub (core/prehook.h). In a file of its own because Linux uses it too: the stub changes rax alone, which
// carries no argument in either calling convention, and jumps, so the stack and the return address stay.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <initializer_list>
#include "core/prehook.h"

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
