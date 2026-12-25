// Linux test: cinder_notify in platform/linux/os.cpp, against a fake notify-send (put first on
// PATH by linux_notify_test.sh) that logs its arguments and, with FAKE_CLICK set, answers as if the
// notification was clicked. Checks: a click runs on_click, a dismissed one does not, no on_click
// means no waiting, "--" before the title and body, at most 8 notifications waiting at once, and
// an old notify-send without --action (FAKE_OLD, the "old" run) shows it without a click.
// Run: runtime/test/linux_notify_test.sh (Linux only).
#include <dirent.h>
#include <unistd.h>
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
static bool wait_for(const std::function<bool()>& done, int ms = 30000) {
    const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
    while (!done()) {
        if (std::chrono::steady_clock::now() > end) return false;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return true;
}
// Threads of this process: one more for each notification that waits for its click.
static int threads() {
    int k = 0;
    if (DIR* d = opendir("/proc/self/task")) {
        while (dirent* e = readdir(d)) k += e->d_name[0] != '.';
        closedir(d);
    }
    return k;
}
static void reset() { std::ofstream(getenv("FAKE_LOG"), std::ios::trunc); }

int main(int argc, char** argv) {
    const int alone = threads();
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
    bool over = wait_for([&] { return runs().size() == 1 && threads() == alone; });
    check("closed without a click: on_click does not run", over && clicks == 1);

    reset();
    cinder_notify("Title", "Body", nullptr);
    wait_for([] { return runs().size() == 1; });
    check("no on_click: no action, no waiting", runs().size() == 1 && runs()[0] == "--app-name=Cinder -- Title Body");

    reset();
    cinder_notify("-h", "--icon=x", nullptr);
    wait_for([] { return runs().size() == 1; });
    check("a title or body starting with - stays text", runs().size() == 1 && runs()[0] == "--app-name=Cinder -- -h --icon=x");

    const std::string hold = std::string(getenv("FAKE_LOG")) + ".hold";
    std::ofstream(hold) << "";
    setenv("FAKE_HOLD", hold.c_str(), 1);
    reset();
    for (int i = 0; i < 9; i++) cinder_notify("N", std::to_string(i), [&] { clicks++; });
    wait_for([] { return runs().size() == 1; });
    check("while 8 are open the 9th is shown without waiting for a click", runs().size() == 1 && runs()[0].find("--action") == std::string::npos);
    unlink(hold.c_str());   // the 8 are closed
    over = wait_for([&] { return runs().size() == 9 && threads() == alone; });
    int waiting = 0, plain = 0;
    for (auto& r : runs()) (r.find("--action") != std::string::npos ? waiting : plain)++;
    check("at most 8 wait for a click at once; the 9th is shown without", over && waiting == 8 && plain == 1);
    unsetenv("FAKE_HOLD");
    reset();
    cinder_notify("Again", "Body", [&] { clicks++; });
    wait_for([] { return runs().size() == 1; });
    check("once they are closed, notifications wait again", runs().size() == 1 && runs()[0].find("--action") != std::string::npos);

    printf("\n%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
