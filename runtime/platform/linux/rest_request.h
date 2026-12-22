// The pieces of Phoenix's REST client that Linux builds inline into every route, so that no function
// is left to call (core/rest.cpp uses them where Windows calls rest_request, Handle::try_current):
// the unstarted request future, and tokio's current runtime handle. cinder-scan checks both layouts
// on each build (scanner/src/finders/rest.rs) and gives the fields rest_opts_size and tokio_context
// only when they hold. Plain memory code: tested in test/rest_request_test.cpp.
#pragma once
#include <cstdint>
#include <cstdlib>
#include <cstring>

namespace linux_rest {

struct Handle { uint64_t tag; void* arc; };   // tokio runtime::Handle (tag 0/1 = flavour, 2 = none)

// Handle::try_current(): the handle in tokio's thread-local Context at cx, with a reference of its own.
//   +0x00 borrow count (RefCell; < 0: borrowed mutably)   +0x08 the current Handle   +0x48 state byte:
//   0 in use, 1 not used yet on this thread, 2 destroyed
inline void current_handle(const uint8_t* cx, Handle* out) {
    *out = {2, nullptr};
    int64_t borrowed;
    Handle h;
    memcpy(&borrowed, cx, 8);
    memcpy(&h, cx + 8, sizeof h);
    if (cx[0x48] > 1 || borrowed < 0 || h.tag > 1 || !h.arc) return;
    __atomic_add_fetch((int64_t*)h.arc, 1, __ATOMIC_RELAXED);   // Arc::clone: the strong count is first
    *out = h;
}

constexpr size_t kFutureOpts = 0x30;   // &RequestOpts in an unstarted request future

// What rest_request returns: a request future that has not started, `size` bytes on Phoenix's heap
// (glibc's malloc). Its state byte, 8 bytes before the end, is 0 (unstarted); the path and opts are
// borrowed until it is dropped. nullptr: out of memory.
inline uint8_t* new_request(size_t size, const void* client_slot, const void* method /*24 bytes*/,
                            const char* path, size_t path_len, const void* opts) {
    if (size < 0x48) return nullptr;
    uint8_t* f = (uint8_t*)calloc(1, size);
    if (!f) return nullptr;
    memcpy(f, method, 24);
    memcpy(f + 0x18, &client_slot, 8);
    memcpy(f + 0x20, &path, 8);
    memcpy(f + 0x28, &path_len, 8);
    memcpy(f + kFutureOpts, &opts, 8);
    // +0x38: Option<&serde_json::Value>, None. Cinder sends its bodies as RequestOpts' raw body.
    return f;
}

}  // namespace linux_rest
