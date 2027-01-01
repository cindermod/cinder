#pragma once
// A message, edit, forum post or slash command that must not go (js/cinder.js answers "{}" for it, core/http_guard.h):
// instead of sending "{}", which Discord turns down, encode_body() itself ends in an error. Phoenix then makes no request,
// and shows the message as failed. Phoenix doesn't try such an error again (its retries are for two network errors only).
//
// The error is the one encode_body() gives when the JSON can't be written: a kind (9) and a String {cap, ptr, len} with the
// reason. An empty String owns no memory, so nothing has to be allocated for it. Its place is read from encode_body()'s own
// code: the last thing that path does is
//     mov [rsi+18h], rax ; movups [rsi+8], xmm0 ; mov qword [rsi], 9        (rsi: the result)
// The same on Windows 2.0.102154, 2.0.102170 and 2.0.102344. Where it isn't there exactly once (Linux, or a build that
// changed), the request goes out as "{}", as before.
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace http_refuse {
constexpr int64_t kTextError = 9;
constexpr size_t kCodeSize = 0x497;   // encode_body()'s length on the builds above

inline bool has_text_error(const uint8_t* code, size_t size) {
    static const uint8_t want[] = {0x48, 0x89, 0x46, 0x18, 0x0F, 0x11, 0x46, 0x08, 0x48, 0xC7, 0x06, (uint8_t)kTextError, 0, 0, 0};
    int found = 0;
    for (size_t i = 0; i + sizeof want <= size; i++) found += !memcmp(code + i, want, sizeof want);
    return found == 1;
}

// Turns encode_body()'s result into that error. The body is the caller's to drop first. The content type that came with it
// (a few bytes) is left alone: it isn't worth trusting one more offset for.
inline void make_error(int64_t* out) {
    out[0] = kTextError;
    out[1] = 0;   // cap
    out[2] = 1;   // ptr: Rust's empty String
    out[3] = 0;   // len
}
}  // namespace http_refuse
