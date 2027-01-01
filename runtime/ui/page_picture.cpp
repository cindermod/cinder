// The still pictures behind pages (ui/page_picture.h).
#include "ui/page_picture.h"
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/no_throw.h"
#include "core/platform.h"
#include "core/seh.h"
#include "core/symbols.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <vector>

namespace {

constexpr int kMaxW = 1920, kMaxH = 1080;
// Without render_image_shift in the map Phoenix can't be told that a picture is gone: its place in the graphics memory stays
// taken (8 MB for the largest). There only so many are made until Discord starts again.
constexpr int kMaxUnfreed = 12;
std::atomic<int> g_unfreed{0};
std::mutex g_one;                // one picture is unpacked at a time: a large one takes 33 MB, some of it twice

// "" and the picture as RGBA, or why there is none (g_one).
std::string unpacked(const std::string& file, int w, int h, std::string& rgba, uint32_t& fw, uint32_t& fh) {
    fw = fh = 0;
    if (!plat::decode_image(file, fw, fh, rgba) || !fw || !fh || rgba.size() != (size_t)fw * fh * 4) return "a broken picture";
    // (the first frame of a GIF may be smaller than the GIF)
    const bool fits = file.starts_with("GIF8") ? fw <= (uint32_t)w && fh <= (uint32_t)h : fw == (uint32_t)w && fh == (uint32_t)h;
    return fits ? "" : "a broken picture";
}

struct Still : PageSource {
    Still(const std::shared_ptr<const std::string>& f, int fw, int fh) : file(f), file_w(fw), file_h(fh) {}
    ~Still() override { if (void* made = image.load()) inline_image_free(made); }      // (who paints it holds the PageSource)
    const std::shared_ptr<const std::string> file;
    const int file_w, file_h;
    int w = 0, h = 0;                      // written before image
    std::atomic<void*> image{nullptr};
    bool now(void*, PageFrame& out) override {
        void* at = image.load(std::memory_order_acquire);
        if (!at) return false;
        out = {at, 0, w, h};
        return true;
    }
    std::string unpack() {
        std::lock_guard<std::mutex> one(g_one);
        const bool stays = cinder_field_opt("render_image_shift", -1) < 0;
        if (stays && g_unfreed >= kMaxUnfreed) return "there were too many until Discord starts again";
        const auto began = std::chrono::steady_clock::now();
        uint32_t fw = 0, fh = 0;
        std::string rgba;
        if (const std::string why = unpacked(*file, file_w, file_h, rgba, fw, fh); !why.empty()) return why;
        int pw = 0, ph = 0;
        const std::vector<uint8_t> bgra = page_picture_fitted(rgba, (int)fw, (int)fh, pw, ph);
        void* made = inline_image_make(bgra.data(), pw, ph);
        if (!made) return "it could not be made ready";
        if (stays) g_unfreed++;
        w = pw, h = ph;
        image.store(made, std::memory_order_release);
        vp_log("themes: a page's picture, %u x %u, drawn at %d x %d: ready after %lld ms", fw, fh, pw, ph,
               (long long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - began).count());
        return "";
    }
};
std::mutex g_mu;
std::vector<std::weak_ptr<Still>> g_there;   // g_mu: so that pages with the same file share one picture

}  // namespace

std::vector<uint8_t> page_picture_fitted(const std::string& rgba, int w, int h, int& out_w, int& out_h) {
    const double k = (std::min)({1.0, (double)kMaxW / w, (double)kMaxH / h});
    const int tw = out_w = (std::max)(1, (int)(w * k + 0.5)), th = out_h = (std::max)(1, (int)(h * k + 0.5));
    std::vector<uint8_t> out((size_t)tw * th * 4);
    const auto* from = (const unsigned char*)rgba.data();
    for (int y = 0; y < th; y++) {
        const int y0 = (int)((int64_t)y * h / th), y1 = (std::max)(y0 + 1, (int)((int64_t)(y + 1) * h / th));
        for (int x = 0; x < tw; x++) {
            const int x0 = (int)((int64_t)x * w / tw), x1 = (std::max)(x0 + 1, (int)((int64_t)(x + 1) * w / tw));
            uint32_t r = 0, g = 0, b = 0, a = 0;
            for (int v = y0; v < y1; v++)
                for (int u = x0; u < x1; u++) {
                    const unsigned char* px = from + ((size_t)v * w + u) * 4;
                    r += px[0] * px[3], g += px[1] * px[3], b += px[2] * px[3], a += px[3];
                }
            uint8_t* to = out.data() + ((size_t)y * tw + x) * 4;
            if (a) to[0] = (uint8_t)((b + a / 2) / a), to[1] = (uint8_t)((g + a / 2) / a), to[2] = (uint8_t)((r + a / 2) / a);
            to[3] = (uint8_t)(a / ((uint32_t)(y1 - y0) * (x1 - x0)));
        }
    }
    return out;
}

std::string page_picture_whole(const std::string& file, int w, int h) {
    std::lock_guard<std::mutex> one(g_one);
    std::string rgba;
    uint32_t fw, fh;
    return unpacked(file, w, h, rgba, fw, fh);
}

std::shared_ptr<PageSource> page_source_still(const std::shared_ptr<const std::string>& file, int w, int h, std::function<void(const std::string&)> done) {
    std::shared_ptr<Still> s;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        std::erase_if(g_there, [](const auto& w) { return w.expired(); });
        for (const auto& w : g_there) if (auto there = w.lock(); there && (there->file == file || *there->file == *file)) return there;
        g_there.push_back(s = std::make_shared<Still>(file, w, h));
    }
    plat::start_thread(1 << 20, [s, done = std::move(done)] {
        inline_images_wait();      // (the themes are read before it is known where Discord paints pictures)
        std::string why;
        if (!cinder_no_throw("themes: a page's picture", [&] { why = s->unpack(); })) why = "no memory for it";
        if (!why.empty()) {   // (the next time it is tried again)
            std::lock_guard<std::mutex> lk(g_mu);
            std::erase_if(g_there, [&](const auto& w) { return w.lock() == s; });
        }
        done(why);
    });
    return s;
}
