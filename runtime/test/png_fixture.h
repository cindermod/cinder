#pragma once
// PNG pictures of one colour for tests, and the parts to make broken ones.
#include <algorithm>
#include <cstdint>
#include <string>
#include "core/zip_read.h"

namespace png_fixture {
static std::string be(uint32_t v) { return {(char)(v >> 24), (char)(v >> 16), (char)(v >> 8), (char)v}; }
static std::string le(uint32_t v, int n) { std::string s; for (int i = 0; i < n; i++) s += (char)(v >> (8 * i)); return s; }
static std::string part(const std::string& kind, const std::string& body) { return be((uint32_t)body.size()) + kind + body + be(userplugins::crc32(kind + body)); }
static std::string stored(const std::string& rows) {     // zlib, not compressed
    std::string z = "\x78\x01";
    for (size_t at = 0; at < rows.size() || !at;) {
        const size_t n = std::min<size_t>(rows.size() - at, 65535);
        z += (char)(at + n == rows.size()) + le((uint32_t)n, 2) + le((uint32_t)~n, 2) + rows.substr(at, n);
        at += n ? n : 1;
    }
    uint32_t a = 1, b = 0;
    for (unsigned char c : rows) a = (a + c) % 65521, b = (b + a) % 65521;
    return z + be(b << 16 | a);
}
static const std::string kSig("\x89PNG\r\n\x1a\n", 8);
static std::string head(uint32_t w, uint32_t h, int depth = 8, int color = 6, int lace = 0) {
    return part("IHDR", be(w) + be(h) + std::string{(char)depth, (char)color, 0, 0, (char)lace});
}
static std::string rows(uint32_t w, uint32_t h, const std::string& pixel) {
    std::string row(1, '\0'), all;
    for (uint32_t x = 0; x < w; x++) row += pixel;
    for (uint32_t y = 0; y < h; y++) all += row;
    return all;
}
static std::string png(uint32_t w, uint32_t h, const std::string& pixel = "\xff\x80\x10\xff") {
    return kSig + head(w, h) + part("IDAT", stored(rows(w, h, pixel))) + part("IEND", "");
}
}  // namespace png_fixture
