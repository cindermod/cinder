// A Bytes {vtable, ptr, len, data} for Discord whose memory is Cinder's and is given back when Discord lets go of it
// (core/http.cpp: a request or response body that Cinder changed). Discord calls the five functions of a Bytes' vtable:
//     clone(out, data, ptr, len)   to_vec(out, data, ptr, len)   to_mut(out, data, ptr, len)   is_unique(data)   drop(data, ptr, len)
// They count who holds the body. Making a Vec or BytesMut of it needs Discord's own allocator, so to_vec and to_mut are
// those of the static Bytes, which copy ptr..len and don't look at data; then the holder that called is gone.
// `data` comes as the word itself or as its address: Rust's optimiser decides, and drop's is not like clone's.
// So the word points to a head that says what it is, and both are looked at.
// Tested without Discord: test/owned_body_test.cpp.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include <new>

namespace owned_body {
using Give = void* (*)(void* out, void* data, const uint8_t* ptr, size_t len);
struct Vtable { Give clone, to_vec, to_mut; bool (*is_unique)(void*); void (*drop)(void*, const uint8_t*, size_t); };

struct alignas(16) Head { uint64_t magic; std::atomic<uint64_t> holders; size_t size; };
constexpr uint64_t kMagic = 0x43696e6465724279ull;   // no address

inline const Vtable* g_static = nullptr;   // of the static Bytes, in Discord
inline std::atomic<size_t> g_bodies{0}, g_bytes{0};   // there now

inline Head* head_of(void* data) {
    uint64_t w;
    memcpy(&w, data, sizeof w);
    return w == kMagic ? (Head*)data : *(uint64_t*)w == kMagic ? (Head*)w : nullptr;
}
inline void release(Head* h) {
    if (!h || h->holders.fetch_sub(1, std::memory_order_acq_rel) != 1) return;
    g_bodies--; g_bytes -= h->size;
    h->magic = 0;
    free(h);
}
inline void drop(void* data, const uint8_t*, size_t) { release(head_of(data)); }
inline void* clone(void* out, void* data, const uint8_t* ptr, size_t len);
inline void* to_vec(void* out, void* data, const uint8_t* ptr, size_t len) {
    Head* h = head_of(data);   // (before out is written: it may be where data is)
    void* r = g_static->to_vec(out, data, ptr, len);
    release(h);
    return r;
}
inline void* to_mut(void* out, void* data, const uint8_t* ptr, size_t len) {
    Head* h = head_of(data);
    void* r = g_static->to_mut(out, data, ptr, len);
    release(h);
    return r;
}
inline bool is_unique(void*) { return false; }   // as the static ones say: who wants to write gets a copy
inline const Vtable g_vtable{clone, to_vec, to_mut, is_unique, drop};
inline void* clone(void* out, void* data, const uint8_t* ptr, size_t len) {
    Head* h = head_of(data);
    h->holders.fetch_add(1, std::memory_order_relaxed);
    const uint64_t b[4] = {(uint64_t)&g_vtable, (uint64_t)ptr, len, (uint64_t)h};
    memcpy(out, b, sizeof b);
    return out;
}

// Whether the static Bytes' functions are in the order of the list above, and take their arguments so (Linux x86-64). clone:
//     mov rax, rdi; mov [rdi+8], rdx; mov [rdi+10h], rcx; <[rdi+18h] = 0>; lea rcx, [vtable]; mov [rdi], rcx; ret
// is_unique says no (xor eax, eax; ret), and drop does nothing (ret).
inline bool learn(const void* static_vtable) {
    const Vtable* v = (const Vtable*)static_vtable;
    const uint8_t* c = (const uint8_t*)v->clone;
    static const uint8_t args[] = {0x48, 0x89, 0xF8, 0x48, 0x89, 0x57, 0x08, 0x48, 0x89, 0x4F, 0x10}, end[] = {0x48, 0x89, 0x0F, 0xC3};
    static const uint8_t no[] = {0x31, 0xC0, 0xC3};
    if (memcmp(c, args, sizeof args) || memcmp((const void*)v->is_unique, no, sizeof no) || *(const uint8_t*)v->drop != 0xC3) return false;
    for (int lea : {16, 19}) {
        int32_t to;
        memcpy(&to, c + lea + 3, 4);
        if (c[lea] == 0x48 && c[lea + 1] == 0x8D && c[lea + 2] == 0x0D && c + lea + 7 + to == (const uint8_t*)v && !memcmp(c + lea + 7, end, sizeof end)) {
            g_static = v;
            return true;
        }
    }
    return false;
}

// Whether b is one of these (a changed body that is changed again).
inline bool is_one(const uint64_t* b) { return b[0] == (uint64_t)&g_vtable; }

// Puts a copy of text in b; what was there has been dropped. False: out of memory, or nothing learned.
inline bool make(uint64_t* b, const char* text, size_t len) {
    if (!g_static) return false;
    void* at = malloc(sizeof(Head) + len);
    if (!at) return false;
    Head* h = new (at) Head{kMagic, {1}, len};
    memcpy((char*)(h + 1), text, len);
    g_bodies++; g_bytes += len;
    b[0] = (uint64_t)&g_vtable; b[1] = (uint64_t)(h + 1); b[2] = len; b[3] = (uint64_t)h;
    return true;
}
}  // namespace owned_body
