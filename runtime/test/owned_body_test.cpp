// core/owned_body.h, with a stand-in for Discord's side: a static Bytes whose clone is the code Discord 2.0.101989 has
// (Linux), and callers that pass `data` both ways.
#include "core/owned_body.h"
#include <cstdio>
#include <malloc.h>
#include <string>
#include <thread>
#include <vector>

extern "C" {
void static_clone(); void static_clone_and(); void static_clone_other();
extern const owned_body::Vtable static_vt, static_vt_and, static_vt_other, static_vt_order;
void* test_to_vec(void* out, void*, const uint8_t* p, size_t n) { *(std::string*)out = {(const char*)p, n}; return out; }
void* test_to_mut(void* out, void*, const uint8_t* p, size_t n) { *(std::string*)out = "mut " + std::string((const char*)p, n); return out; }
void test_is_unique(); void test_drop();
}
asm(R"(
.text
static_clone:
    movq %rdi, %rax
    movq %rdx, 8(%rdi)
    movq %rcx, 16(%rdi)
    movq $0, 24(%rdi)
    leaq static_vt(%rip), %rcx
    movq %rcx, (%rdi)
    ret
static_clone_and:
    movq %rdi, %rax
    movq %rdx, 8(%rdi)
    movq %rcx, 16(%rdi)
    andq $0, 24(%rdi)
    leaq static_vt_and(%rip), %rcx
    movq %rcx, (%rdi)
    ret
static_clone_other:
    movq %rdi, %rax
    movq %rcx, 8(%rdi)
    movq %rdx, 16(%rdi)
    movq $0, 24(%rdi)
    leaq static_vt_other(%rip), %rcx
    movq %rcx, (%rdi)
    ret
static_clone_order:
    movq %rdi, %rax
    movq %rdx, 8(%rdi)
    movq %rcx, 16(%rdi)
    movq $0, 24(%rdi)
    leaq static_vt_order(%rip), %rcx
    movq %rcx, (%rdi)
    ret
test_is_unique:
    xorl %eax, %eax
    ret
test_drop:
    ret
.section .data.rel.ro,"aw"
.balign 8
static_vt: .quad static_clone, test_to_vec, test_to_mut, test_is_unique, test_drop
static_vt_and: .quad static_clone_and, test_to_vec, test_to_mut, test_is_unique, test_drop
static_vt_other: .quad static_clone_other, test_to_vec, test_to_mut, test_is_unique, test_drop
static_vt_order: .quad static_clone_order, test_is_unique, test_to_vec, test_to_mut, test_drop
.text
)");

static int bad = 0;
static void check(const char* what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what); bad += !pass; }
using owned_body::g_bodies, owned_body::g_bytes;

struct Bytes {   // as Discord holds one
    uint64_t w[4];
    const owned_body::Vtable* vt() const { return (const owned_body::Vtable*)w[0]; }
    std::string text() const { return {(const char*)w[1], (size_t)w[2]}; }
    void* data(bool by_address) { return by_address ? (void*)&w[3] : (void*)w[3]; }
    Bytes clone(bool a) { Bytes b; check("clone returns where it wrote", vt()->clone(&b, data(a), (const uint8_t*)w[1], w[2]) == &b); return b; }
    void drop(bool a) { vt()->drop(data(a), (const uint8_t*)w[1], w[2]); }
};

int main() {
    const std::string page(200000, 'p');
    Bytes b{};
    check("nothing is made before the static Bytes is known", !owned_body::make(b.w, page.data(), page.size()));
    check("another clone isn't taken", !owned_body::learn(&static_vt_other));
    check("nor the functions in another order", !owned_body::learn(&static_vt_order));
    check("the one with `and` is", owned_body::learn(&static_vt_and));
    check("Discord's is", owned_body::learn(&static_vt) && owned_body::g_static == &static_vt);
    for (bool a : {false, true}) {
        printf("-- data %s\n", a ? "by address" : "as the word");
        check("made", owned_body::make(b.w, page.data(), page.size()) && owned_body::is_one(b.w) && b.text() == page && g_bodies == 1 && g_bytes == page.size());
        Bytes c = b.clone(a);
        c.w[1] += 10; c.w[2] = 5;   // (a slice of it)
        b.drop(a);
        check("a clone keeps it", g_bodies == 1 && c.text() == "ppppp");
        check("nobody may write into it", !c.vt()->is_unique(c.data(a)));
        Bytes d = c.clone(a);
        std::string vec, mut;
        c.vt()->to_vec(&vec, c.data(a), (const uint8_t*)c.w[1], c.w[2]);
        check("to_vec copies the part and lets go", vec == "ppppp" && g_bodies == 1);
        d.vt()->to_mut(&mut, d.data(a), (const uint8_t*)d.w[1], d.w[2]);
        check("to_mut does, and the last holder frees it", mut == "mut ppppp" && g_bodies == 0 && g_bytes == 0);
    }
    check("an empty one", owned_body::make(b.w, "", 0) && b.text().empty());
    b.drop(false);
    {
        owned_body::make(b.w, page.data(), page.size());
        std::vector<std::thread> t;
        for (int i = 0; i < 4; i++) {
            Bytes* own = new Bytes;
            b.vt()->clone(own, b.data(true), (const uint8_t*)b.w[1], b.w[2]);
            t.emplace_back([own] {
                for (int k = 0; k < 20000; k++) { Bytes c; own->vt()->clone(&c, own->data(true), (const uint8_t*)own->w[1], own->w[2]); own->drop(false); *own = c; }
                own->drop(false);
                delete own;
            });
        }
        b.drop(false);
        for (std::thread& x : t) x.join();
        check("holders on four threads", g_bodies == 0);
    }
    const size_t before = mallinfo2().uordblks + mallinfo2().hblkhd;
    for (int i = 0; i < 1000; i++) { owned_body::make(b.w, page.data(), page.size()); b.drop(false); }
    const size_t after = mallinfo2().uordblks + mallinfo2().hblkhd;
    printf("     1000 changed pages of 200 KB: %.1f MB more in use\n", after > before ? (double)(after - before) / 1e6 : 0.0);
    check("a day of changed pages leaves nothing", after < before + page.size());
    return bad != 0;
}
