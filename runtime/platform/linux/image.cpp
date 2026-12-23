// __native.decodeImage on Linux (platform/linux/os.h; WIC does it on Windows): PNG, JPEG, GIF
// (first frame) and BMP with the vendored stb_image, and WebP with the system's libwebp when it is
// there (loaded when first needed, like libcurl). The bytes come from the network (avatars,
// attachments), so the size is checked before anything is decoded: at most 64 MB in, at most
// 4096 x 4096 out (as the Windows path and platform::decode_image). stb_image is built with only
// the four formats and without file access. gdk-pixbuf is not used: from 2.44 it decodes most
// formats in sandboxed helper processes (glycin), which is too much inside Phoenix.
#include <dlfcn.h>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>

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

#include "core/log.h"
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
        if (!h) { vp_log("image: libwebp not found, WebP pictures can't be decoded"); return; }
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

bool decode_webp(const std::string& b, int& w, int& h, std::string& rgba) {
    const Webp& lib = webp();
    if (!lib.get_info || !lib.decode_rgba) return false;
    const auto* p = (const uint8_t*)b.data();
    int iw = 0, ih = 0;
    if (!lib.get_info(p, b.size(), &iw, &ih) || !fits(iw, ih)) return false;   // header only
    uint8_t* px = lib.decode_rgba(p, b.size(), &iw, &ih);
    if (!px) return false;
    bool ok = fits(iw, ih);
    if (ok) {
        rgba.assign((const char*)px, (size_t)iw * ih * 4);
        w = iw;
        h = ih;
    }
    lib.free_(px);
    return ok;
}
}  // namespace

bool os_decode_image(const std::string& bytes, int& w, int& h, std::string& rgba) {
    if (bytes.empty() || bytes.size() > kMaxBytes) return false;
    if (is_webp(bytes)) return decode_webp(bytes, w, h, rgba);
    const auto* p = (const stbi_uc*)bytes.data();
    int iw = 0, ih = 0, n = 0;
    if (!stbi_info_from_memory(p, (int)bytes.size(), &iw, &ih, &n) || !fits(iw, ih)) return false;
    stbi_uc* px = stbi_load_from_memory(p, (int)bytes.size(), &iw, &ih, &n, 4);
    if (!px) return false;
    bool ok = fits(iw, ih);
    if (ok) {
        rgba.assign((const char*)px, (size_t)iw * ih * 4);
        w = iw;
        h = ih;
    }
    stbi_image_free(px);
    return ok;
}
