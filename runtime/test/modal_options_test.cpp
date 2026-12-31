// ui/modal_options.h: Cinder opens its windows without the byte that keeps one above all others, and only when Phoenix's
// closure is the known one. Built and run by test/modal_options_test.sh.
#include <cstdio>
#include <vector>
#include <sys/mman.h>
#include "ui/modal_options.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

using Bytes = std::vector<uint8_t>;
static uint8_t* g_page = nullptr;
static size_t g_used = 0;
static ModalOptionsFn code(const Bytes& b) {
    uint8_t* p = g_page + g_used;
    memcpy(p, b.data(), b.size());
    g_used += 0x80;
    return (ModalOptionsFn)(void*)p;
}
static ModalOptionsVtable vtable(const Bytes& b) { return {nullptr, 0, 1, code(b)}; }

int main() {
#ifndef __x86_64__
    puts("SKIP: the code it runs is for x86-64");
    return 0;
#endif
    g_page = (uint8_t*)mmap(nullptr, 0x2000, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (g_page == MAP_FAILED) { puts("SKIP: no page to run code in"); return 0; }
    memset(g_page, 0xCC, 0x2000);

    // 2.0.102204's closure sets rbx + 0x168 after its copy
    const Bytes set{0xC6, 0x83, 0x68, 0x01, 0, 0, 1};
    CHECK(modal_options_flag(set.data(), set.size()) == 0x168);
    Bytes no = set; no[6] = 0;
    CHECK(modal_options_flag(no.data(), no.size()) == -1);               // sets it to 0
    const Bytes two{0xC6, 0x83, 0x68, 0x01, 0, 0, 1, 0xC6, 0x83, 0x5F, 0x01, 0, 0, 1};
    CHECK(modal_options_flag(two.data(), two.size()) == -1);             // two of them: not known which
    CHECK(modal_options_flag(set.data(), 6) == -1);                      // cut off
    const Bytes far{0xC6, 0x83, 0x68, 0x01, 1, 0, 1};
    CHECK(modal_options_flag(far.data(), far.size()) == -1);
    const Bytes sib{0xC6, 0x84, 0x24, 0x68, 0x01, 0, 0, 1};              // [rsp + ...]: its own stack
    CHECK(modal_options_flag(sib.data(), sib.size()) == -1);

    // push rbx; mov rbx, rdi; mov rsi, rdx; mov ecx, 0x170; rep movsb; mov byte [rbx + 0x168], 1; mov rax, rbx; pop rbx; ret
    const Bytes whole{0x53, 0x48, 0x89, 0xFB, 0x48, 0x89, 0xD6, 0xB9, 0x70, 0x01, 0, 0, 0xF3, 0xA4,
                      0xC6, 0x83, 0x68, 0x01, 0, 0, 1, 0x48, 0x89, 0xD8, 0x5B, 0xC3};
    ModalOptionsVtable known = vtable(whole);
    const ModalOptionsVtable* plain = modal_options_vtable(&known);
    CHECK(plain && plain != &known);
    if (plain) {
        CHECK(!plain->drop && !plain->size && plain->align == 1);
        uint8_t in[0x170], out[0x180];
        for (size_t i = 0; i < sizeof in; i++) in[i] = (uint8_t)(i * 7 + 3);
        in[0x168] = 0;
        memset(out, 0xEE, sizeof out);
        CHECK(plain->call(out, (void*)1, in) == out);
        CHECK(!memcmp(out, in, sizeof in));                               // the defaults, nothing else
        CHECK(out[0x170] == 0xEE);
    }

    // Anything else: Phoenix's own is used
    CHECK(!modal_options_vtable(nullptr));
    ModalOptionsVtable odd = known; odd.size = 8;
    CHECK(!modal_options_vtable(&odd));
    odd = known; odd.drop = g_page;
    CHECK(!modal_options_vtable(&odd));
    odd = known; odd.call = nullptr;
    CHECK(!modal_options_vtable(&odd));
    ModalOptionsVtable copy = vtable({0x53, 0x48, 0x89, 0xF8, 0x5B, 0xC3});           // sets nothing
    CHECK(!modal_options_vtable(&copy));
    ModalOptionsVtable next = vtable({0x53, 0x5B, 0xC3, 0xC6, 0x83, 0x68, 0x01, 0, 0, 1, 0x5B, 0xC3});   // the next function does
    CHECK(!modal_options_vtable(&next));
    ModalOptionsVtable endless = vtable(Bytes(0x40, 0x90));
    CHECK(!modal_options_vtable(&endless));

    printf("modal options: %d of %d checks passed\n", g_checks - g_failed, g_checks);
    return g_failed != 0;
}
