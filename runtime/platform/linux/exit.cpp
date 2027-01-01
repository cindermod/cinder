// When Discord quits, libcinder.so's globals stay as they are. exit() would run the destructors of all of them while
// Cinder's own threads go on (Windows ends those first): a thread that then used a string or a list which was being freed
// broke the heap, and Discord ended with a crash instead of just ending.
//
// The compiler registers every such destructor with __cxa_atexit. In this library it finds the one below, which is
// hidden from everybody else, and forgets them. What the library asks for by name, atexit(), still runs: core/settings.cpp
// writes a last change there. test/linux_exit_test.sh
//
// Discord quits with _exit() (seen in 2.0.102204), and that runs nothing at all: a last change could stay unwritten, and
// user-plugins-running.json stayed, so the next start took a quit for a crash. libcinder.so is preloaded, so
// the _exit() below is the one Discord calls: what atexit() was asked for runs first, once, and only when Discord really
// quits. Not after a crash (a panic of Discord's main thread ends it with _exit(101), so only 0 counts as a quit), and not
// in a child that failed to start a program.
#include <atomic>
#include <csignal>
#include <cstdlib>
#include <mutex>
#include <sys/syscall.h>
#include <unistd.h>

extern "C" int __cxa_atexit(void (*)(void*), void*, void*) noexcept { return 0; }

namespace {
constexpr int kMost = 32;
std::mutex g_mu;   // for the list, never while a step runs
void (*g_asked[kMost])();
int g_count = 0;
bool g_ran = false;
std::atomic<pid_t> g_runs{0};      // the thread that runs the steps
std::atomic<bool> g_done{false};   // they are over
std::atomic<pid_t> g_process{0};   // the one that loaded the library: a child made with fork() has the list too
__attribute__((constructor)) void loaded() { g_process = getpid(); }

void run_all() noexcept {
    if (getpid() != g_process.load()) return;
    const pid_t me = (pid_t)syscall(SYS_gettid);
    int n = -1;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_ran) {
            g_ran = true;   // (from here on atexit() refuses, so the list stays as it is)
            g_runs = me;
            n = g_count;
        }
    }
    if (n < 0) {
        // Another thread quits already. Ending the process now would cut its steps off. Not for good: they may wait for this one.
        if (g_runs != me) for (int i = 0; i < 500 && !g_done; i++) usleep(10000);
        return;
    }
    while (n-- > 0)
        try { g_asked[n](); } catch (...) {}
    g_done = true;
}
}  // namespace

extern __attribute__((weak)) std::atomic<bool> cinder_crashed;   // platform/linux/win32.cpp: a fault that no guard took

// libc's own atexit() is linked into each library and would come out at the function above.
// 0: f runs at the end, whatever else happens at the same moment. Else the process already ends (or the list is full).
extern "C" int atexit(void (*f)()) noexcept {
    static const int registered = on_exit([](int, void*) { run_all(); }, nullptr);
    std::lock_guard<std::mutex> lk(g_mu);
    if (registered != 0 || g_ran || g_count == kMost) return -1;
    g_asked[g_count++] = f;
    return 0;
}

extern "C" __attribute__((visibility("default"), noreturn)) void _exit(int code) {
    const bool crashed = &cinder_crashed && cinder_crashed.load();
    if (code == 0 && !crashed && getpid() == g_process.load()) {
        // Each step has its own time limit. This is for one that hangs all the same: Discord has to end.
        struct sigaction end {};
        end.sa_handler = SIG_DFL;
        sigaction(SIGALRM, &end, nullptr);
        sigset_t set;
        sigemptyset(&set);
        sigaddset(&set, SIGALRM);
        pthread_sigmask(SIG_UNBLOCK, &set, nullptr);
        alarm(10);
        run_all();
    }
    for (;;) syscall(SYS_exit_group, code);
}
