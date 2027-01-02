// Pictures' places (core/inline_icons.cpp) without Phoenix: every way a download can end, at every step,
// and whether its place among the 240 and among the six downloads at once comes back, once. Then what
// Phoenix is handed, and that pictures nobody shows give their memory back. The runtime's own file is
// linked in; the network, the clock, the window and Phoenix's paint are made up here.
//   sh test/inline_images_test.sh   or   test\inline_images_test.cmd   (from runtime/)
#include <windows.h>
#ifdef _WIN32
#include <process.h>
#else
#include <cerrno>
#include <dlfcn.h>
#include <pthread.h>
#include <sys/wait.h>
#include <unistd.h>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "plugins/messageLogger/render.h"
#endif
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <functional>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <vector>
#include "core/fetch.h"
#include "core/image_policy.h"
#include "core/inline_icons.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/page_picture.h"
#include "ui/tooltip.h"
#include "ui/ui_scale.h"

using namespace std::chrono_literals;
static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s failed\n", __LINE__, #c); } } while (0)

// ---- time
static std::mutex g_time_mu;
static std::condition_variable g_time_cv;
static TestClock::time_point g_now{} ;
static int g_waiting_threads = 0;
TestClock::time_point TestClock::now() noexcept { std::lock_guard<std::mutex> l(g_time_mu); return g_now; }
void TestClock::wait(duration d) {
    std::unique_lock<std::mutex> l(g_time_mu);
    const auto end = g_now + d;
    g_waiting_threads++;
    g_time_cv.wait(l, [&] { return g_now >= end; });
    g_waiting_threads--;
}

// ---- the network: downloads wait here until the test ends them
struct Load { std::string url; std::function<void(FetchResult)> done; };
static std::mutex g_net_mu;
static std::vector<Load> g_loads;
static size_t g_started = 0, g_most = 0;
static bool g_no_thread = false;      // cinder_fetch's own answer when Windows gives it no thread
void cinder_fetch_no_redirect(std::string, std::string url, std::vector<std::pair<std::string, std::string>>, std::string,
                              std::function<void(FetchResult)> done) {
    if (g_no_thread) { g_started++; FetchResult r; r.error = "no thread"; done(r); return; }
    std::lock_guard<std::mutex> l(g_net_mu);
    g_loads.push_back({std::move(url), std::move(done)});
    g_started++;
    g_most = (std::max)(g_most, g_loads.size());
}
#ifdef __linux__
// The system has no thread left: std::thread throws.
static std::atomic<bool> g_refuse{false};
extern "C" int pthread_create(pthread_t* t, const pthread_attr_t* a, void* (*f)(void*), void* p) noexcept {
    static const auto real = (int (*)(pthread_t*, const pthread_attr_t*, void* (*)(void*), void*))dlsym(RTLD_NEXT, "pthread_create");
    return g_refuse ? EAGAIN : real(t, a, f, p);
}
#endif
static size_t running() { std::lock_guard<std::mutex> l(g_net_mu); return g_loads.size(); }

// A 3 x 2 PNG: half-transparent red, the second pixel blue.
static const unsigned char kPng[] = {
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x02,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x9d, 0x74, 0x66, 0x1a, 0x00, 0x00, 0x00, 0x19, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0xd0,
    0xc0, 0xc0, 0xf0, 0xff, 0xff, 0x7f, 0x06, 0x86, 0x06, 0x46, 0x08, 0x07, 0x02, 0x00, 0x71, 0x4c, 0x06, 0x7d, 0xb1, 0x9f, 0x99, 0x7d, 0x00, 0x00,
    0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82};

enum End { Good, NotFound, TooMany, ServerError, NoNetwork, Garbage, Empty, Redirect, kEnds };
static const char* const kEndNames[kEnds] = {"loaded", "404", "429", "503", "no network", "no picture", "empty", "redirect"};
static FetchResult result(End end) {
    FetchResult r;
    r.status = end == NotFound ? 404 : end == TooMany ? 429 : end == ServerError ? 503 : end == NoNetwork ? 0 : end == Redirect ? 302 : 200;
    if (end == Good) r.body.assign((const char*)kPng, sizeof kPng);
    if (end == Garbage) r.body = "<html>";
    return r;
}
// Ends one running download, on a thread of its own as cinder_fetch does. False: none is running.
static bool end_one(End end, size_t which = 0) {
    Load l;
    {
        std::lock_guard<std::mutex> lk(g_net_mu);
        if (g_loads.empty()) return false;
        which %= g_loads.size();
        l = std::move(g_loads[which]);
        g_loads.erase(g_loads.begin() + (long long)which);
    }
    std::thread([&] { l.done(result(end)); }).join();
    return true;
}

// ---- the rest of the runtime
void vp_log(const char*, ...) {}
void cinder_exception_stopped(const void*) noexcept {}
static uint8_t g_exe[64];
static std::vector<std::array<float, 4>> boxes;
static void* paint_svg(void*, const float* b, void*, const uint8_t*, size_t, const float*, const float*, void*) {
    boxes.push_back({b[0], b[1], b[2], b[3]});
    return nullptr;
}
static int g_painted = 0;
// Phoenix's window, as far as pictures go: it keeps a picture's pixels in its atlas under the picture's id, notes a
// Weak of the Arc of nothing the picture starts with, and drops both once that Arc is gone.
static std::map<uint64_t, uint64_t*> g_atlas;
static uint64_t g_last_id = 0;
static float g_last_bounds[4];
static bool g_layout_ok = true, g_painting_seen = true, g_keep_reference = false;
static uint8_t* g_kept = nullptr;
template <class T> static T at(const void* p, size_t off) { T v; memcpy(&v, (const uint8_t*)p + off, sizeof v); return v; }
static void* paint_image(void*, const float* bounds, const float*, const float*, void* arc, size_t frame, uint8_t gray) {
    g_painted++;
    g_painting_seen = g_painting_seen && inline_image_painting();
    memcpy(g_last_bounds, bounds, sizeof g_last_bounds);
    // The layout of 2.0.101989 (field render_image_shift = 8): RenderImage is 0x10 into the Arc.
    uint64_t* alive = at<uint64_t*>(arc, 0x10);
    g_last_id = at<uint64_t>(arc, 0x108);
    const uint8_t* pixels = at<const uint8_t*>(arc, 0x120);
    g_layout_ok = g_layout_ok && frame == 0 && gray == 0 && alive && alive[0] == 1 && alive[1] >= 1 &&
        at<uint64_t>(arc, 0x18) == 0 && at<uint32_t>(arc, 0x20) == 0 && at<uint8_t>(arc, 0x68) == 2 &&
        at<uint32_t>(arc, 0xfc) == 0xffffffffu && at<uint64_t>(arc, 0x110) == 1 &&
        at<uint64_t>(arc, 0x118) == 24 && at<uint64_t>(arc, 0x128) == 24 && at<uint32_t>(arc, 0x130) == 3 &&
        at<uint32_t>(arc, 0x134) == 2 && at<uint32_t>(arc, 0x138) == 0x10d01 && at<uint64_t>(arc, 0x140) == 1ull << 32 &&
        at<float>(arc, 0x150) == 1.0f && !memcmp(pixels, "\0\0\xff\x80\xff\0\0\xff", 8);   // B, G, R, alpha
    if (g_atlas.emplace(g_last_id, alive).second) InterlockedIncrement64((volatile LONG64*)alive + 1);
    if (g_keep_reference) g_kept = (uint8_t*)arc;
    else InterlockedDecrement64((volatile LONG64*)arc);   // Phoenix consumes the reference
    return nullptr;
}
// What the window does between frames. Returns how many pictures it let go.
static size_t window_looks() {
    return std::erase_if(g_atlas, [](const auto& e) {
        if (InterlockedCompareExchange64((volatile LONG64*)e.second, 0, 0) != 0) return false;
        CHECK(InterlockedDecrement64((volatile LONG64*)e.second + 1) == 1);   // Cinder's, so Phoenix doesn't free it
        return true;
    });
}
// The version of Discord, and the fields its map has. Read as core/symbols.cpp does.
static std::string g_build = kCinderBaseline;
static std::map<std::string, int64_t> g_fields = {{"render_image_shift", 8}, {"text_run_size", 0x30}};
const char* cinder_build() { return g_build.c_str(); }
bool cinder_is_baseline() { return g_build == kCinderBaseline; }
static bool g_have_line = true;
static uint8_t g_paint_line[16];
uint8_t* cinder_symbol_opt(const char* name) {
    return !strcmp(name, "paint_svg") ? (uint8_t*)&paint_svg : !strcmp(name, "paint_image") ? (uint8_t*)&paint_image :
           !strcmp(name, "paint_line") && g_have_line ? g_paint_line : nullptr;
}
int64_t cinder_field_opt(const char* name, int64_t absent) { auto f = g_fields.find(name); return f == g_fields.end() ? absent : f->second; }
int64_t cinder_field(const char* name, int64_t baseline) { return cinder_field_opt(name, cinder_is_baseline() ? baseline : kNoField); }
void* modal_app() { return g_exe; }
static std::vector<std::string> labels;
void cinder_tooltip_region(const float b[4], const std::string& tip, const void*, void*) {
    CHECK(boxes.size() == labels.size() + 1);
    if (!boxes.empty()) for (int j = 0; j < 4; ++j) CHECK(boxes.back()[j] == b[j]);
    labels.push_back(tip);
}

// Pictures of Cinder's own: behind pages, and the home button.
static void own_pictures() {
    const bool layout = g_layout_ok;   // (the fake knows the small picture's only)
    std::vector<uint8_t> px(1920 * 1080 * 4, 0x40);
    CHECK(!inline_image_make(px.data(), 1921, 1) && !inline_image_make(px.data(), 1, 1081) && !inline_image_make(px.data(), 0, 1) && !inline_image_make(nullptr, 1, 1));
    const float box[4] = {0, 0, 1920, 1080};
    window_looks();
    const size_t before = g_atlas.size();
    // A hundred large pictures one after another, 800 MB in all: only the one that is shown stays.
    void* shown = nullptr;
    for (int i = 0; i < 100; i++) {
        void* next = inline_image_make(px.data(), 1920, 1080);
        CHECK(next && inline_image_paint(g_exe, box, 0, next));
        inline_image_free(shown);
        CHECK(window_looks() == (shown ? 1 : 0) && g_atlas.size() == before + 1);
        shown = next;
    }
    // While a paint has it, it stays whole.
    g_keep_reference = true;
    CHECK(inline_image_paint(g_exe, box, 0, shown));
    g_keep_reference = false;
    inline_image_free(shown);
    CHECK(window_looks() == 0 && at<const uint8_t*>(shown, 0x120)[1920 * 1080 * 4 - 1] == 0x40);
    InterlockedDecrement64((volatile LONG64*)g_kept);
    inline_image_free(nullptr);
    CHECK(window_looks() == 1 && g_atlas.size() == before);
    // Never painted, and from several threads at once.
    std::vector<std::thread> all;
    for (int t = 0; t < 4; t++) all.emplace_back([&] { for (int i = 0; i < 50; i++) inline_image_free(inline_image_make(px.data(), 64, 64)); });
    for (auto& t : all) t.join();
    CHECK(window_looks() == 0 && g_atlas.size() == before);
    inline_image_free(nullptr);
    g_layout_ok = layout;
}

// The pictures behind pages (ui/page_picture.cpp), with the real making: one as large as a screen really gets ready.
static uint32_t g_file_w = 0, g_file_h = 0;
namespace plat {
bool decode_image(const std::string&, uint32_t& w, uint32_t& h, std::string& rgba) {
    w = g_file_w, h = g_file_h;
    rgba.assign((size_t)w * h * 4, '\x40');
    return true;
}
static bool g_start_over = true;      // false: the thread goes on by itself, as the real one does
void start_thread(size_t, std::function<void()> fn) {
    std::thread t(std::move(fn));
    if (g_start_over) t.join(); else t.detach();
}
}
// A theme's picture that is ready to be made before inline_icons_init has run, as when Discord starts with the theme on.
struct Early {
    std::mutex mu;
    std::condition_variable cv;
    bool over = false;
    std::string why;
    std::shared_ptr<PageSource> source;
    bool wait(std::chrono::milliseconds most) { std::unique_lock<std::mutex> lk(mu); return cv.wait_for(lk, most, [&] { return over; }); }
};
static Early& early_picture() {
    static auto& all = *new std::vector<Early*>;   // (their threads can outlive main: never freed, and not lost for LeakSanitizer either)
    Early& e = *all.emplace_back(new Early);
    g_file_w = 200, g_file_h = 100;
    plat::g_start_over = false;
    e.source = page_source_still(std::make_shared<const std::string>("early"), 200, 100, [&e](const std::string& why) {
        std::lock_guard<std::mutex> lk(e.mu);
        e.why = why, e.over = true;
        e.cv.notify_all();
    });
    plat::g_start_over = true;
    return e;
}
#ifdef __linux__
// The same in a process of its own, as it is settled once per process. fn's result is how that one ends.
static bool apart(int (*fn)()) {
    const pid_t child = fork();
    if (!child) { alarm(20); exit(fn()); }
    int how = -1;
    return child > 0 && waitpid(child, &how, 0) == child && WIFEXITED(how) && !WEXITSTATUS(how);
}
static int pictures_cant_be_drawn() {
    Early& e = early_picture();
    const bool waits = !e.wait(200ms);
    g_fields.erase("render_image_shift");
    inline_icons_init(g_exe);
    PageFrame now;
    return !(waits && e.wait(10s) && e.why == "it could not be made ready" && !e.source->now(g_exe, now));
}
static int discord_quits_meanwhile() {       // (main's thread ends the process, and the other one still waits)
    return early_picture().wait(200ms);
}
#endif
static void page_pictures() {
    for (auto [w, h, want_w, want_h] : {std::array{1920, 1080, 1920, 1080}, {1620, 1080, 1620, 1080}, {3840, 2160, 1920, 1080}, {1080, 1920, 608, 1080}, {4096, 1, 1920, 1}, {1, 1, 1, 1}}) {
        g_file_w = (uint32_t)w, g_file_h = (uint32_t)h;
        std::string why = "not asked";
        auto source = page_source_still(std::make_shared<const std::string>(std::to_string(w) + "x" + std::to_string(h)), w, h, [&](const std::string& s) { why = s; });
        PageFrame now;
        CHECK(why.empty() && source->now(g_exe, now) && now.image && now.w == want_w && now.h == want_h);
        if (!now.image) continue;
        // One that is another size than its file says isn't used; the first frame of a GIF may be smaller.
        const std::string name = std::to_string(w) + "x" + std::to_string(h);
        CHECK(page_picture_whole(name, w, h).empty() && !page_picture_whole(name, w + 1, h).empty() && !page_picture_whole("GIF8" + name, w, h - 1).empty() && page_picture_whole("GIF8" + name, w + 1, h).empty());
        CHECK(at<uint32_t>(now.image, 0x130) == (uint32_t)want_w && at<uint32_t>(now.image, 0x134) == (uint32_t)want_h);
    }
}

static void name_icons() {
    const std::string phone = inline_icon_marker_tip("icons/Phone.svg", "", 0, 14, "Mobile");
    const std::string screen = inline_icon_marker_tip("icons/Screen.svg", "", 0, 17, "Desktop");
    const std::string web = inline_icon_marker_tip("icons/Web.svg", "", 0, 17, "Web");
    const std::string marks[] = {phone, screen, web};
    const char* tips[] = {"Mobile", "Desktop", "Web"};
    for (float font : {15.f, 18.f}) for (bool wide : {false, true}) for (int count : {1, 2, 3}) {
        const float span = font * (wide ? 2.f : 1.2f);
        std::string text = "Name  ";
        InlineGlyph g[3]{};
        for (int j = 0; j < count; ++j) {
            g[j] = {text.size(), 10 + j * span, 30, 10 + (j + 1) * span};
            text += marks[j];
        }
        boxes.clear();
        labels.clear();
        float first[5]{};
        CHECK(inline_icons_paint_glyphs((const uint8_t*)text.data(), text.size(), g, count, font, g_exe, g_exe, first) == count);
        CHECK(boxes.size() == count && labels.size() == count);
        if (boxes.size() != count || labels.size() != count) continue;
        for (int j = 0; j < 4; ++j) CHECK(first[j] == boxes[0][j]);
        float x = 10;
        for (int j = 0; j < count; ++j) {
            CHECK(labels[j] == tips[j]);
            const float size = j == 0 ? 14.f : 17.f;
            const float step = wide ? size + 2 : span;
            CHECK(boxes[j][2] == size && boxes[j][3] == size);
            CHECK(std::abs(boxes[j][0] - (x + (step - size) / 2)) < .01f);
            x += step;
        }
    }
    // A real space or a different line starts at the new marker, even in a wide font.
    for (bool same_line : {true, false}) {
        boxes.clear();
        labels.clear();
        const std::string s = phone + (same_line ? " " : "") + screen;
        InlineGlyph g[] = {{0, 10, 30, 46}, {s.size() - screen.size(), 46, same_line ? 30.f : 50.f, 82}};
        CHECK(inline_icons_paint_glyphs((const uint8_t*)s.data(), s.size(), g, 2, 18, g_exe, g_exe, nullptr) == 2);
        CHECK(boxes.size() == 2 && boxes[0][0] == 11 && boxes[1][0] == 47);
    }
    // The thin space can be a separate glyph. A final icon with no end
    // uses the spare room on its left, without shrinking or overlapping.
    boxes.clear();
    labels.clear();
    const std::string pair = phone + screen;
    InlineGlyph missing[] = {{0, 10, 30, 25}, {phone.size() - 3, 25, 30, 40}, {phone.size(), 40, 30, 0}};
    CHECK(inline_icons_paint_glyphs((const uint8_t*)pair.data(), pair.size(), missing, 3, 15, g_exe, g_exe, nullptr) == 2);
    CHECK(boxes.size() == 2 && boxes[0][0] == 11 && boxes[1][0] == 27 && boxes[1][2] == 17);
    // Without a tooltip the marker stays centred in the original slot.
    boxes.clear();
    labels.clear();
    // The line is as high as 1.25 of the text here. A device icon beside a message's time (12 px) asks for 20 px: with an
    // EN SPACE after the marker it is one marker, not one and a space.
    const std::string spaced = screen + "\xE2\x80\x82";
    boxes.clear();
    labels.clear();
    InlineGlyph apart[] = {{0, 10, 30, 24.4f}, {spaced.size() - 3, 24.4f, 30, 30.4f}, {spaced.size(), 30.4f, 30, 44.8f}, {spaced.size() * 2 - 3, 44.8f, 30, 50.8f}};
    const std::string both = spaced + spaced;
    CHECK(inline_icons_paint_glyphs((const uint8_t*)both.data(), both.size(), apart, 4, 15, g_exe, g_exe, nullptr) == 2);
    CHECK(boxes.size() == 2 && boxes[0][2] == 17 && boxes[1][0] - boxes[0][0] > 20.3f && labels.size() == 2);
    boxes.clear();
    labels.clear();
    const std::string plain = inline_icon_marker("icons/Phone.svg", "", 0, 14);
    InlineGlyph one{0, 10, 30, 40};
    CHECK(inline_icons_paint_glyphs((const uint8_t*)plain.data(), plain.size(), &one, 1, 15, g_exe, g_exe, nullptr) == 1);
    CHECK(boxes.size() == 1 && boxes[0][0] == 18 && labels.empty());
    // The size a plugin asked for follows Discord's zoom, as the text around it does.
    for (float zoom : {.75f, 1.25f}) {
        static float now;
        now = zoom;
        g_ui_spacing = [](uint8_t token) { return token * now; };
        boxes.clear();
        InlineGlyph wide{0, 10, 30, 100};
        CHECK(inline_icons_paint_glyphs((const uint8_t*)plain.data(), plain.size(), &wide, 1, 40, g_exe, g_exe, nullptr) == 1);
        CHECK(boxes.size() == 1 && boxes[0][2] == 14 * zoom && boxes[0][3] == 14 * zoom);
    }
    g_ui_spacing = nullptr;
    boxes.clear();
}

static bool g_open = false;
bool modal_refresh_soon() { return g_open; }
static std::atomic<int> g_redrawn{0};
void native_page_request_redraw() { g_redrawn++; }
#ifndef _WIN32
void Sleep(DWORD ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
struct Ret2 { void* a; void* b; };
static Ret2 (*g_line_hook)(void*, uint8_t*) = nullptr;
static int g_lines = 0;
static Ret2 paint_line(void*, uint8_t*) { g_lines++; return {}; }
static MH_STATUS g_hook_status = MH_OK;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* original) {
    CHECK(target == g_paint_line);
    g_line_hook = (Ret2 (*)(void*, uint8_t*))detour;
    *original = (void*)&paint_line;
    return g_hook_status;
}
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
CinderFaultGuard::CinderFaultGuard() : prev(nullptr) {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
const uint8_t* render_line_runs(const uint8_t*, size_t, const uint8_t*, size_t, const float*, float) { return nullptr; }
#endif
bool themes_colour(const std::string&, uint32_t*) { return false; }
void themes_on_colours(void (*)()) {}

// ---- what a window does
static std::string address(const std::string& set, int i) { return "https://cdn.discordapp.com/embed/avatars/" + set + ".png?n=" + std::to_string(i); }
struct Shown { int marked = 0, loaded = 0; };
static Shown render(const std::string& set, int n, int first = 0) {
    Shown s;
    CHECK(image_policy::allowed(address(set, 0)));   // (else this would test nothing)
    for (int i = first; i < first + n; i++) {
        s.marked += !inline_image_marker(address(set, i), 32, 32, 0).empty();
        s.loaded += inline_image_ready(address(set, i), 32, 32, 0);
    }
    return s;
}
// Moves the clock on, and lets a thread that waited for it finish.
static void pass(TestClock::duration d) {
    { std::lock_guard<std::mutex> l(g_time_mu); g_now += d; }
    g_time_cv.notify_all();
    Sleep(5);
}
// Every place and every download is free again: 240 new pictures get a place and load, six at a time.
static void all_free(const char* after) {
    static int round = 0;
    const std::string set = "free" + std::to_string(round++);
    pass(6min);                       // nothing is kept, nobody waits for a retry, a new minute
    const size_t before = g_started;
    const Shown first = render(set, 241);
    const size_t at_once = running();
    while (end_one(Good)) {}
    const Shown then = render(set, 240);
    if (first.marked != 240 || at_once != 6 || then.loaded != 240 || g_started - before != 240)
        printf("after %s: %d of 240 places, %zu of 6 at once, %d loaded, %zu downloads\n", after, first.marked, at_once, then.loaded, g_started - before);
    CHECK(first.marked == 240 && at_once == 6 && then.loaded == 240 && g_started - before == 240);
    CHECK(running() == 0);
}

// Draws one line that is only this marker, as Phoenix draws a styled name.
static void draw_name(const std::string& line) {
    const InlineGlyph glyph{0, 10, 20, 30};
    float first[5];
    inline_icons_paint_glyphs((const uint8_t*)line.data(), line.size(), &glyph, 1, 16, g_exe, g_exe, first);
}
#ifdef __linux__
// Moves the clock on in steps, so that a thread that looks every half minute does.
static void minutes(int n) { for (int i = 0; i < n * 2; i++) pass(31s); }

// Pictures that are no longer shown give their memory back, Phoenix's too, and come back when they are drawn again.
static void memory() {
    minutes(3);
    window_looks();
    CHECK(g_atlas.empty());   // nothing of the 240 painted ones is left in the window

    const std::string line = inline_image_marker(address("memory", 0), 32, 32, 0, true);
    const std::string kept = inline_image_marker(address("memory", 1), 32, 32, 0, true);
    CHECK(end_one(Good) && end_one(Good));
    int before = g_painted;
    draw_name(line);
    draw_name(kept);
    CHECK(g_painted == before + 2 && g_atlas.size() == 2);
    const uint64_t first_id = g_last_id - 1;
    CHECK(g_atlas.count(first_id));
    CHECK(window_looks() == 0);          // both are alive

    // One is drawn all the time, the other isn't.
    for (int i = 0; i < 90; i++) { pass(2s); draw_name(kept); }
    CHECK(inline_image_ready(address("memory", 1), 32, 32, 0) && !inline_image_ready(address("memory", 0), 32, 32, 0));
    CHECK(window_looks() == 1 && !g_atlas.count(first_id) && g_atlas.size() == 1);

    // Drawn again: blank, one download, then there again under an id the atlas doesn't know.
    size_t was = g_started;
    before = g_painted;
    for (int i = 0; i < 5; i++) draw_name(line);
    CHECK(g_painted == before && g_started - was == 1);
    const int redrawn = g_redrawn;
    CHECK(end_one(Good) && g_redrawn == redrawn + 1);
    draw_name(line);
    CHECK(g_painted == before + 1 && g_last_id > first_id + 1 && g_started - was == 1);

    // It can't be loaded any more: asked for once, not at every paint.
    minutes(3);
    was = g_started;
    draw_name(line);
    CHECK(g_started - was == 1 && end_one(NoNetwork));
    for (int i = 0; i < 20; i++) draw_name(line);
    CHECK(g_started - was == 1);
    pass(31s);
    draw_name(line);
    CHECK(g_started - was == 2 && end_one(Good));

    // Phoenix still holds a picture: it stays, however long.
    g_keep_reference = true;
    draw_name(line);
    g_keep_reference = false;
    minutes(5);
    CHECK(inline_image_ready(address("memory", 0), 32, 32, 0));
    InterlockedDecrement64((volatile LONG64*)g_kept);
    minutes(3);
    CHECK(!inline_image_ready(address("memory", 0), 32, 32, 0));
    window_looks();
    CHECK(g_atlas.empty());
}

#endif

// Forty pictures that arrive one after the other: two redraws, not forty.
static void redraws() {
    pass(6min);
    pass(1s);   // (a redraw that still waited for its turn came with the first step, and this is long after it)
    const int was = g_redrawn;
    render("redraws", 40);
    int n = 0;
    while (end_one(Good)) n++;
    CHECK(n == 40 && g_redrawn == was + 1);
    pass(260ms);
    for (int i = 0; i < 400 && g_redrawn < was + 2; i++) Sleep(5);   // (its thread gets its turn late on a busy computer)
    CHECK(g_redrawn == was + 2);
    pass(10s);
    CHECK(g_redrawn == was + 2);
}

#ifdef __linux__
// A line of a plugin's card or page: gpui's paint_line, whose arguments are Phoenix's locals.
static void in_a_line() {
    struct Glyph { float x, y; size_t idx; size_t pad; };
    static_assert(sizeof(Glyph) == 0x18);
    const std::string mark = inline_image_marker(address("line", 0), 40, 24, 4);
    CHECK(!mark.empty() && end_one(Good));
    const std::string text = "ab" + mark + "c";
    const Glyph glyphs[] = {{0, 0, 0, 0}, {8, 0, 1, 0}, {16, 0, 2, 0}, {56, 0, 2 + mark.size(), 0}};
    uint8_t run[0x30] = {}, layout[0x40] = {}, args[0x60] = {};
    const auto put = [](uint8_t* p, size_t off, auto v) { memcpy(p + off, &v, sizeof v); };
    put(run, 0x08, &glyphs[0]);
    put(run, 0x10, (size_t)4);
    put(layout, 0x08, &run[0]);
    put(layout, 0x10, (size_t)1);
    put(layout, 0x24, 64.0f);
    const float height = 20, origin[2] = {100, 200};
    const uint8_t no_width[8] = {}, left = 0;
    put(args, 0x00, &height);
    put(args, 0x08, &layout[0]);
    put(args, 0x30, &origin[0]);
    put(args, 0x38, &no_width[0]);
    put(args, 0x40, &left);
    put(args, 0x48, text.data());
    put(args, 0x50, text.size());
    const int painted = g_painted, lines = g_lines;
    g_line_hook(g_exe, args);
    const float want[4] = {116, 200, 40, 24};
    CHECK(g_painted == painted + 1 && g_lines == lines + 1 && !memcmp(g_last_bounds, want, sizeof want));
    // Given back and drawn again: this line asks for it.
    minutes(3);
    const size_t was = g_started;
    g_line_hook(g_exe, args);
    CHECK(g_started - was == 1 && g_painted == painted + 1 && end_one(Good));
    g_line_hook(g_exe, args);
    CHECK(g_painted == painted + 2);
    minutes(3);
    window_looks();
}

// What pictures need on Linux: without one of them nothing is downloaded.
static void needs() {
    const std::map<std::string, int64_t> all = g_fields;
    const auto off = [](const char* what) {
        inline_icons_init(g_exe);
        const bool none = inline_image_marker(address("needs", 0), 32, 32, 0).empty() && running() == 0;
        if (!none) printf("pictures without %s\n", what);
        CHECK(none);
    };
    for (const char* f : {"render_image_shift", "text_run_size"}) { g_fields.erase(f); off(f); g_fields = all; }
    for (int64_t shift : {4, 16, -8}) { g_fields["render_image_shift"] = shift; off("a shift it knows"); g_fields = all; }
    g_have_line = false;
    off("paint_line");
    g_have_line = true;
    g_hook_status = MH_ERROR_NOT_EXECUTABLE;
    off("the paint_line hook");
    g_hook_status = MH_OK;
    CHECK(inline_icons_init(g_exe) && !inline_image_marker(address("needs", 0), 32, 32, 0).empty());
    while (end_one(Good)) {}
}
#endif

int main() {
    setvbuf(stdout, nullptr, _IONBF, 0);   // what a run said is there even if it hangs
    image_policy::few = 0;   // each one counts here
#ifdef __linux__
    CHECK(apart(&pictures_cant_be_drawn));
    const auto quits = std::chrono::steady_clock::now();
    CHECK(apart(&discord_quits_meanwhile) && std::chrono::steady_clock::now() - quits < 10s);
#endif
    {
        Early& e = early_picture();
        CHECK(!e.wait(200ms));                       // nothing says that it can't be used
        CHECK(inline_icons_init(g_exe));
        PageFrame now;
        CHECK(e.wait(10s) && e.why.empty() && e.source->now(g_exe, now) && now.image && now.w == 200 && now.h == 100);
        e.source.reset();
    }
    // A map that doesn't say where a RenderImage's parts are: pictures only on the versions where that is known.
    const std::map<std::string, int64_t> with_shift = g_fields;
    for (const char* build : {kCinderBaseline, "phoenix-2.0.101652", "phoenix-2.0.999999"}) {
#ifdef _WIN32
        const bool known = strcmp(build, "phoenix-2.0.999999") != 0;
#else
        const bool known = false;     // it is Windows' versions that had the first layout
#endif
        g_build = build;
        g_fields = {{"text_run_size", 0x20}, {"text_paint_app", 1}};
        CHECK(inline_icons_init(g_exe));
        CHECK(inline_image_marker(address(build, 0), 32, 32, 0).empty() == !known);
        CHECK(running() == (known ? 1u : 0u));
        while (end_one(Good)) {}
    }
#ifdef _WIN32
    g_fields.clear();   // and nothing in text at all without the runs' size
    CHECK(!inline_icons_init(g_exe));
#endif
    g_build = kCinderBaseline;
    g_fields = with_shift;
    CHECK(inline_icons_init(g_exe));
    name_icons();
    all_free("the start");

    // Every way to end, the first six at each step: 0 to 6 ended before the window closes, the rest after.
    for (int end = 0; end < kEnds; end++)
        for (int before = 0; before <= 6; before++) {
            const std::string name = std::string(kEndNames[end]) + ", " + std::to_string(before) + " before the window closed";
            pass(6min);
            g_open = true;
            const Shown s = render("end" + std::to_string(end) + "-" + std::to_string(before), 241);
            CHECK(s.marked == 240 && running() == 6);
            for (int i = 0; i < before; i++) end_one((End)end, (size_t)i);
            g_open = false;                           // closed: nobody asks again
            pass(1200ms);
            while (end_one((End)end, 3)) {}
            all_free(name.c_str());
        }

    // The live case (#480): closed after 1.2 s, opened again, left open. 240 of 241.
    pass(6min);
    render("live", 241);
    for (int i = 0; i < 20; i++) end_one(Good);
    pass(1200ms);
    for (int i = 0; i < 40; i++) { end_one(Good); }
    pass(5s);
    Shown s;
    for (int second = 0; second < 200; second++) {
        s = render("live", 241);
        for (int i = 0; i < 6; i++) end_one(Good);
        pass(1s);
    }
    CHECK(s.marked == 240 && s.loaded == 240);

    // The same with two other pictures downloaded in the same minute: the last two have to wait for the next.
    pass(6min);
    render("two", 2);
    while (end_one(Good)) {}
    pass(4s);
    for (int second = 0; second < 200; second++) {
        if (second < 2 || second > 5) s = render("late", 241);
        for (int i = 0; i < 60; i++) end_one(Good);
        pass(1s);
    }
    CHECK(s.marked == 240 && s.loaded == 240);

    // Two other pictures that stay on the screen.
    pass(6min);
    for (int second = 0; second < 200; second++) {
        render("badge", 2);
        s = render("beside", 241);
        for (int i = 0; i < 60; i++) end_one(Good);
        pass(1s);
    }
    printf("beside two pictures that stay: %d of 241\n", s.loaded);
    CHECK(s.loaded == 238);
    while (end_one(Good)) {}

    // Asked for again while it loads: one download, one place.
    pass(6min);
    size_t was = g_started;
    for (int i = 0; i < 50; i++) render("again", 1);
    CHECK(g_started - was == 1);
    while (end_one(Good)) {}
    all_free("a second request");

    // Windows gives no thread: the answer comes before the request returns.
    pass(6min);
    g_no_thread = true;
    render("none", 241);
    g_no_thread = false;
    CHECK(running() == 0);
    all_free("no thread");

#ifdef __linux__
    // The minute is full, and there is no thread to wait for the next one. This can be Phoenix's UI thread: nothing is thrown.
    pass(6min);
    render("full", 240);
    while (end_one(Good)) {}
    pass(5s);
    bool thrown = false;
    g_refuse = true;
    try { render("late", 1); } catch (...) { thrown = true; }
    g_refuse = false;
    CHECK(!thrown && running() == 0);
    pass(2min);
    render("next", 1);   // goes on with it
    while (end_one(Good)) {}
    CHECK(render("late", 1).loaded == 1);
    all_free("no thread to wait");
#endif

    // Painted, inside a line of text: the reference Phoenix got is given back, so the place is too.
    pass(6min);
    std::vector<std::string> lines;
    for (int i = 0; i < 240; i++) lines.push_back(inline_image_marker(address("painted", i), 32, 32, 0, true));
    while (end_one(Good)) {}
    for (const std::string& line : lines) draw_name(line);
    CHECK(g_painted == 240);
    all_free("240 painted pictures");
    // The old lines now name places with other pictures in them: nothing is painted for them.
    for (const std::string& line : lines) draw_name(line);
    CHECK(g_painted == 240);

    CHECK(g_layout_ok && g_painting_seen && !inline_image_painting());
    own_pictures();
    page_pictures();
#ifdef __linux__
    memory();
#endif
    redraws();
#ifdef __linux__
    in_a_line();
    needs();
#endif
    all_free("everything");
    CHECK(g_most == 6);
    printf("inline_images_test: %d checks, %d failed, at most %zu at once\n", g_checks, g_fail, g_most);
    _exit(g_fail ? 1 : 0);   // a thread may still wait for the clock, which stands still
}
