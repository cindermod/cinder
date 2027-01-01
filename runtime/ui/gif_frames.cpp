// See gif_frames.h.
#include "ui/gif_frames.h"
#include <algorithm>
#include <cstring>

namespace {

// Reads that end at the end of the file.
struct Reader {
    const uint8_t* p;
    size_t n, at = 0;
    bool has(size_t k) const { return n - at >= k; }
    uint8_t u8() { return p[at++]; }
    uint16_t u16() { at += 2; return (uint16_t)(p[at - 2] | p[at - 1] << 8); }
    // Blocks of a length and that many bytes, up to one of length 0. False: the file ends in them.
    bool skip_blocks() {
        for (;;) {
            if (!has(1)) return false;
            const size_t k = u8();
            if (!k) return true;
            if (!has(k)) return false;
            at += k;
        }
    }
};

// The codes of a frame: bits, lowest first, out of blocks.
struct Bits {
    Reader r;
    size_t left = 0;      // in this block
    uint32_t have = 0;
    int n = 0;
    int code(int size) {  // -1: no more
        while (n < size) {
            if (!left) {
                if (!r.has(1) || !(left = r.u8())) { left = 0; return -1; }
            }
            if (!r.has(1)) return -1;
            have |= (uint32_t)r.u8() << n;
            n += 8;
            left--;
        }
        const int c = (int)(have & ((1u << size) - 1));
        have >>= size;
        n -= size;
        return c;
    }
};

constexpr int kCodes = 4096;

}  // namespace

std::string GifFrames::open(std::shared_ptr<const std::string> file, const GifLimits& limits) {
    *this = {};
    if (!file || !is_gif(*file)) return "not a GIF";
    if (file->size() > limits.bytes) return "the GIF is larger than " + std::to_string(limits.bytes >> 20) + " MB";
    Reader r{(const uint8_t*)file->data(), file->size(), 6};
    if (!r.has(7)) return "a broken GIF";
    const int w = r.u16(), h = r.u16(), flags = r.u8();
    r.at += 2;   // the background colour, which nobody draws, and the pixels' shape
    if (!w || !h) return "a broken GIF";
    if (w > limits.w || h > limits.h) return "the GIF is larger than " + std::to_string(limits.w) + " x " + std::to_string(limits.h) + " pixels";
    size_t colours = 0;
    uint16_t n_colours = 0;
    if (flags & 0x80) {
        n_colours = (uint16_t)(2 << (flags & 7));
        colours = r.at;
        if (!r.has(3u * n_colours)) return "a broken GIF";
        r.at += 3u * n_colours;
    }
    std::vector<Frame> frames;
    Frame next;   // what an extension says about the frame after it
    while (r.has(1)) {
        const int kind = r.u8();
        if (kind == 0x21) {
            if (!r.has(1)) break;
            const int what = r.u8();
            if (what == 0xf9 && r.has(5) && r.p[r.at] == 4) {
                const uint8_t* g = r.p + r.at + 1;
                next.dispose = g[0] >> 2 & 7;
                next.clear = g[0] & 1 ? (int16_t)g[3] : (int16_t)-1;
                next.delay = (uint16_t)(g[1] | g[2] << 8);
            }
            if (!r.skip_blocks()) break;
        } else if (kind == 0x2c) {
            if (!r.has(9)) break;
            Frame f = next;
            next = {};
            f.x = r.u16(); f.y = r.u16(); f.w = r.u16(); f.h = r.u16();
            const int fl = r.u8();
            f.interlaced = fl & 0x40;
            f.colours = colours;
            f.n_colours = n_colours;
            if (fl & 0x80) {
                f.n_colours = (uint16_t)(2 << (fl & 7));
                f.colours = r.at;
                if (!r.has(3u * f.n_colours)) break;
                r.at += 3u * f.n_colours;
            }
            f.data = r.at;
            if (!r.has(1)) break;
            r.at++;
            if (!r.skip_blocks()) break;
            if (f.w > limits.w || f.h > limits.h) return "a broken GIF";   // (a part that isn't in the picture is fine, but not any size of one)
            if ((int)frames.size() == limits.frames) return "the GIF has more than " + std::to_string(limits.frames) + " frames";
            frames.push_back(f);
            if (frames.size() * w * h * 4 > limits.unpacked) return "all frames of the GIF together are larger than " + std::to_string(limits.unpacked >> 20) + " MB";
        } else break;   // the end (0x3b), or nothing a GIF has
    }
    if (frames.empty()) return "a broken GIF";
    canvas_.assign((size_t)w * h * 4, 0);
    file_ = std::move(file);
    frames_ = std::move(frames);
    w_ = w, h_ = h;
    return "";
}

int GifFrames::delay_ms() const {
    if (at_ < 0) return 100;
    const int d = frames_[(size_t)at_].delay;
    return d < 2 ? 100 : d * 10;
}

size_t GifFrames::memory() const { return canvas_.capacity() + before_.capacity() + frames_.capacity() * sizeof(Frame); }

// row(where it starts in the picture, its bytes), for what of the frame is inside the picture, from the top.
template <class Row> void GifFrames::each_row(const Frame& f, Row row) const {
    if (f.x >= w_) return;
    const size_t bytes = (size_t)std::min<int>(f.w, w_ - f.x) * 4;
    for (int y = f.y; y < (std::min)(f.y + f.h, h_); y++) row(((size_t)y * (size_t)w_ + f.x) * 4, bytes);
}

void GifFrames::undo(const Frame& f) {
    if (f.dispose == 2) each_row(f, [&](size_t at, size_t n) { memset(canvas_.data() + at, 0, n); });
    else if (f.dispose == 3) {
        size_t from = 0;
        each_row(f, [&](size_t at, size_t n) { memcpy(canvas_.data() + at, before_.data() + from, n); from += n; });
    }
}

bool GifFrames::next() {
    if (frames_.empty()) return false;
    if (at_ >= 0) undo(frames_[(size_t)at_]);
    at_ = (at_ + 1) % count();
    if (!at_) std::fill(canvas_.begin(), canvas_.end(), (uint8_t)0);
    const Frame& f = frames_[(size_t)at_];
    if (f.dispose == 3) {
        size_t n = 0;
        each_row(f, [&](size_t, size_t k) { n += k; });
        before_.resize(n);
        n = 0;
        each_row(f, [&](size_t at, size_t k) { memcpy(before_.data() + n, canvas_.data() + at, k); n += k; });
    }
    unpack(f);
    return true;
}

// LZW. A frame that ends early or has a code that can't be leaves the rest of its place as it was, as browsers do.
void GifFrames::unpack(const Frame& f) {
    const auto* file = (const uint8_t*)file_->data();
    Bits bits{{file, file_->size(), f.data}};
    const int min = bits.r.u8();
    if (min < 1 || min > 8 || !f.w || !f.h || !f.n_colours) return;
    const int clear = 1 << min, end = clear + 1;
    struct Code { uint16_t before, length; uint8_t first, last; };
    Code codes[kCodes];
    for (int i = 0; i < clear; i++) codes[i] = {0, 1, (uint8_t)i, (uint8_t)i};
    int used = end + 1, size = min + 1, prev = -1;

    const size_t total = (size_t)f.w * f.h;
    size_t done = 0;
    int x = 0, y = 0, pass = f.interlaced ? 0 : 4;
    static constexpr int kStep[5] = {8, 8, 4, 2, 1}, kStart[5] = {0, 4, 2, 1, 0};
    auto put = [&](uint8_t c) {
        const int cx = f.x + x, cy = f.y + y;
        if (cx < w_ && cy < h_ && c != f.clear && c < f.n_colours) {
            const uint8_t* rgb = file + f.colours + (size_t)c * 3;
            uint8_t* to = canvas_.data() + ((size_t)cy * (size_t)w_ + (size_t)cx) * 4;
            to[0] = rgb[2], to[1] = rgb[1], to[2] = rgb[0], to[3] = 255;
        }
        if (++x < f.w) return;
        x = 0;
        y += kStep[pass];
        while (y >= f.h && pass < 3) y = kStart[++pass];
    };
    uint8_t text[kCodes];
    while (done < total) {
        const int c = bits.code(size);
        if (c < 0 || c == end) return;
        if (c == clear) { used = end + 1, size = min + 1, prev = -1; continue; }
        if (prev < 0 ? c >= clear : c > used || (c == used && used == kCodes)) return;
        if (prev >= 0 && used < kCodes) {
            codes[used] = {(uint16_t)prev, (uint16_t)(codes[prev].length + 1), codes[prev].first, 0};
            codes[used].last = codes[c].first;   // (c is this one itself: it ends as it begins)
            used++;
            if (used == 1 << size && size < 12) size++;
        }
        size_t n = codes[c].length;
        for (int k = c, i = (int)n - 1; i >= 0; i--, k = codes[k].before) text[i] = codes[k].last;
        n = (std::min)(n, total - done);
        for (size_t i = 0; i < n; i++) put(text[i]);
        done += n;
        prev = c;
    }
}
