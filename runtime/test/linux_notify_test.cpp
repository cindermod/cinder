// Linux test: cinder_notify in platform/linux/os.cpp, against a fake notify-send (put first on
// PATH by linux_notify_test.sh) that logs its arguments and, with FAKE_CLICK set, answers as if the
// notification was clicked. Checks: a click runs on_click, a dismissed one does not, no on_click
// means no waiting, "--" before the title and body, at most 8 notifications waiting at once, and
// an old notify-send without --action (FAKE_OLD, the "old" run) shows it without a click.
// Without any notify-send (the "none" run) the text is a toast in Discord.
// Run: runtime/test/linux_notify_test.sh (Linux only).
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "core/notify.h"
#include "core/log.h"

void vp_log(const char*, ...) {}
static std::vector<std::string> g_toasts;
void toast_show(const std::string& text, int kind) { g_toasts.push_back(std::to_string(kind) + " " + text); }

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}

// The fake's log: one line per notify-send run, its arguments joined by spaces.
static std::vector<std::string> runs() {
    std::ifstream f(getenv("FAKE_LOG"));
    std::vector<std::string> out;
    for (std::string l; std::getline(f, l);) out.push_back(l);
    return out;
}
static bool wait_for(const std::function<bool()>& done, int ms = 5000) {
    for (int i = 0; i < ms / 20; i++) {
        if (done()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return done();
}
static void reset() { std::ofstream(getenv("FAKE_LOG"), std::ios::trunc); }

int main(int argc, char** argv) {
    bool old = argc > 1 && strcmp(argv[1], "old") == 0;
    if (old) {
        std::atomic<bool> clicked{false};
        reset();
        cinder_notify("T", "B", [&] { clicked = true; });
        wait_for([] { return runs().size() == 1; });
        auto r = runs();
        check("old notify-send (no --action): shown without waiting for a click",
              r.size() == 1 && r[0] == "--app-name=Cinder -- T B" && !clicked);
        printf("\n%d/%d passed\n", n - bad, n);
        return bad ? 1 : 0;
    }

    if (argc > 1 && strcmp(argv[1], "none") == 0) {
        cinder_notify("Title", "Body", [] {});
        cinder_notify("", "Body", nullptr);
        check("no notify-send: a toast instead", g_toasts == std::vector<std::string>{"0 Title: Body", "0 Body"});
        printf("\n%d/%d passed\n", n - bad, n);
        return bad ? 1 : 0;
    }

    std::atomic<int> clicks{0};
    setenv("FAKE_CLICK", "1", 1);
    reset();
    cinder_notify("Title", "Body", [&] { clicks++; });
    check("clicked: on_click runs", wait_for([&] { return clicks == 1; }));
    check("with the default action, title and body after --",
          runs().size() == 1 && runs()[0] == "--app-name=Cinder --action=default=Open -- Title Body");

    unsetenv("FAKE_CLICK");
    reset();
    cinder_notify("Title", "Body", [&] { clicks++; });
    wait_for([] { return runs().size() == 1; });
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    check("closed without a click: on_click does not run", clicks == 1);

    reset();
    cinder_notify("Title", "Body", nullptr);
    wait_for([] { return runs().size() == 1; });
    check("no on_click: no action, no waiting", runs().size() == 1 && runs()[0] == "--app-name=Cinder -- Title Body");

    reset();
    cinder_notify("-h", "--icon=x", nullptr);
    wait_for([] { return runs().size() == 1; });
    check("a title or body starting with - stays text", runs().size() == 1 && runs()[0] == "--app-name=Cinder -- -h --icon=x");

    setenv("FAKE_DELAY", "2", 1);
    reset();
    for (int i = 0; i < 9; i++) cinder_notify("N", std::to_string(i), [&] { clicks++; });
    wait_for([] { return runs().size() == 9; });
    int waiting = 0, plain = 0;
    for (auto& r : runs()) (r.find("--action") != std::string::npos ? waiting : plain)++;
    check("at most 8 wait for a click at once; the 9th is shown without", waiting == 8 && plain == 1);
    unsetenv("FAKE_DELAY");
    std::this_thread::sleep_for(std::chrono::milliseconds(2500));   // the 8 finish
    reset();
    cinder_notify("Again", "Body", [&] { clicks++; });
    wait_for([] { return runs().size() == 1; });
    check("once they are closed, notifications wait again", runs().size() == 1 && runs()[0].find("--action") != std::string::npos);

    check("no toast where notify-send is", g_toasts.empty());
    printf("\n%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
