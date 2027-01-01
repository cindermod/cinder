// core/return_stub.cpp: one call of a function goes to the callback, by where it returns to; every other caller
// reaches the original with its registers, and gets both halves of a 16-byte answer.
//   sh test/return_stub_test.sh   (from runtime/; Linux x64)
#include <windows.h>
#include <cstdint>
#include <cstdio>
#include "core/prehook.h"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

struct Two { uint64_t a, b; };
extern "C" {
Two stub_site(uint64_t store, void* fn);    // two functions that call fn(store), as Discord's two callers
Two stub_other(uint64_t store, void* fn);
extern uint8_t stub_site_ret[];
}
__asm__(
    ".text\n.globl stub_site, stub_other, stub_site_ret\n"
    "stub_site: sub $8, %rsp\n call *%rsi\nstub_site_ret: add $8, %rsp\n ret\n"
    "stub_other: sub $8, %rsp\n call *%rsi\n add $8, %rsp\n ret\n");

static uint64_t g_store = 0;
static int g_orig = 0, g_cb = 0;
static Two original(uint64_t store) { g_orig++; g_store = store; return {5, 7}; }
static uint64_t callback(uint64_t store) { g_cb++; g_store = store; return 0; }

int main() {
    void* trampoline = nullptr;
    void* stub = make_return_stub((void*)&callback, stub_site_ret, &trampoline);
    CHECK(stub != nullptr);
    if (!stub) return 1;
    trampoline = (void*)&original;   // (MinHook fills it in after the stub is made)
    Two r = stub_site(0x51, stub);
    CHECK(r.a == 0 && g_cb == 1 && g_orig == 0 && g_store == 0x51);
    r = stub_other(0x52, stub);
    CHECK(r.a == 5 && r.b == 7 && g_cb == 1 && g_orig == 1 && g_store == 0x52);
    printf("return_stub_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
