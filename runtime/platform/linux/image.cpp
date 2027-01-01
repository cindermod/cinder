// Pictures on Linux (platform/linux/os.h; WIC does it on Windows), for __native.decodeImage and for those
// Cinder draws itself (core/inline_icons.cpp): PNG, JPEG, GIF
// (first frame) and BMP with the vendored stb_image, and WebP with the system's libwebp when it is
// there (loaded when first needed, like libcurl). The bytes come from the network (avatars,
// attachments), so the size is checked before anything is decoded: at most 64 MB in, at most
// 4096 x 4096 out (as the Windows path and platform::decode_image). stb_image is built with only
// the four formats and without file access. gdk-pixbuf is not used: from 2.44 it decodes most
// formats in sandboxed helper processes (glycin), which is too much inside Phoenix.
#include <dlfcn.h>
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#define STBI_ONLY_PNG
#define STBI_ONLY_JPEG
#define STBI_ONLY_GIF
#define STBI_ONLY_BMP
#define STBI_NO_STDIO
#define STBI_NO_LINEAR
#define STBI_NO_HDR
#define STBI_MAX_DIMENSIONS 4096
#define STB_IMAGE_STATIC
#define STB_IMAGE_IMPLEMENTATION
// GCC warns that stbi_load_from_memory may return a local address: stbi__gif_load_next returns the
// context itself as its "end of animation" marker, which stbi__gif_load turns into null. A false
// positive, silenced for this include only. STB_IMAGE_STATIC leaves the loaders this file doesn't
// call unused (-Wunused-function).
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wreturn-local-addr"
#pragma GCC diagnostic ignored "-Wunused-function"
#include "third_party/stb/stb_image.h"
#pragma GCC diagnostic pop

#include "platform/linux/os.h"

namespace {
constexpr size_t kMaxBytes = 64u << 20;
constexpr int kMaxSide = 4096;

struct Webp {
    int (*get_info)(const uint8_t*, size_t, int*, int*) = nullptr;
    uint8_t* (*decode_rgba)(const uint8_t*, size_t, int*, int*) = nullptr;
    void (*free_)(void*) = nullptr;
};

const Webp& webp() {
    static Webp lib;
    static std::once_flag once;
    std::call_once(once, [] {
        void* h = dlopen("libwebp.so.7", RTLD_NOW | RTLD_LOCAL);
        if (!h) h = dlopen("libwebp.so", RTLD_NOW | RTLD_LOCAL);
        if (!h) return;
        lib.get_info = (decltype(lib.get_info))dlsym(h, "WebPGetInfo");
        lib.decode_rgba = (decltype(lib.decode_rgba))dlsym(h, "WebPDecodeRGBA");
        lib.free_ = (decltype(lib.free_))dlsym(h, "WebPFree");   // libwebp 0.5+; else plain free
        if (!lib.free_) lib.free_ = free;
    });
    return lib;
}

bool is_webp(const std::string& b) {
    return b.size() >= 12 && memcmp(b.data(), "RIFF", 4) == 0 && memcmp(b.data() + 8, "WEBP", 4) == 0;
}

bool fits(int iw, int ih) { return iw > 0 && ih > 0 && iw <= kMaxSide && ih <= kMaxSide; }

// A decoded picture: straight-alpha RGBA in the decoder's own memory. px null: not one.
struct Decoded {
    uint8_t* px = nullptr;
    int w = 0, h = 0;
    void (*drop)(void*) = nullptr;
    Decoded() = default;
    Decoded(const Decoded&) = delete;
    Decoded& operator=(const Decoded&) = delete;
    ~Decoded() { if (px) drop(px); }
};

void decode_webp(const std::string& b, Decoded& out) {
    const Webp& lib = webp();
    if (!lib.get_info || !lib.decode_rgba) return;
    const auto* p = (const uint8_t*)b.data();
    if (!lib.get_info(p, b.size(), &out.w, &out.h) || !fits(out.w, out.h)) return;   // header only
    out.drop = lib.free_;
    out.px = lib.decode_rgba(p, b.size(), &out.w, &out.h);
}

// False: not a picture this can read, or too big.
bool decode(const std::string& bytes, Decoded& out) {
    if (bytes.empty() || bytes.size() > kMaxBytes) return false;
    if (is_webp(bytes)) decode_webp(bytes, out);
    else {
        const auto* p = (const stbi_uc*)bytes.data();
        int n = 0;
        if (!stbi_info_from_memory(p, (int)bytes.size(), &out.w, &out.h, &n) || !fits(out.w, out.h)) return false;
        out.drop = stbi_image_free;
        out.px = stbi_load_from_memory(p, (int)bytes.size(), &out.w, &out.h, &n, 4);
    }
    return out.px && fits(out.w, out.h);
}

// Which pixels of `from` the pixel i of `to` covers, and how much of each: from first on, count weights in w.
struct Cover { int first, count; const float* w; };
std::vector<Cover> covers(int from, int to, std::vector<float>& weights) {
    std::vector<Cover> out((size_t)to);
    const double step = (double)from / to;
    weights.reserve((size_t)from + 2 * (size_t)to);
    std::vector<size_t> at((size_t)to);
    for (int i = 0; i < to; i++) {
        const double lo = i * step, hi = (std::min)((i + 1) * step, (double)from);
        const int first = (std::min)((int)lo, from - 1);
        at[(size_t)i] = weights.size();
        int k = first;
        do weights.push_back((float)((std::min)(hi, k + 1.0) - (std::max)(lo, (double)k)));
        while (++k < hi && k < from);
        out[(size_t)i] = {first, k - first, nullptr};
    }
    for (int i = 0; i < to; i++) out[(size_t)i].w = weights.data() + at[(size_t)i];
    return out;
}

// Makes the picture tw x th, not larger than it is: each new pixel is the average of the old ones it covers, a
// see-through one's colour counting as little as it shows. RGBA in, BGRA out.
void shrink_bgra(const uint8_t* px, int w, int h, uint8_t* out, int tw, int th) {
    std::vector<float> wx, wy;
    const std::vector<Cover> xs = covers(w, tw, wx), ys = covers(h, th, wy);
    std::vector<float> row((size_t)tw * 4);
    for (int y = 0; y < th; y++) {
        std::fill(row.begin(), row.end(), 0.f);
        float sum_y = 0;
        for (int j = 0; j < ys[y].count; j++) {
            const float fy = ys[y].w[j];
            sum_y += fy;
            const uint8_t* src = px + (size_t)(ys[y].first + j) * w * 4;
            for (int x = 0; x < tw; x++) {
                float* d = &row[(size_t)x * 4];
                const uint8_t* s = src + (size_t)xs[x].first * 4;
                for (int i = 0; i < xs[x].count; i++, s += 4) {
                    const float a = fy * xs[x].w[i] * s[3];
                    d[0] += a * s[0]; d[1] += a * s[1]; d[2] += a * s[2]; d[3] += a;
                }
            }
        }
        for (int x = 0; x < tw; x++, out += 4) {
            const float* d = &row[(size_t)x * 4];
            float sum_x = 0;
            for (int i = 0; i < xs[x].count; i++) sum_x += xs[x].w[i];
            const auto byte = [](float v) { return (uint8_t)(std::min)(v + 0.5f, 255.f); };
            const float a = d[3];
            out[0] = a > 0 ? byte(d[2] / a) : 0;
            out[1] = a > 0 ? byte(d[1] / a) : 0;
            out[2] = a > 0 ? byte(d[0] / a) : 0;
            out[3] = byte(a / (sum_x * sum_y));
        }
    }
}
}  // namespace

bool os_decode_image(const std::string& bytes, int& w, int& h, std::string& rgba) {
    Decoded pic;
    if (!decode(bytes, pic)) return false;
    rgba.assign((const char*)pic.px, (size_t)pic.w * pic.h * 4);
    w = pic.w;
    h = pic.h;
    return true;
}

uint8_t* os_decode_bgra(const std::string& bytes, int max_w, int max_h, int& w, int& h) {
    // One at a time: a picture of a few kilobytes can take 64 MB while it is read, and several arrive at once.
    static std::mutex one;
    std::lock_guard<std::mutex> l(one);
    Decoded pic;
    if (max_w < 1 || max_h < 1 || !decode(bytes, pic)) return nullptr;
    const double k = (std::min)(1.0, (std::min)((double)max_w / pic.w, (double)max_h / pic.h));
    const int tw = (std::max)(1, (int)(pic.w * k + 0.5)), th = (std::max)(1, (int)(pic.h * k + 0.5));
    auto* out = (uint8_t*)malloc((size_t)tw * th * 4);
    if (!out) return nullptr;
    if (tw == pic.w && th == pic.h) {
        for (size_t i = 0, n = (size_t)tw * th * 4; i < n; i += 4) {
            out[i] = pic.px[i + 2]; out[i + 1] = pic.px[i + 1]; out[i + 2] = pic.px[i]; out[i + 3] = pic.px[i + 3];
        }
    } else shrink_bgra(pic.px, pic.w, pic.h, out, tw, th);
    w = tw;
    h = th;
    return out;
}
