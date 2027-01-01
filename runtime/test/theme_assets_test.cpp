// The pictures and sounds of a theme (ui/theme_assets.cpp), good, broken and hostile ones. Built and run by
// test/theme_assets_test.sh, which also runs it with the address and undefined behaviour sanitizers.
#include "ui/theme_assets.h"
#include "core/zip_read.h"
#include "png_fixture.h"
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <sys/stat.h>
#include <unistd.h>

using namespace theme_assets;
namespace fs = std::filesystem;

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

using namespace png_fixture;
static std::string wav(int rate, int channels, int bits, const std::string& samples, int kind = 1) {
    return "RIFF" + le((uint32_t)(36 + samples.size()), 4) + "WAVEfmt " + le(16, 4) + le(kind, 2) + le(channels, 2) + le(rate, 4) +
           le((uint32_t)rate * channels * bits / 8, 4) + le(channels * bits / 8, 2) + le(bits, 2) + "data" + le((uint32_t)samples.size(), 4) + samples;
}
static std::string why_png(const std::string& f) { Picture p; return read_png(f, p); }
static std::string why_sound(const std::string& f, double max = 10) { Audio a; return read_sound(f, max, a); }

int main() {
    // ---- pictures
    Picture p;
    CHECK(read_png(png(32, 32), p).empty() && p.w == 32 && p.h == 32 && p.rgba.size() == 32 * 32 * 4);
    CHECK(p.rgba[0] == 0xff && p.rgba[1] == 0x80 && p.rgba[2] == 0x10 && p.rgba[3] == 0xff);
    CHECK(read_png(png(1024, 512), p).empty() && p.w == 256 && p.h == 128 && p.rgba[4 * 1000 + 1] == 0x80);
    CHECK(why_png(png(15, 64)) == "smaller than 16 x 16 pixels");
    CHECK(why_png(png(1025, 16)) == "larger than 1024 x 1024 pixels");
    CHECK(why_png(kSig + head(0xffffffff, 0xffffffff) + part("IDAT", "x") + part("IEND", "")) == "larger than 1024 x 1024 pixels");
    for (const std::string& f : {std::string(), std::string("x"), std::string("GIF89a"), std::string("<svg onload='x'/>"), std::string("MZ\x90\0", 4), std::string("\xff\xd8\xff\xe0")})
        CHECK(why_png(f) == "not a PNG picture");
    const std::string good = png(32, 32);
    for (size_t n = 8; n < good.size(); n += n < 100 ? 1 : 97) CHECK(!why_png(good.substr(0, n)).empty());      // cut off anywhere
    for (size_t i = 8; i < good.size(); i += i < 100 ? 1 : 61) { std::string bad = good; bad[i] ^= 0x41; CHECK(!why_png(bad).empty()); }
    // Pixels that unpack to far more than the size in the header says (a "bomb"), and to less.
    CHECK(!why_png(kSig + head(16, 16) + part("IDAT", stored(std::string(4 << 20, '\0'))) + part("IEND", "")).empty());
    CHECK(!why_png(kSig + head(64, 64) + part("IDAT", stored(rows(64, 63, "abcd"))) + part("IEND", "")).empty());
    CHECK(!why_png(kSig + head(1024, 1024) + part("IDAT", stored("abc")) + part("IEND", "")).empty());
    CHECK(!why_png(kSig + part("IEND", "")).empty());
    CHECK(!why_png(kSig + head(16, 16) + part("IEND", "")).empty());
    CHECK(!why_png(kSig + head(16, 16) + head(16, 16) + part("IDAT", stored(rows(16, 16, "abcd"))) + part("IEND", "")).empty());
    CHECK(!why_png(kSig + head(16, 16, 8, 3) + part("IDAT", stored(rows(16, 16, std::string(1, '\x05')))) + part("IEND", "")).empty());     // no palette
    CHECK(!why_png(kSig + head(16, 16, 7, 6) + part("IDAT", stored(rows(16, 16, "abcd"))) + part("IEND", "")).empty());
    const std::string pal = kSig + head(16, 16, 8, 3) + part("PLTE", "abcdef") + part("tRNS", std::string("\x80", 1)) + part("IDAT", stored(rows(16, 16, std::string(1, '\0')))) + part("IEND", "");
    CHECK(read_png(pal, p).empty() && p.rgba[0] == 'a' && p.rgba[3] == 0x80);
    CHECK(read_png(kSig + head(16, 16, 16, 6) + part("IDAT", stored(rows(16, 16, std::string("\xff\xff\x80\x80\0\0\xff\xff", 8)))) + part("IEND", ""), p).empty() && p.rgba[1] == 0x80);
    // interlaced: seven small pictures in one, 16 x 16 of one grey
    std::string laced;
    for (auto [w, h] : {std::pair{2, 2}, {2, 2}, {4, 2}, {4, 4}, {8, 4}, {8, 8}, {16, 8}}) laced += rows(w, h, "\x77");
    CHECK(read_png(kSig + head(16, 16, 8, 0, 1) + part("IDAT", stored(laced)) + part("IEND", ""), p).empty() && p.rgba[4 * 99] == 0x77);
    // Text in it isn't needed by anybody
    CHECK(why_png(kSig + head(16, 16) + part("tEXt", std::string("a\0b", 3)) + part("IDAT", stored(rows(16, 16, "abcd"))) + part("IEND", "")).empty());

    // Other sizes: the shape stays, the rest is clear, colours aren't darker at the edge.
    read_png(png(32, 16, "\xff\xff\xff\x80"), p);
    auto icon = fitted(p, 16, 16, true);
    CHECK(icon.size() == 16 * 16 * 4 && icon[3] == 0 && icon[(8 * 16 + 8) * 4 + 3] == 0x80 && icon[(8 * 16 + 8) * 4] == 0xff);
    CHECK(fitted(p, 16, 16, false)[(8 * 16 + 8) * 4] == 0xff);
    read_png(png(16, 16, "\x01\x02\x03\xff"), p);
    icon = fitted(p, 16, 16, true);
    CHECK(icon[0] == 3 && icon[1] == 2 && icon[2] == 1);
    CHECK(fitted(p, 0, 16, true).empty() && fitted(p, 48, 48, true).size() == 48 * 48 * 4);

    // ---- sounds
    Audio a;
    CHECK(read_sound(wav(8000, 1, 16, std::string(16000, '\x01')), 10, a).empty() && std::abs(a.seconds - 1) < 1e-6 && a.data.size() == 44 + 16000);
    CHECK(read_sound(wav(44100, 2, 24, std::string("\x00\x34\x12\x00\x00\x80", 6)), 10, a).empty() && a.data.substr(44) == std::string("\x34\x12\x00\x80", 4));
    CHECK(read_sound(wav(8000, 1, 8, std::string("\x80\xff\x00", 3)), 10, a).empty() && a.data.substr(44) == std::string("\0\0\0\x7f\0\x80", 6));
    const float samples[] = {1.0f, -7.0f, NAN};
    CHECK(read_sound(wav(8000, 1, 32, std::string((const char*)samples, 12), 3), 10, a).empty() && a.data.substr(44) == std::string("\xff\x7f\x01\x80\0\0", 6));
    CHECK(why_sound(wav(8000, 1, 16, std::string(16000 * 10 + 2, '\0'))) == "longer than 10 seconds");
    CHECK(why_sound(wav(8000, 1, 16, std::string(16000 * 10 + 2, '\0')), 30).empty());
    for (const std::string& f : {wav(8000, 0, 16, "abcd"), wav(8000, 6, 16, "abcdefghijkl"), wav(1, 1, 16, "abcd"), wav(0x7fffffff, 1, 16, "abcd"), wav(8000, 1, 12, "abcd"), wav(8000, 1, 16, "abcd", 2)})
        CHECK(why_sound(f) == "a kind of WAV that can't be used");
    CHECK(why_sound(wav(8000, 1, 16, "")) == "a sound with nothing in it");
    const std::string w = wav(8000, 1, 16, "abcdefgh");
    for (size_t n = 0; n < w.size(); n++) CHECK(!why_sound(w.substr(0, n)).empty());
    std::string huge = w;
    huge.replace(40, 4, "\xff\xff\xff\xff");
    CHECK(!why_sound(huge).empty());
    for (size_t i = 0; i < 44; i++) for (int v : {0, 0x7f, 0x80, 0xff}) { std::string bad = w; bad[i] = (char)v; why_sound(bad); }      // (no fault)

    for (const std::string& f : {std::string(), std::string("x"), std::string("OggS"), std::string("fLaC"), std::string("\xff\xfb"), std::string("\xff\xff\xff\xff"), std::string("<html>"), std::string("ID3\x04\0\0\0\0\0\0", 10)})
        CHECK(why_sound(f) == "not a WAV sound");
    // How loud: a tone of 1 kHz that is as loud as can be, out of both speakers, is 0 dB in BS.1770's measure
    auto tone = [](int channels, double high, double hz) {
        std::string t;
        for (int i = 0; i < 48000 * channels; i++) t += le((uint16_t)(int16_t)std::lround(32767 * high * std::sin(6.283185307 * hz * (i / channels) / 48000)), 2);
        return wav(48000, channels, 16, t);
    };
    auto db = [](double x) { return 20 * std::log10(x); };
    for (int channels : {1, 2}) {
        const Level l = level(tone(channels, 1, 997));
        CHECK(l.peak > 0.99 && std::abs(db(l.moment) - 0.691) < 0.1 && std::abs(db(l.longer) - 0.691) < 0.1);
    }
    CHECK(std::abs(db(level(tone(1, 0.1, 997)).longer) - 0.691 + 20) < 0.1 && level(tone(1, 1, 4000)).moment > 1.3 * level(tone(1, 1, 300)).moment);
    CHECK(level(wav(8000, 1, 16, "ab")).peak > 0 && level(wav(8000, 2, 16, std::string(4, '\0'))).longer == 0);
    std::string quiet = tone(1, 0.01, 997);
    const std::string as_it_was = quiet;
    no_louder(quiet, {0.5, 0.2, 0.2});
    CHECK(quiet == as_it_was);           // never turned up

    // ---- names of files
    for (const char* ok : {"icons/a.png", "Icons/Sub folder/B.PNG", "icons/J\xc3\xb6rg.png"}) CHECK(good_path(ok, true));
    for (const char* ok : {"sounds/a.wav", "sounds/b/c.WAV"}) CHECK(good_path(ok, false));
    for (const char* bad : {"", "a.png", "/icons/a.png", "icons/../a.png", "../icons/a.png", "icons/./a.png", "icons//a.png", "icons\\a.png", "C:/icons/a.png", "icons/a.png:b.png",
                            "icons/a.svg", "icons/a.exe", "icons/.png", "icons/b./a.png", "icons/.. /a.png", "https://example.com/a.png", "file:///icons/a.png", "icons/a\n.png", "sounds/a.png"})
        CHECK(!good_path(bad, true));
    CHECK(!good_path("icons/a.wav", false) && !good_path("sounds/a.ogg", false) && !good_path("sounds/a.mp3", false) && !good_path("icons/" + std::string(300, 'a') + ".png", true));

    // ---- a theme
    std::vector<std::string> notes;
    int reads = 0;
    const Read read = [&](const std::string& path, size_t max, std::string& out) -> std::string {
        reads++;
        if (path.find("none") != std::string::npos) return "the file isn't there";
        out = path.ends_with(".png") ? png(32, 32) : path.find("long") != std::string::npos ? wav(8000, 1, 16, std::string(16000 * 13, 'x')) : w;
        return out.size() > max ? "too big" : "";
    };
    Media m = load(nlohmann::json::parse(R"({"icons":{"taskbar":"icons/a.png","tray":"icons/a.png","badge":"icons/none.png","home":5,"tray-unread":"../../x.png","shortcut":"icons/a.png","page-settings":"icons/page-settings.png"},
        "sounds":{"message":"sounds/a.wav","mute":"sounds/long.wav","ring":"sounds/long.wav","startup":"sounds/a.wav"}})"), read, notes);
    CHECK(m.icon_count() == 2 && m.icons[TASKBAR] && m.icons[TASKBAR] == m.icons[TRAY] && !m.icons[BADGE] && !m.icons[HOME] && !m.icons[TRAY_UNREAD]);
    CHECK(m.sound_count() == 2 && m.sounds[MESSAGE] && !m.sounds[MUTE] && m.sounds[RING]);       // a ring may be longer
    CHECK(reads == 4);          // each file once
    auto has = [&](const std::string& n) { for (const auto& x : notes) if (x == n) return true; printf("no note: %s\n", n.c_str()); return false; };
    CHECK(notes.size() == 7 && has("pictures behind a page are not supported yet"));
    CHECK(has("icon \"badge\" left out: the file isn't there") && has("icon \"home\" left out: not a file's name"));
    CHECK(has("icon \"tray-unread\" left out: it has to be a .png in the folder \"icons\"") && has("1 unknown icon name"));
    CHECK(has("sound \"mute\" left out: longer than 10 seconds") && has("1 unknown sound name"));
    for (const char* t : {R"({"icons":[],"sounds":"x"})", R"({"icons":null,"sounds":7})"}) {
        notes.clear();
        m = load(nlohmann::json::parse(t), read, notes);
        CHECK(!m.icon_count() && !m.sound_count() && notes.size() == 2);
    }
    notes.clear();
    CHECK(!load(nlohmann::json::parse(R"({"colors":{}})"), read, notes).icon_count() && notes.empty());
    // No more than 4 MB of a theme's files are read in all
    size_t given = 0;
    load(nlohmann::json::parse(R"({"icons":{"home":"icons/1.png","taskbar":"icons/2.png","badge":"icons/3.png","tray":"icons/4.png"}})"),
         [&](const std::string&, size_t max, std::string& out) -> std::string { CHECK(max <= kMaxFile); out.assign(max, 'x'); given += max; return ""; }, notes);
    CHECK(given == kMaxAll);

    // ---- a folder on the disk
    char made[] = "/tmp/cinder-theme-assets-test.XXXXXX";
    if (!mkdtemp(made)) return 2;
    const fs::path root = made, theme = root / "J\xc3\xb6rg";
    fs::create_directories(theme / "icons" / "deep");
    fs::create_directory(root / "outside");
    auto put = [](const fs::path& f, const std::string& text) { std::ofstream(f, std::ios::binary) << text; };
    put(theme / "icons/a.png", "picture");
    put(theme / "icons/deep/b.png", "deeper");
    put(root / "outside/secret.png", "secret");
    fs::create_symlink(root / "outside/secret.png", theme / "icons/link.png");
    fs::create_directory_symlink(root / "outside", theme / "icons/away");
    fs::create_directory(theme / "icons/folder.png");
    CHECK(mkfifo((theme / "icons/pipe.png").c_str(), 0600) == 0);
    const fs::path folder = theme;
    std::string got;
    CHECK(read_in_folder(folder, "icons/a.png", 100, got).empty() && got == "picture");
    CHECK(read_in_folder(folder, "icons/deep/b.png", 100, got).empty() && got == "deeper");
    got.clear();
    CHECK(read_in_folder(folder, "icons/a.png", 6, got) == "too big");
    CHECK(read_in_folder(folder, "icons/link.png", 100, got) == "a link, not a file");
    CHECK(read_in_folder(folder, "icons/away/secret.png", 100, got) == "a link, not a file");
    CHECK(read_in_folder(folder, "icons/folder.png", 100, got) == "not a file");
    CHECK(read_in_folder(folder, "icons/pipe.png", 100, got) == "not a file");     // (reading one would never end)
    CHECK(read_in_folder(folder, "icons/gone.png", 100, got) == "the file isn't there" && got.empty());
    fs::remove_all(root);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
