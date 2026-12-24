// The cat of oneko.js (adryd, MIT, see THIRD_PARTY_NOTICES.md): where it is, what it does and which
// picture shows it, ten times a second. No Windows calls: test/oneko_test.cpp. native.cpp draws it.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "plugins/oneko/sheet.h"

namespace oneko {

constexpr int kSize = 32, kColumns = 8, kRows = 4;

// The sheet's pixels, 0 clear, 1 black, 2 white; empty when the text is broken.
inline std::vector<uint8_t> sheet() {
    constexpr size_t want = size_t(kColumns * kSize) * (kRows * kSize);
    std::vector<uint8_t> px;
    px.reserve(want);
    uint32_t bits = 0;
    int have = 0;
    for (const char* p = kSheet; *p && *p != '='; p++) {
        char c = *p;
        int v = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26 : c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1;
        if (v < 0) return {};
        bits = bits << 6 | (uint32_t)v;
        have += 6;
        if (have < 8) continue;
        have -= 8;
        uint8_t run = (uint8_t)(bits >> have);
        size_t n = (run & 63) + 1u;
        if (run >> 6 > 2 || px.size() + n > want) return {};
        px.insert(px.end(), n, (uint8_t)(run >> 6));
    }
    if (px.size() != want) return {};
    return px;
}

struct Picture { int column = 3, row = 3; bool operator==(const Picture&) const = default; };

struct Cat {
    // The middle of the cat and the mouse, in the cat's own pixels from the window's top left corner.
    double x = 32, y = 32, mouse_x = 0, mouse_y = 0;
    Picture picture;

    // One step in a window of `width` by `height`. random(n): 0 to n - 1.
    template <class Random>
    void step(double width, double height, Random random) {
        frame_++;
        double dx = x - mouse_x, dy = y - mouse_y, distance = std::sqrt(dx * dx + dy * dy);
        if (distance < 48) { idle(width, height, random); keep_inside(width, height); return; }
        doing_ = Doing::Nothing;
        doing_frame_ = 0;
        if (idle_time_ > 1) {   // it looks up first, and then it runs
            picture = {7, 3};
            idle_time_ = std::min(idle_time_, 7) - 1;
            keep_inside(width, height);
            return;
        }
        double up = dy / distance, left = dx / distance;
        run(up > 0.5 ? -1 : up < -0.5 ? 1 : 0, left > 0.5 ? -1 : left < -0.5 ? 1 : 0);
        x -= left * 10;
        y -= up * 10;
        keep_inside(width, height);
    }

private:
    enum class Doing { Nothing, Sleep, Scratch, WallN, WallS, WallE, WallW };
    Doing doing_ = Doing::Nothing;
    int frame_ = 0, idle_time_ = 0, doing_frame_ = 0;

    void keep_inside(double width, double height) {
        x = std::min(std::max(16.0, x), std::max(16.0, width - 16));
        y = std::min(std::max(16.0, y), std::max(16.0, height - 16));
    }

    void run(int down, int right) {
        static constexpr Picture k[3][3][2] = {
            {{{1, 0}, {1, 1}}, {{1, 2}, {1, 3}}, {{0, 2}, {0, 3}}},   // NW, N, NE
            {{{4, 2}, {4, 3}}, {{3, 3}, {3, 3}}, {{3, 0}, {3, 1}}},   // W, -, E
            {{{5, 3}, {6, 1}}, {{6, 3}, {7, 2}}, {{5, 1}, {5, 2}}},   // SW, S, SE
        };
        picture = k[down + 1][right + 1][frame_ % 2];
    }

    template <class Random>
    void idle(double width, double height, Random random) {
        idle_time_ = std::min(idle_time_ + 1, 1000);
        if (idle_time_ > 10 && doing_ == Doing::Nothing && random(200) == 0) {   // every 20 seconds or so
            Doing can[6] = {Doing::Sleep, Doing::Scratch};
            int n = 2;
            if (x < 32) can[n++] = Doing::WallW;
            if (y < 32) can[n++] = Doing::WallN;
            if (x > width - 32) can[n++] = Doing::WallE;
            if (y > height - 32) can[n++] = Doing::WallS;
            const int pick = random(n);
            doing_ = can[pick];
        }
        static constexpr Picture scratch[3] = {{5, 0}, {6, 0}, {7, 0}};
        static constexpr Picture wall[4][2] = {{{0, 0}, {0, 1}}, {{7, 1}, {6, 2}}, {{2, 2}, {2, 3}}, {{4, 0}, {4, 1}}};   // N, S, E, W
        int last = 9;
        switch (doing_) {
        case Doing::Nothing: picture = {3, 3}; return;
        case Doing::Sleep:
            picture = doing_frame_ < 8 ? Picture{3, 2} : Picture{2, doing_frame_ / 4 % 2};
            last = 192;
            break;
        case Doing::Scratch: picture = scratch[doing_frame_ % 3]; break;
        default: picture = wall[(int)doing_ - (int)Doing::WallN][doing_frame_ % 2]; break;
        }
        if (doing_frame_++ > last) { doing_ = Doing::Nothing; doing_frame_ = 0; }
    }
};

// The cat's pixel size on a screen of `dpi` (96: 100 %): whole pixels, as the web's "pixelated", so 1 at
// 125 %, 2 from 150 %.
inline int scale_for(unsigned dpi) { return (int)std::min(std::max((dpi + 48) / 96, 1u), 8u); }

// One picture as premultiplied BGRA, every pixel `scale` by `scale` pixels large.
inline void draw(const std::vector<uint8_t>& sheet, Picture p, int scale, uint32_t* out) {
    const int side = kSize * scale;
    for (int y = 0; y < side; y++)
        for (int x = 0; x < side; x++) {
            uint8_t v = sheet[size_t(p.row * kSize + y / scale) * (kColumns * kSize) + size_t(p.column * kSize + x / scale)];
            out[y * side + x] = v == 0 ? 0u : v == 1 ? 0xff000000u : 0xffffffffu;
        }
}

}  // namespace oneko
