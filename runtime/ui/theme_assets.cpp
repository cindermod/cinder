// The pictures and sounds of a theme: see theme_assets.h.
#include "ui/theme_assets.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <map>
#include <string_view>
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX            // (std::min and std::max below)
#endif
#include <windows.h>
#endif
#include "core/zip_read.h"

// A copy of its own (static), as in core/zip_read.cpp. It is only given pictures that read_png has measured.
#define STB_IMAGE_STATIC
#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_PNG
#define STBI_NO_STDIO
#define STBI_NO_LINEAR
#define STBI_NO_HDR
#define STBI_MAX_DIMENSIONS 1024
#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#endif
#include "third_party/stb/stb_image.h"
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

namespace theme_assets {

const char* const kIconNames[ICONS] = {"home", "taskbar", "badge", "tray", "tray-unread", "tray-call", "tray-speaking",
                                       "tray-muted", "tray-deafened"};
const char* const kSoundNames[SOUNDS] = {"message", "ring", "join", "leave", "mute", "unmute", "deafen", "undeafen",
                                         "ptt", "ptt-release"};

namespace {

uint32_t be32(std::string_view s, size_t at) {
    return (uint32_t)(uint8_t)s[at] << 24 | (uint32_t)(uint8_t)s[at + 1] << 16 | (uint32_t)(uint8_t)s[at + 2] << 8 | (uint8_t)s[at + 3];
}
uint32_t le(std::string_view s, size_t at, int n) {
    uint32_t v = 0;
    for (int i = 0; i < n; i++) v |= (uint32_t)(uint8_t)s[at + i] << (8 * i);
    return v;
}
void put(std::string& s, uint32_t v, int n) { for (int i = 0; i < n; i++) s += (char)(v >> (8 * i)); }

const char* const kBadPng = "a damaged picture";
const char* const kBadSound = "a damaged sound";

// How many bytes the pixels of a PNG have before they are packed: each row with its filter byte.
size_t png_rows(uint32_t w, uint32_t h, int bits, bool interlaced) {
    auto rows = [&](uint32_t pw, uint32_t ph) -> size_t { return pw && ph ? ((size_t)pw * bits + 7) / 8 * ph + ph : 0; };
    if (!interlaced) return rows(w, h);
    static const int x0[] = {0, 4, 0, 2, 0, 1, 0}, y0[] = {0, 0, 4, 0, 2, 0, 1}, dx[] = {8, 8, 4, 4, 2, 2, 1}, dy[] = {8, 8, 8, 4, 4, 2, 2};
    size_t all = 0;
    for (int i = 0; i < 7; i++) all += rows((w - x0[i] + dx[i] - 1) / dx[i], (h - y0[i] + dy[i] - 1) / dy[i]);
    return all;
}

std::string read_wav(std::string_view s, double max_seconds, Audio& out) {
    if (s.size() < 12 || s.substr(0, 4) != "RIFF" || s.substr(8, 4) != "WAVE") return "not a WAV sound";
    uint32_t kind = 0, channels = 0, rate = 0, align = 0, bits = 0;
    std::string_view samples;
    bool format = false, data = false;
    for (size_t at = 12; s.size() - at >= 8 && !data;) {
        const std::string_view id = s.substr(at, 4);
        const size_t n = le(s, at + 4, 4);
        at += 8;
        if (n > s.size() - at) return kBadSound;
        if (id == "fmt ") {
            if (format || n < 16) return kBadSound;
            format = true;
            kind = le(s, at, 2), channels = le(s, at + 2, 2), rate = le(s, at + 4, 4), align = le(s, at + 12, 2), bits = le(s, at + 14, 2);
            if (kind == 0xfffe && n >= 40) kind = le(s, at + 24, 2);     // (the "extensible" one says it further on)
        } else if (id == "data") {
            if (!format) return kBadSound;
            data = true;
            samples = s.substr(at, n);
        }
        at = std::min(at + n + (n & 1), s.size());
    }
    if (!data) return kBadSound;
    if (!(kind == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32)) && !(kind == 3 && bits == 32)) return "a kind of WAV that can't be used";
    if (channels < 1 || channels > 2 || rate < 8000 || rate > 96000) return "a kind of WAV that can't be used";
    if (align != channels * bits / 8) return kBadSound;
    const size_t frames = samples.size() / align;
    if (!frames) return "a sound with nothing in it";
    const double seconds = (double)frames / rate;
    if (seconds > max_seconds) return "longer than " + std::to_string((int)max_seconds) + " seconds";
    // Written anew with 16 bits, so that whoever plays it gets this one plain kind.
    const size_t n = frames * channels, step = bits / 8;
    std::string w = "RIFF";
    w.reserve(44 + n * 2);
    put(w, (uint32_t)(36 + n * 2), 4);
    w += "WAVEfmt ";
    put(w, 16, 4); put(w, 1, 2); put(w, channels, 2); put(w, rate, 4); put(w, rate * channels * 2, 4); put(w, channels * 2, 2); put(w, 16, 2);
    w += "data";
    put(w, (uint32_t)(n * 2), 4);
    for (size_t i = 0; i < n; i++) {
        const size_t at = i * step;
        int v;
        if (kind == 3) {
            const uint32_t raw = le(samples, at, 4);
            float x;
            memcpy(&x, &raw, 4);
            v = std::isfinite(x) ? (int)std::lround(std::clamp(x, -1.0f, 1.0f) * 32767.0f) : 0;
        } else if (bits == 8) v = ((int)(uint8_t)samples[at] - 128) * 256;
        else v = (int16_t)le(samples, at + step - 2, 2);       // the two upper bytes
        put(w, (uint16_t)v, 2);
    }
    out = {std::move(w), seconds};
    return "";
}

std::string lower(std::string s) {
    for (char& c : s) if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    return s;
}

// One of the two lists. use(i, path): "" or why that file can't be used.
void each(const nlohmann::json& theme, const char* list, const char* one, const char* const* names, int count,
          const std::function<std::string(int, const std::string&)>& use, std::vector<std::string>& notes) {
    const auto it = theme.find(list);
    if (it == theme.end()) return;
    if (!it->is_object()) { notes.push_back(std::string("\"") + list + "\" is not a list of names and files"); return; }
    int unknown = 0;
    bool pages = false;
    for (const auto& [key, value] : it->items()) {
        if (key.starts_with("page-")) { pages = true; continue; }       // pictures for behind a page, which the theme builder puts here
        int i = 0;
        while (i < count && key != names[i]) i++;
        if (i == count) { unknown++; continue; }
        const std::string why = value.is_string() ? use(i, value.get<std::string>()) : "not a file's name";
        if (!why.empty()) notes.push_back(std::string(one) + " \"" + key + "\" left out: " + why);
    }
    if (pages) notes.push_back("pictures behind a page are not supported yet");
    if (unknown) notes.push_back(std::to_string(unknown) + " unknown " + one + (unknown == 1 ? " name" : " names"));
}

}  // namespace

void Media::add(const Media& over) {
    for (int i = 0; i < ICONS; i++) if (over.icons[i]) icons[i] = over.icons[i];
    for (int i = 0; i < SOUNDS; i++) if (over.sounds[i]) sounds[i] = over.sounds[i];
    for (int i = 0; i < CORNERS; i++) if (over.boost.corner[i]) boost.corner[i] = over.boost.corner[i];
    if (over.boost.row) boost.row = over.boost.row;
}
int Media::icon_count() const { return (int)std::count_if(icons.begin(), icons.end(), [](const auto& p) { return p != nullptr; }); }
int Media::sound_count() const { return (int)std::count_if(sounds.begin(), sounds.end(), [](const auto& p) { return p != nullptr; }); }

bool good_path(const std::string& path, bool icon) { return icon ? good_path_in(path, "icons/", ".png") : good_path_in(path, "sounds/", ".wav"); }

bool good_path_in(const std::string& path, const std::string& folder, const std::string& ending) {
    if (path.size() > 255) return false;
    for (unsigned char c : path) if (c < 0x20 || c == 0x7f || strchr("\\:*?\"<>|", c)) return false;
    const std::string p = lower(path);
    if (!p.starts_with(folder)) return false;
    for (size_t i = 0; i <= p.size();) {
        const size_t e = std::min(p.find('/', i), p.size());
        // (Windows drops a dot or a space at the end of a name, and would open another one)
        if (e == i || p[i] == '.' || p[e - 1] == '.' || p[e - 1] == ' ') return false;
        i = e + 1;
    }
    return p.ends_with(ending);
}

std::string read_png(const std::string& file, Picture& out) {
    const std::string_view s = file;
    if (s.size() < 8 || memcmp(s.data(), "\x89PNG\r\n\x1a\n", 8) != 0) return "not a PNG picture";
    uint32_t w = 0, h = 0;
    int bits = 0;
    bool interlaced = false, end = false, palette = false;
    std::string packed;
    std::string plain(s.substr(0, 8));          // the picture without the parts that nobody needs
    for (size_t at = 8; !end;) {
        if (s.size() - at < 12) return kBadPng;
        const size_t n = be32(s, at);
        if (n > s.size() - at - 12) return kBadPng;
        const std::string_view kind = s.substr(at + 4, 4), body = s.substr(at + 8, n);
        if (userplugins::crc32(std::string(s.substr(at + 4, n + 4))) != be32(s, at + 8 + n)) return kBadPng;
        if ((at == 8) != (kind == "IHDR")) return kBadPng;
        if (kind == "IHDR") {
            if (n != 13) return kBadPng;
            w = be32(body, 0), h = be32(body, 4);
            const int depth = (uint8_t)body[8], color = (uint8_t)body[9];
            if (w < kMinSide || h < kMinSide) return "smaller than 16 x 16 pixels";
            if (w > kMaxSide || h > kMaxSide) return "larger than 1024 x 1024 pixels";
            const int parts = color == 0 || color == 3 ? 1 : color == 2 ? 3 : color == 4 ? 2 : color == 6 ? 4 : 0;
            const bool packed_bits = depth == 1 || depth == 2 || depth == 4;
            if (!parts || !(depth == 8 || (depth == 16 && color != 3) || (packed_bits && parts == 1)) || body[10] || body[11] || (uint8_t)body[12] > 1) return kBadPng;
            bits = parts * depth;
            interlaced = body[12] == 1;
            palette = color != 3;
        } else if (kind == "PLTE") {
            if (!n || n % 3 || n > 768) return kBadPng;
            palette = true;
        } else if (kind == "IDAT") {
            if (!palette) return kBadPng;
            packed += body;
        } else if (kind == "IEND") end = true;
        else if (!(kind[0] & 0x20)) return kBadPng;      // a part that has to be understood
        if (!(kind[0] & 0x20) || kind == "tRNS") plain += s.substr(at, n + 12);
        at += n + 12;
    }
    // Unpacked once into exactly the room that its size asks for: stb_image lets its buffer grow for as long as more comes.
    const size_t rows = png_rows(w, h, bits, interlaced);
    if (packed.size() < 6 || rows / 1032 > packed.size() || ((uint8_t)packed[0] & 15) != 8 || ((uint8_t)packed[1] & 0x20)) return kBadPng;
    std::string pixels;
    if (!userplugins::inflate(packed.substr(2, packed.size() - 6), rows, pixels)) return kBadPng;
    int gw = 0, gh = 0, had = 0;
    const std::unique_ptr<stbi_uc, void (*)(void*)> got(stbi_load_from_memory((const stbi_uc*)plain.data(), (int)plain.size(), &gw, &gh, &had, 4), stbi_image_free);
    if (!got || gw != (int)w || gh != (int)h) return kBadPng;
    Picture p{gw, gh, std::vector<uint8_t>(got.get(), got.get() + (size_t)gw * gh * 4)};
    if (std::max(gw, gh) > kKeptSide) {
        const double by = (double)kKeptSide / std::max(gw, gh);
        const int sw = std::max(1, (int)std::lround(gw * by)), sh = std::max(1, (int)std::lround(gh * by));
        p = {sw, sh, fitted(p, sw, sh, false)};
    }
    out = std::move(p);
    return "";
}

// The filter of ITU-R BS.1770: how loud a tone seems depends on its pitch. Two biquads, made for this rate.
struct Heard {
    double b[2][3], a[2][2], z[2][2] = {};
    explicit Heard(double rate) {
        const double pi = 3.14159265358979323846;
        double k = std::tan(pi * 1681.974450955533 / rate), q = 0.7071752369554196;
        const double high = std::pow(10, 3.999843853973347 / 20), mid = std::pow(high, 0.4996667741545416);
        double n = 1 + k / q + k * k;
        b[0][0] = (high + mid * k / q + k * k) / n, b[0][1] = 2 * (k * k - high) / n, b[0][2] = (high - mid * k / q + k * k) / n;
        a[0][0] = 2 * (k * k - 1) / n, a[0][1] = (1 - k / q + k * k) / n;
        k = std::tan(pi * 38.13547087602444 / rate), q = 0.5003270373238773, n = 1 + k / q + k * k;
        b[1][0] = 1, b[1][1] = -2, b[1][2] = 1;
        a[1][0] = 2 * (k * k - 1) / n, a[1][1] = (1 - k / q + k * k) / n;
    }
    double operator()(double x) {
        for (int i = 0; i < 2; i++) {
            const double y = b[i][0] * x + z[i][0];
            z[i][0] = b[i][1] * x - a[i][0] * y + z[i][1];
            z[i][1] = b[i][2] * x - a[i][1] * y;
            x = y;
        }
        return x;
    }
};

Level level(const std::string& wav) {
    Level out;
    const int channels = (int)le(wav, 22, 2);
    const double rate = le(wav, 24, 4);
    const size_t frames = (wav.size() - 44) / 2 / channels, step = std::max<size_t>(1, (size_t)(rate / 40));    // 25 ms
    std::vector<double> sums(frames / step + 1);
    for (int c = 0; c < channels; c++) {
        Heard heard(rate);
        for (size_t i = 0; i < frames; i++) {
            const double x = (int16_t)le(wav, 44 + (i * channels + c) * 2, 2) / 32768.0, y = heard(x);
            out.peak = std::max(out.peak, std::abs(x));
            sums[i / step] += y * y * (channels == 1 ? 2 : 1);          // one channel comes out of both speakers
        }
    }
    auto most = [&](size_t n) {
        double now = 0, top = 0;
        for (size_t i = 0; i < sums.size(); i++) {
            now += sums[i] - (i >= n ? sums[i - n] : 0);
            top = std::max(top, now);
        }
        return std::sqrt(top / (double)(n * step));
    };
    out.moment = most(4), out.longer = most(16);
    return out;
}

void no_louder(std::string& wav, const Level& than) {
    const Level now = level(wav);
    double by = 1;
    for (auto [have, may] : {std::pair{now.peak, than.peak}, std::pair{now.moment, than.moment}, std::pair{now.longer, than.longer}})
        if (have > may) by = std::min(by, may / have);
    if (by >= 1) return;
    for (size_t at = 44; at + 1 < wav.size(); at += 2) {
        const int v = (int)((int16_t)le(wav, at, 2) * by);      // (towards silence, so never above)
        wav[at] = (char)v, wav[at + 1] = (char)(v >> 8);
    }
}

void at_least(std::string& wav, double seconds) {
    const size_t frame = le(wav, 32, 2), size = (size_t)(seconds * le(wav, 24, 4)) * frame;
    if (wav.size() - 44 >= size) return;
    wav.resize(44 + size);
    for (auto [at, v] : {std::pair<size_t, size_t>{4, size + 36}, {40, size}})
        for (int i = 0; i < 4; i++) wav[at + i] = (char)(v >> (8 * i));
}

std::string read_sound(const std::string& file, double max_seconds, Audio& out) { return read_wav(file, max_seconds, out); }

std::vector<uint8_t> fitted(const Picture& p, int w, int h, bool bgra) {
    std::vector<uint8_t> out(w > 0 && h > 0 ? (size_t)w * h * 4 : 0);
    if (out.empty() || p.w <= 0 || p.h <= 0 || p.rgba.size() != (size_t)p.w * p.h * 4) return out;
    const double by = std::min((double)w / p.w, (double)h / p.h);
    const int iw = std::clamp((int)std::lround(p.w * by), 1, w), ih = std::clamp((int)std::lround(p.h * by), 1, h);
    const int left = (w - iw) / 2, top = (h - ih) / 2;
    for (int y = 0; y < ih; y++)
        for (int x = 0; x < iw; x++) {
            // The mean of what lies below the new pixel, each by its share and its alpha.
            const double x0 = (double)x * p.w / iw, x1 = (double)(x + 1) * p.w / iw, y0 = (double)y * p.h / ih, y1 = (double)(y + 1) * p.h / ih;
            double sum[4] = {}, area = 0;
            for (int sy = (int)y0; sy < p.h && sy < y1; sy++)
                for (int sx = (int)x0; sx < p.w && sx < x1; sx++) {
                    const double part = (std::min(x1, sx + 1.0) - std::max(x0, (double)sx)) * (std::min(y1, sy + 1.0) - std::max(y0, (double)sy));
                    if (part <= 0) continue;
                    const uint8_t* c = &p.rgba[((size_t)sy * p.w + sx) * 4];
                    for (int k = 0; k < 3; k++) sum[k] += c[k] * (c[3] / 255.0) * part;
                    sum[3] += c[3] * part;
                    area += part;
                }
            if (area <= 0) continue;
            uint8_t* to = &out[((size_t)(y + top) * w + x + left) * 4];
            const double alpha = sum[3] / area;
            for (int k = 0; k < 3; k++) {
                const double v = alpha > 0 ? sum[k] / area * 255 / alpha : 0;
                to[bgra ? 2 - k : k] = (uint8_t)std::lround(std::clamp(v, 0.0, 255.0));
            }
            to[3] = (uint8_t)std::lround(alpha);
        }
    return out;
}

std::string read_in_folder(const std::filesystem::path& folder, const std::string& path, size_t max, std::string& out) {
    namespace fs = std::filesystem;
    fs::path p = folder;
    std::error_code ec;
    for (size_t i = 0; i < path.size();) {
        const size_t e = std::min(path.find('/', i), path.size());
        p /= fs::path(std::u8string(path.begin() + i, path.begin() + e));
        const auto type = fs::symlink_status(p, ec).type();
        if (type == fs::file_type::not_found) return "the file isn't there";
        if (ec) return "could not be read";
        if (type == fs::file_type::symlink) return "a link, not a file";
#ifdef _WIN32
        const DWORD flags = GetFileAttributesW(p.c_str());
        if (flags == INVALID_FILE_ATTRIBUTES) return "could not be read";
        if (flags & FILE_ATTRIBUTE_REPARSE_POINT) return "a link, not a file";
#endif
        if (type != (e == path.size() ? fs::file_type::regular : fs::file_type::directory)) return "not a file";
        i = e + 1;
    }
    const uintmax_t size = fs::file_size(p, ec);
    if (ec) return "could not be read";
    if (size > max) return "too big";
    std::ifstream f(p, std::ios::binary);
    out.assign((size_t)size, '\0');
    if (!f.is_open() || !f.read(out.data(), (std::streamsize)size) || f.peek() != std::char_traits<char>::eof()) return "could not be read";
    return "";
}

Media load(const nlohmann::json& theme, const Read& read, std::vector<std::string>& notes) {
    Media m;
    size_t left = kMaxAll;
    // A file that several names share is read once.
    auto bytes = [&](const std::string& path, std::string& out) -> std::string {
        if (!left) return "too big";
        std::string why = read(path, std::min(kMaxFile, left), out);
        if (why.empty() && out.size() > std::min(kMaxFile, left)) why = "too big";
        if (why.empty()) left -= out.size();
        return why;
    };
    std::map<std::string, std::pair<std::string, std::shared_ptr<const Picture>>> pictures;
    each(theme, "icons", "icon", kIconNames, ICONS, [&](int i, const std::string& path) -> std::string {
        if (!good_path(path, true)) return "it has to be a .png in the folder \"icons\"";
        auto [it, fresh] = pictures.try_emplace(lower(path));
        if (fresh) {
            std::string file;
            auto p = std::make_shared<Picture>();
            std::string& why = it->second.first;
            if ((why = bytes(path, file)).empty() && (why = read_png(file, *p)).empty()) it->second.second = std::move(p);
        }
        m.icons[i] = it->second.second;
        return it->second.first;
    }, notes);
    std::map<std::string, std::pair<std::string, std::string>> sounds;
    each(theme, "sounds", "sound", kSoundNames, SOUNDS, [&](int i, const std::string& path) -> std::string {
        if (!good_path(path, false)) return "it has to be a .wav in the folder \"sounds\"";
        auto [it, fresh] = sounds.try_emplace(lower(path));
        if (fresh) it->second.first = bytes(path, it->second.second);
        if (!it->second.first.empty()) return it->second.first;
        auto a = std::make_shared<Audio>();
        std::string why = read_sound(it->second.second, i == RING ? kMaxRingSeconds : kMaxSeconds, *a);
        if (why.empty()) m.sounds[i] = std::move(a);
        return why;
    }, notes);
    return m;
}

}  // namespace theme_assets
