// ui/gif_frames.cpp: GIFs made here, against the pictures they were made from, and files that mean harm.
#include "ui/gif_frames.h"
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <random>
#include <sstream>

static int g_checks = 0, g_fail = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s failed\n", __LINE__, #c); } } while (0)

using Bytes = std::string;
static void u8(Bytes& b, int v) { b += (char)v; }
static void u16(Bytes& b, int v) { u8(b, v & 255); u8(b, v >> 8); }

static Bytes blocks(const Bytes& data) {
    Bytes out;
    for (size_t at = 0; at < data.size(); at += 255) { const Bytes part = data.substr(at, 255); u8(out, (int)part.size()); out += part; }
    u8(out, 0);
    return out;
}
// Codes of a fixed list, as `min` and what is used so far say how long they are.
struct Codes {
    Bytes out;
    uint32_t have = 0;
    int n = 0;
    void put(int code, int size) { have |= (uint32_t)code << n; n += size; while (n >= 8) { u8(out, have & 255); have >>= 8; n -= 8; } }
    Bytes end() { if (n) u8(out, have & 255); have = 0, n = 0; return out; }
};
static Bytes lzw(const std::vector<uint8_t>& px, int min) {
    const int clear = 1 << min;
    Codes c;
    std::map<std::pair<int, int>, int> known;
    int used = clear + 2, size = min + 1, cur = -1;
    c.put(clear, size);
    for (uint8_t p : px) {
        if (cur < 0) { cur = p; continue; }
        if (auto k = known.find({cur, p}); k != known.end()) { cur = k->second; continue; }
        c.put(cur, size);
        known[{cur, p}] = used++;
        if (used > 1 << size && size < 12) size++;
        if (used == 4096) { c.put(clear, size); known.clear(); used = clear + 2, size = min + 1; }
        cur = p;
    }
    if (cur >= 0) c.put(cur, size);
    c.put(clear + 1, size);
    Bytes out;
    u8(out, min);
    return out + blocks(c.end());
}

struct F {
    int x = 0, y = 0, w = 4, h = 3, delay = 5, dispose = 0, clear = -1;
    bool interlaced = false, own = false;
    std::vector<uint8_t> px;
};
static Bytes colours(int n, int shade) { Bytes b; for (int i = 0; i < n; i++) { u8(b, i); u8(b, 255 - i); u8(b, shade); } return b; }
static Bytes head(int w, int h) { Bytes b = "GIF89a"; u16(b, w); u16(b, h); u8(b, 0xf7); u8(b, 0); u8(b, 0); return b + colours(256, 7); }
static Bytes frame(const F& f) {
    Bytes b;
    u8(b, 0x21); u8(b, 0xf9); u8(b, 4); u8(b, f.dispose << 2 | (f.clear >= 0)); u16(b, f.delay); u8(b, std::max(f.clear, 0)); u8(b, 0);
    u8(b, 0x2c); u16(b, f.x); u16(b, f.y); u16(b, f.w); u16(b, f.h); u8(b, (f.interlaced ? 0x40 : 0) | (f.own ? 0x87 : 0));
    if (f.own) b += colours(256, 99);
    std::vector<uint8_t> px = f.px;
    if (f.interlaced) {
        px.clear();
        for (auto [from, step] : {std::pair{0, 8}, {4, 8}, {2, 4}, {1, 2}})
            for (int y = from; y < f.h; y += step) px.insert(px.end(), f.px.begin() + y * f.w, f.px.begin() + (y + 1) * f.w);
    }
    return b + lzw(px, 8);
}
static Bytes gif(int w, int h, const std::vector<F>& all) { Bytes b = head(w, h); for (const F& f : all) b += frame(f); return b + ";"; }
static std::string open(GifFrames& g, Bytes b, const GifLimits& l = {}) { return g.open(std::make_shared<const std::string>(std::move(b)), l); }

// What should be seen, worked out the slow way.
static std::vector<std::vector<uint8_t>> expected(int w, int h, const std::vector<F>& all) {
    std::vector<uint8_t> now((size_t)w * h * 4, 0);
    std::vector<std::vector<uint8_t>> out;
    for (const F& f : all) {
        const auto before = now;
        auto each = [&](auto what) { for (int y = 0; y < f.h; y++) for (int x = 0; x < f.w; x++) if (f.x + x < w && f.y + y < h) what(((size_t)(f.y + y) * w + f.x + x) * 4, f.px[(size_t)y * f.w + x]); };
        each([&](size_t at, int c) { if (c != f.clear) { now[at] = f.own ? 99 : 7; now[at + 1] = (uint8_t)(255 - c); now[at + 2] = (uint8_t)c; now[at + 3] = 255; } });
        out.push_back(now);
        each([&](size_t at, int) { for (size_t k = 0; k < 4; k++) if (f.dispose == 2) now[at + k] = 0; else if (f.dispose == 3) now[at + k] = before[at + k]; });
    }
    return out;
}

static std::mt19937 rnd(1);
static int upto(int n) { return (int)(rnd() % (unsigned)(n + 1)); }

static void pictures() {
    for (int round = 0; round < 300; round++) {
        const int w = 1 + upto(round % 20 ? 40 : 300), h = 1 + upto(round % 20 ? 40 : 200);
        std::vector<F> all;
        for (int i = 0, n = 1 + upto(6); i < n; i++) {
            F f;
            f.x = upto(w), f.y = upto(h), f.w = 1 + upto(w), f.h = 1 + upto(h);   // (parts reach out of the picture)
            f.delay = upto(20), f.dispose = upto(3), f.clear = upto(1) ? upto(255) : -1, f.interlaced = upto(1), f.own = upto(1);
            const int kinds = upto(2) ? upto(5) : 255;                             // long runs, and noise that fills the table
            for (int k = 0; k < f.w * f.h; k++) f.px.push_back((uint8_t)upto(kinds));
            all.push_back(f);
        }
        GifFrames g;
        CHECK(open(g, gif(w, h, all)).empty());
        CHECK(g.w() == w && g.h() == h && g.count() == (int)all.size() && g.at() == -1);
        const auto want = expected(w, h, all);
        bool same = true;
        for (int turn = 0; turn < 2; turn++) for (size_t i = 0; i < all.size(); i++)
            same = same && g.next() && g.at() == (int)i && g.bgra() == want[i] && g.delay_ms() == (all[i].delay < 2 ? 100 : all[i].delay * 10);
        CHECK(same);
    }
}

static F plain(int w, int h, uint8_t c = 1) { F f; f.w = w, f.h = h, f.px.assign((size_t)w * h, c); return f; }

static void limits() {
    GifFrames g;
    CHECK(!g.next() && g.count() == 0 && g.delay_ms() == 100);
    CHECK(g.open(nullptr) == "not a GIF" && open(g, "") == "not a GIF" && open(g, "\x89PNG") == "not a GIF");
    CHECK(open(g, gif(1280, 720, {plain(4, 3)})).empty() && g.memory() < 1280 * 720 * 4 + 1000);
    CHECK(open(g, gif(1281, 720, {plain(4, 3)})) == "the GIF is larger than 1280 x 720 pixels" && !g.next());   // and nothing of the one before is left
    CHECK(!open(g, gif(1280, 721, {plain(4, 3)})).empty() && !open(g, gif(65535, 65535, {plain(4, 3)})).empty());
    CHECK(!open(g, gif(0, 5, {plain(4, 3)})).empty() && !open(g, head(4, 3) + ";").empty());
    CHECK(open(g, gif(4, 3, std::vector<F>(600, plain(1, 1)))).empty() && g.count() == 600);
    CHECK(open(g, gif(4, 3, std::vector<F>(601, plain(1, 1)))) == "the GIF has more than 600 frames");
    // All frames together, however small the part is that each of them draws.
    CHECK(open(g, gif(1280, 720, std::vector<F>(72, plain(1, 1)))).empty() && g.count() == 72);
    CHECK(open(g, gif(1280, 720, std::vector<F>(73, plain(1, 1)))) == "all frames of the GIF together are larger than 256 MB" && !g.next());
    CHECK(open(g, gif(4, 3, {plain(1, 1)}) + Bytes(4u << 20, 'x')) == "the GIF is larger than 4 MB");
    // A frame far larger than its picture, in a few bytes.
    Bytes b = head(4, 3);
    u8(b, 0x2c); u16(b, 0); u16(b, 0); u16(b, 65535); u16(b, 65535); u8(b, 0);
    CHECK(!open(g, b + lzw({1}, 8) + ";").empty());
}

// Files that say one thing and hold another.
static void harm() {
    std::vector<F> all;
    for (int i = 0; i < 4; i++) { F f = plain(40, 30); for (auto& p : f.px) p = (uint8_t)upto(255); f.dispose = i, f.interlaced = i & 1, f.own = i & 2; all.push_back(f); }
    const Bytes good = gif(40, 30, all);
    auto run = [](const Bytes& b) {
        GifFrames g;
        if (!open(g, b).empty()) return 0;
        for (int i = 0; i < 2 * g.count() && i < 50; i++) if (!g.next() || g.bgra().size() != (size_t)g.w() * g.h() * 4) return -1;
        return g.count();
    };
    CHECK(run(good) == 4);
    bool fine = true;
    for (size_t n = 0; n < good.size(); n += n < 900 ? 1 : 7) fine = fine && run(good.substr(0, n)) >= 0;      // cut anywhere
    CHECK(fine);
    CHECK(run(good.substr(0, good.size() - 3)) == 3);                                                       // the frames before the cut play
    for (int i = 0; i < 20000; i++) {
        Bytes b = good.substr(0, 900 + (size_t)upto(3000));
        for (int k = 1 + upto(4); k; k--) b[(size_t)upto(3) ? 6 + (size_t)upto(7) : (size_t)upto((int)b.size() - 1)] = (char)upto(255);
        if (upto(1)) b[780 + (size_t)upto(40)] = (char)upto(255);
        fine = fine && run(b) >= 0;
    }
    CHECK(fine);
    // Codes that can't be: each length of them, on a first code, above what is used, and after a full table.
    for (int min = 0; min <= 12; min++) for (int i = 0; i < 300; i++) {
        Bytes b = head(40, 30), junk;
        u8(b, 0x2c); u16(b, upto(50)); u16(b, upto(40)); u16(b, upto(60)); u16(b, upto(50)); u8(b, upto(1) ? 0x40 : 0);
        for (int k = upto(3000); k; k--) u8(junk, upto(255));
        u8(b, min);
        fine = fine && run(b + blocks(junk) + ";") >= 0;
    }
    CHECK(fine);
    // The table full, and no clear: the codes stay 12 bits long.
    Codes c;
    int used = 258, size = 9;
    c.put(256, 9);
    for (int i = 0; i < 6000; i++) { c.put(i % 200, size); if (i && used < 4096 && ++used == 1 << size && size < 12) size++; }
    F f = plain(100, 60);
    for (int i = 0; i < 6000; i++) f.px[(size_t)i] = (uint8_t)(i % 200);
    Bytes b = head(100, 60);
    u8(b, 0x2c); u16(b, 0); u16(b, 0); u16(b, 100); u16(b, 60); u8(b, 0); u8(b, 8);
    GifFrames g;
    CHECK(open(g, b + blocks(c.end()) + ";").empty() && g.next() && g.bgra() == expected(100, 60, {f})[0]);
    // An extension that never ends, and ten thousand of them.
    CHECK(run(head(4, 3) + "!\xfe" + Bytes(100000, '\xff')) == 0);
    Bytes many = head(4, 3);
    for (int i = 0; i < 10000; i++) many += Bytes("!\xfe\0", 3);
    CHECK(run(many + frame(plain(4, 3)) + ";") == 1);
}

// gif_frames_test FILE...: how long a real one takes. With --raw FILE: every frame as RGBA, to compare with another program.
static int look(int argc, char** argv) {
    const bool raw = !strcmp(argv[1], "--raw");
    for (int i = raw ? 2 : 1; i < argc; i++) {
        std::ostringstream all;
        all << std::ifstream(argv[i], std::ios::binary).rdbuf();
        GifFrames g;
        const std::string bad = open(g, all.str(), {256u << 20, 4096, 4096, 100000});
        if (!bad.empty()) { fprintf(stderr, "%s: %s\n", argv[i], bad.c_str()); return 1; }
        double most = 0, sum = 0;
        for (int k = 0; k < g.count(); k++) {
            const auto t = std::chrono::steady_clock::now();
            g.next();
            const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
            most = std::max(most, ms), sum += ms;
            if (raw) { auto p = g.bgra(); for (size_t j = 0; j < p.size(); j += 4) std::swap(p[j], p[j + 2]); fwrite(p.data(), 1, p.size(), stdout); }
        }
        fprintf(stderr, "%s: %d x %d, %d frames, file %zu KB, memory %zu KB, a frame %.2f ms, the slowest %.2f ms\n",
                argv[i], g.w(), g.h(), g.count(), all.str().size() >> 10, g.memory() >> 10, sum / g.count(), most);
    }
    return 0;
}

int main(int argc, char** argv) {
    if (argc > 1) return look(argc, argv);
    pictures();
    limits();
    harm();
    printf("gif_frames_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail != 0;
}
