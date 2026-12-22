// platform/linux/rest_request.h: the request future Cinder builds itself on Linux, and reading
// tokio's current handle from its thread-local Context.
#include "platform/linux/rest_request.h"
#include <cstdio>

static int failed = 0;
#define CHECK(x) do { if (!(x)) { printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #x); failed++; } } while (0)

static uint64_t at(const uint8_t* p, size_t off) { uint64_t v; memcpy(&v, p + off, 8); return v; }

int main() {
    using namespace linux_rest;
    {   // the future: arguments where Phoenix reads them, everything else 0 (state byte included)
        const size_t size = 0x1f10;
        void* slot = &failed;
        uint8_t method[24] = {4};
        const char path[] = "/channels/1/messages/2";
        char opts[8];
        uint8_t* f = new_request(size, &slot, method, path, sizeof path - 1, opts);
        CHECK(f != nullptr);
        CHECK(((uintptr_t)f & 7) == 0);
        CHECK(!memcmp(f, method, 24));
        CHECK(at(f, 0x18) == (uint64_t)&slot);
        CHECK(at(f, 0x20) == (uint64_t)path && at(f, 0x28) == sizeof path - 1);
        CHECK(at(f, 0x30) == (uint64_t)opts);
        bool zero = true;
        for (size_t i = 0x38; i < size; i++) zero = zero && f[i] == 0;
        CHECK(zero);
        free(f);
        CHECK(new_request(0x40, &slot, method, path, 1, opts) == nullptr);   // no room for the state byte
    }
    {   // the current handle: cloned only from a context in use that holds one
        int64_t strong = 5;
        uint8_t cx[0x50];
        auto set = [&](int64_t borrow, uint64_t tag, void* arc, uint8_t state) {
            memset(cx, 0xee, sizeof cx);
            memcpy(cx, &borrow, 8); memcpy(cx + 8, &tag, 8); memcpy(cx + 16, &arc, 8);
            cx[0x48] = state;
        };
        Handle h;
        for (uint64_t tag = 0; tag < 2; tag++) {
            set(0, tag, &strong, 0);
            int64_t before = strong;
            current_handle(cx, &h);
            CHECK(h.tag == tag && h.arc == &strong && strong == before + 1);
        }
        int64_t before = strong;
        set(1, 0, &strong, 0);   // borrowed for reading: fine
        current_handle(cx, &h);
        CHECK(h.tag == 0 && strong == ++before);
        struct { int64_t borrow; uint64_t tag; void* arc; uint8_t state; } none[] = {
            {0, 2, &strong, 0},      // no runtime on this thread
            {0, 2, nullptr, 1},      // never used on this thread
            {0, 0, &strong, 2},      // destroyed (thread ending)
            {-1, 0, &strong, 0},     // being changed
            {0, 7, &strong, 0},      // not a flavour tokio has
            {0, 0, nullptr, 0},
        };
        for (auto& n : none) {
            set(n.borrow, n.tag, n.arc, n.state);
            current_handle(cx, &h);
            CHECK(h.tag == 2 && h.arc == nullptr);
        }
        CHECK(strong == before);
    }
    printf(failed ? "%d failed\n" : "rest_request: ok\n", failed);
    return failed != 0;
}
