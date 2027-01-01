// Pictures' places (core/inline_icons.cpp) without Phoenix: every way a download can end, at every step,
// and whether its place among the 240 and among the six downloads at once comes back, once. The runtime's
// own file is linked in; the network, the clock, the window and Phoenix's paint are made up here.
//   test\inline_images_test.cmd   (from runtime/)
#include <windows.h>
#include <process.h>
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
static size_t running() { std::lock_guard<std::mutex> l(g_net_mu); return g_loads.size(); }

// A 1 x 1 PNG.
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
static uint8_t g_exe[64];
static std::vector<std::array<float, 4>> boxes;
static void* paint_svg(void*, const float* b, void*, const uint8_t*, size_t, const float*, const float*, void*) {
    boxes.push_back({b[0], b[1], b[2], b[3]});
    return nullptr;
}
static int g_painted = 0;
static void* paint_image(void*, const float*, const float*, const float*, void* arc, size_t, uint8_t) {
    g_painted++;
    InterlockedDecrement64((volatile LONG64*)arc);   // Phoenix consumes the reference
    return nullptr;
}
// The version of Discord, and the fields its map has. Read as core/symbols.cpp does.
static std::string g_build = kCinderBaseline;
static std::map<std::string, int64_t> g_fields = {{"render_image_shift", 8}};
const char* cinder_build() { return g_build.c_str(); }
bool cinder_is_baseline() { return g_build == kCinderBaseline; }
uint8_t* cinder_symbol_opt(const char* name) {
    return !strcmp(name, "paint_svg") ? (uint8_t*)&paint_svg : !strcmp(name, "paint_image") ? (uint8_t*)&paint_image : nullptr;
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
void native_page_request_redraw() {}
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

int main() {
    setvbuf(stdout, nullptr, _IONBF, 0);   // what a run said is there even if it hangs
    // A map that doesn't say where a RenderImage's parts are: pictures only on the versions where that is known.
    const std::map<std::string, int64_t> with_shift = g_fields;
    for (const char* build : {kCinderBaseline, "phoenix-2.0.101652", "phoenix-2.0.999999"}) {
        const bool known = strcmp(build, "phoenix-2.0.999999") != 0;
        g_build = build;
        g_fields = {{"text_run_size", 0x20}, {"text_paint_app", 1}};
        CHECK(inline_icons_init(g_exe));
        CHECK(inline_image_marker(address(build, 0), 32, 32, 0).empty() == !known);
        CHECK(running() == (known ? 1u : 0u));
        while (end_one(Good)) {}
    }
    g_fields.clear();   // and nothing in text at all without the runs' size
    CHECK(!inline_icons_init(g_exe));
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

    // Painted, inside a line of text: the reference Phoenix got is given back, so the place is too.
    pass(6min);
    std::vector<std::string> lines;
    for (int i = 0; i < 240; i++) lines.push_back(inline_image_marker(address("painted", i), 32, 32, 0, true));
    while (end_one(Good)) {}
    for (const std::string& line : lines) {
        const InlineGlyph glyph{0, 10, 20, 30};
        float first[5];
        inline_icons_paint_glyphs((const uint8_t*)line.data(), line.size(), &glyph, 1, 16, g_exe, g_exe, first);
    }
    CHECK(g_painted == 240);
    all_free("240 painted pictures");
    // The old lines now name places with other pictures in them: nothing is painted for them.
    for (const std::string& line : lines) {
        const InlineGlyph glyph{0, 10, 20, 30};
        float first[5];
        inline_icons_paint_glyphs((const uint8_t*)line.data(), line.size(), &glyph, 1, 16, g_exe, g_exe, first);
    }
    CHECK(g_painted == 240);
    printf("inline_images_test: %d checks, %d failed, at most %zu at once\n", g_checks, g_fail, g_most);
    CHECK(g_most == 6);
    _exit(g_fail ? 1 : 0);   // a thread may still wait for the clock, which stands still
}
