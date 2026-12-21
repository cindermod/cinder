// A hook that declares more stack arguments than its function takes (ARGS20) must leave the caller's
// stack alone. The caller here keeps a Vec {cap, ptr, len} where those extra arguments would be, as
// Phoenix's role menu does (rsp + 0x50), and passes its address; the hook regrows the Vec and then
// calls the original, which must see the new one. Compiled as a tail call, the hook wrote the old
// Vec back first, and Phoenix read the freed items. x86-64 SysV only.
#include <cstdint>
#include <cstdio>

using u64 = uint64_t;
#define ARGS20 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, \
               u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16, u64 a17, u64 a18, u64 a19, u64 a20
#define PASS20 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20
struct R20 { u64 rax, rdx; };

struct Vec { u64 cap, ptr, len; };
static Vec g_seen;

static R20 original(u64, u64, u64 vec) { g_seen = *(Vec*)vec; return {1, 2}; }
R20 (*volatile g_orig)(ARGS20) = (R20(*)(ARGS20))(void*)original;

__attribute__((noinline)) void regrow(void* vec) {
    *(Vec*)vec = {4, 0x2222, 2};
    asm volatile("" ::: "memory");
}

extern "C" R20 hook(ARGS20) {
    regrow((void*)a3);
    return g_orig(PASS20);
}

// The caller: 0x70 bytes of locals, the Vec {1, 0x1111, 1} at rsp + 0x50, no stack arguments.
asm(R"(
.text
.globl caller
caller:
    pushq %rbx
    subq $0x70, %rsp
    movq $1, 0x50(%rsp)
    movq $0x1111, 0x58(%rsp)
    movq $1, 0x60(%rsp)
    leaq 0x50(%rsp), %rdx
    call hook
    addq $0x70, %rsp
    popq %rbx
    ret
)");
extern "C" void caller();

int main() {
    caller();
    bool ok = g_seen.cap == 4 && g_seen.ptr == 0x2222 && g_seen.len == 2;
    printf("%s the original sees the Vec the hook regrew (cap %llu, ptr %#llx, len %llu)\n", ok ? "PASS" : "FAIL",
           (unsigned long long)g_seen.cap, (unsigned long long)g_seen.ptr, (unsigned long long)g_seen.len);
    return ok ? 0 : 1;
}
