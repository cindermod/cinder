// ui/redraw_plan.h: what each frame redraws for the requests made since the last one, as
// ui/modal.cpp's frame hook asks it. Built and run by test/redraw_plan_test.sh.
#include <atomic>
#include <cstdio>
#include <string>
#include <thread>
#include "ui/redraw_plan.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// The next n frames: W whole window (always with the page's view), p page, f front view, c chat pane, s Workspace, - none.
static std::string frames(RedrawPlan& plan, int n) {
    std::string s;
    for (int i = 0; i < n; i++) {
        if (i) s += ' ';
        RedrawFrame f = plan.next();
        if (f.window) { CHECK(f.page && !f.front && !f.pane && !f.workspace); s += 'W'; continue; }
        if (f.page) s += 'p';
        if (f.front) s += 'f';
        if (f.pane) s += 'c';
        if (f.workspace) s += 's';
        if (!f.any()) s += '-';
    }
    return s;
}

int main() {
    RedrawPlan plan;
    CHECK(frames(plan, 2) == "- -");

    // A change on Cinder's own page never redraws the whole window, and is one frame however often
    // it was asked for before that frame.
    plan.want_page();
    CHECK(frames(plan, 3) == "p - -");
    for (int i = 0; i < 20; i++) plan.want_page();
    CHECK(frames(plan, 3) == "p - -");

    // Quick typing: however many keys came before the frame, one redraw of the front view. The page's
    // redraw, and the window's, show it too.
    for (int i = 0; i < 18; i++) plan.want_front();
    CHECK(frames(plan, 3) == "f - -");
    plan.want_front();
    plan.want_page();
    CHECK(frames(plan, 2) == "p -");
    plan.want_window();
    plan.want_front();
    CHECK(frames(plan, 4) == "f W W -");
    plan.want_window();
    CHECK(frames(plan, 1) == "W");
    plan.want_front();
    CHECK(frames(plan, 3) == "f W -");

    plan.want_pane();
    CHECK(frames(plan, 2) == "c -");

    // What waits for a render runs in the first frame; the second shows what it made.
    plan.want_workspace();
    CHECK(frames(plan, 3) == "s s -");
    plan.want_window();
    CHECK(frames(plan, 3) == "W W -");

    // A click that needs both: the page alone first, then everything.
    plan.want_window();
    plan.want_page();
    CHECK(frames(plan, 4) == "p W W -");

    // Different narrow requests share a frame.
    plan.want_page();
    plan.want_pane();
    plan.want_workspace();
    CHECK(frames(plan, 3) == "pcs s -");

    // A request during another's frames starts its count again.
    plan.want_window();
    CHECK(frames(plan, 1) == "W");
    plan.want_window();
    CHECK(frames(plan, 3) == "W W -");

    // A page asked for before every frame takes turns with a waiting window redraw, and what a
    // window frame shows with it is not drawn again.
    plan.want_window();
    std::string dragged;
    for (int i = 0; i < 6; i++) { plan.want_page(); dragged += frames(plan, 1); }
    CHECK(dragged == "pWpWpp");
    CHECK(frames(plan, 1) == "-");
    // The other views keep their request through a window frame.
    plan.want_window();
    plan.want_workspace();
    plan.want_pane();
    CHECK(frames(plan, 5) == "cs W s W -");

    // Whether something still waits (an idle Phoenix is woken for it): until the request's last frame.
    CHECK(!plan.waiting());
    void (RedrawPlan::*const wants[])() = {&RedrawPlan::want_window, &RedrawPlan::want_page, &RedrawPlan::want_front,
                                           &RedrawPlan::want_pane, &RedrawPlan::want_workspace};
    for (auto want : wants) {
        (plan.*want)();
        int n = 0;
        while (plan.waiting() && n < 10) { CHECK(plan.next().any()); n++; }
        CHECK(n == (want == wants[0] || want == wants[4] ? 2 : 1) && !plan.next().any());
    }

    // From another thread: whatever was changed before a request is seen by a frame that redraws for it.
    std::atomic<int> value{0};
    std::atomic<bool> done{false};
    std::thread asker([&] {
        for (int i = 1; i <= 20000; i++) { value.store(i, std::memory_order_relaxed); plan.want_page(); }
        done = true;
    });
    int shown = 0;
    for (;;) {
        bool last = done.load();
        if (plan.next().page) shown = value.load(std::memory_order_relaxed);
        else if (last) break;
    }
    asker.join();
    CHECK(shown == 20000);

    // Which views: Workspace 1, settings view 2, modals 10 and 11.
    RedrawViews views;
    auto notified = [&](bool front_only, bool modal_open, uint64_t ws = 1, uint64_t settings = 2) {
        std::string s;
        views.each(front_only, modal_open, ws, settings, [&](uint64_t id) { s += (s.empty() ? "" : " ") + std::to_string(id); });
        return s;
    };
    CHECK(notified(false, false) == "2" && notified(true, false) == "2");   // no modal: the page alone
    CHECK(notified(true, false, 1, 0).empty());                             // nothing of Cinder's was drawn yet
    // A modal's own view goes with the Workspace: gpui reuses its last picture otherwise.
    views.opened(10);
    CHECK(notified(true, true) == "10 1" && notified(false, true) == "10 1 2");
    views.opened(11);
    views.opened(0);
    CHECK(notified(true, true) == "10 11 1");
    CHECK(notified(true, true, 0) == "10 11");   // no Workspace handle yet
    views.closed(10);
    views.closed(10);
    CHECK(notified(true, true) == "11 1");
    views.closed(11);
    CHECK(notified(true, true) == "1");   // the view is not known: the Workspace is still redrawn

    // The view the voice panel is in: the last on the window's stack of views being drawn.
    const uint64_t stack[] = {0x100000001, 0x100000002, 0x300000003};
    struct { const uint64_t* views; uint64_t n; } drawn{stack, 3};
    const uint8_t* at = (const uint8_t*)&drawn;
    CHECK(innermost_view(at) == 0x300000003);
    drawn.n = 1;
    CHECK(innermost_view(at) == 0x100000001);
    for (uint64_t n : {0ull, 257ull, ~0ull}) {   // not being drawn, and not a stack
        drawn.n = n;
        CHECK(innermost_view(at) == 0);
    }
    drawn = {nullptr, 3};
    CHECK(innermost_view(at) == 0);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
