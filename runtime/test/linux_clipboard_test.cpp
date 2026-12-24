// Linux test: plat::clipboard_copy (platform/linux/clipboard.cpp) with a fake Phoenix (its two functions, and
// a UI thread that runs what modal_run_ui gets, later or never) and fake wl-copy, xclip and xsel on PATH.
// Checks: the text goes to Phoenix as a Rust String and item, "copied" is said only when Phoenix or a
// program took it, a program's exit status counts, a window that isn't drawn is given up on and copies
// nothing late, copies keep their order, and the reason a failure gives.
// Run: runtime/test/linux_clipboard_test.sh (Linux only).
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <mutex>
#include <sstream>
#include <string>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>
#include <vector>

#include <windows.h>
#include "core/platform.h"
#include "core/symbols.h"

void vp_log(const char*, ...) {}

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
    fflush(stdout);
}

// ---- the fake Phoenix
struct RustString { size_t cap; char* ptr; size_t len; };
static char g_app[8];
static std::atomic<int> g_mode{0};   // 0 takes the text, 1 refuses it, 2 faults
static std::vector<std::string> g_taken;   // (UI thread; read after the answer)
static std::string g_item;
static bool g_args_ok = true;
static void* item_new(void* item, RustString* s) {
    g_item.assign(s->cap ? s->ptr : "", s->len);
    if (s->cap) free(s->ptr);
    memset(item, 0x5a, 24);   // a ClipboardItem is 24 bytes
    return item;
}
static void* write_item(uint64_t* answer, void* app, void* item) {
    unsigned char want[24];
    memset(want, 0x5a, 24);
    g_args_ok = g_args_ok && app == g_app && memcmp(item, want, 24) == 0;
    if (g_mode == 2) *(volatile int*)16 = 1;
    if (g_mode == 0) g_taken.push_back(g_item);
    answer[0] = 1;
    answer[1] = g_mode == 1 ? 0x1000 : 0;
    return answer;
}
static bool g_symbols = true;
uint8_t* cinder_symbol_opt(const char* name) {
    if (!g_symbols) return nullptr;
    if (!strcmp(name, "clipboard_item_new")) return (uint8_t*)&item_new;
    if (!strcmp(name, "clipboard_write")) return (uint8_t*)&write_item;
    return nullptr;
}
// The UI thread: draws a frame every 20 ms while the window is seen.
static std::mutex g_ui_mu;
static std::vector<std::function<void(const void*, void*, void*)>> g_ui;
static std::atomic<bool> g_drawn{true};
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn) {
    std::lock_guard<std::mutex> lk(g_ui_mu);
    g_ui.push_back(std::move(fn));
    return true;
}
static void ui_thread() {
    for (;;) {
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        if (!g_drawn) continue;
        std::vector<std::function<void(const void*, void*, void*)>> q;
        { std::lock_guard<std::mutex> lk(g_ui_mu); q.swap(g_ui); }
        for (auto& f : q) f(nullptr, g_app, nullptr);
    }
}
namespace plat {
void start_thread(size_t, std::function<void()> fn) { std::thread(std::move(fn)).detach(); }
}

// ---- helpers
struct Answer { bool ok = false; std::string why; };
static Answer copy(const std::string& text) {
    std::mutex mu;
    std::condition_variable cv;
    bool come = false;
    Answer a;
    plat::clipboard_copy(text, [&](bool ok, std::string why) {
        std::lock_guard<std::mutex> lk(mu);
        a = {ok, std::move(why)};
        come = true;
        cv.notify_one();
    });
    std::unique_lock<std::mutex> lk(mu);
    if (!cv.wait_for(lk, std::chrono::seconds(20), [&] { return come; })) { printf("FAIL no answer\n"); exit(1); }
    return a;
}
static std::string g_dir;
static std::string slurp(const std::string& f) {
    std::ifstream in(g_dir + "/" + f);
    std::stringstream ss;
    ss << in.rdbuf();
    return ss.str();
}
static void program(const char* name, const char* body) {
    std::string f = g_dir + "/bin/" + name;
    std::ofstream(f) << "#!/bin/sh\n" << body << "\n";
    chmod(f.c_str(), 0755);
}
static void no_programs() {
    for (const char* p : {"wl-copy", "xclip", "xsel"}) unlink((g_dir + "/bin/" + p).c_str());
}

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    g_dir = argv[2];
    cinder_fault_handler_install();   // (the runtime's constructor does)
    std::thread(ui_thread).detach();
    setenv("WAYLAND_DISPLAY", "wayland-0", 1);

    if (!strcmp(argv[1], "native")) {   // no program is installed at all
        Answer a = copy("hello");
        check("with no program: copied by Phoenix itself", a.ok && g_taken == std::vector<std::string>{"hello"});
        check("Phoenix's App and the item it made are what it gets", g_args_ok);
        copy("");
        check("an empty text", g_taken.back().empty() && g_taken.size() == 2);
        copy("a\xff" "b");
        check("text that isn't UTF-8 is repaired first (a Rust String has to be)", g_taken.back() == "a\xef\xbf\xbd" "b");
        g_taken.clear();
        for (int i = 0; i < 20; i++) plat::clipboard_copy(std::to_string(i), nullptr);
        a = copy("last");
        check("many at once: in order, the last one stays", a.ok && g_taken.size() == 21 && g_taken[0] == "0" && g_taken[19] == "19" && g_taken[20] == "last");

        g_mode = 1;
        a = copy("no");
        check("Phoenix refuses (no focus) and no program: not copied, with what to do", !a.ok && a.why == "click into Discord's window and try again");
        g_drawn = false;
        g_mode = 0;
        size_t before = g_taken.size();
        a = copy("late");
        check("a window that isn't drawn: not copied", !a.ok);
        g_drawn = true;
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        check("... and not copied late either, after the user was told", g_taken.size() == before);

        program("wl-copy", "echo \"$*\" > \"$CLIP_DIR/args\"; cat > \"$CLIP_DIR/got\"");
        g_mode = 1;
        a = copy("line 1\nline 2\n");
        check("refused, with wl-copy there: wl-copy gets the exact text", a.ok && slurp("got") == "line 1\nline 2\n" && slurp("args") == "--type text/plain\n");
        g_mode = 2;
        a = copy("fault");
        check("a fault in Phoenix's function is caught, and the program copies", a.ok && slurp("got") == "fault");
        g_mode = 0;
        before = g_taken.size();
        a = copy("after");
        check("after a fault Phoenix's function isn't used again", a.ok && g_taken.size() == before && slurp("got") == "after");
        no_programs();
    } else {   // a build without the symbols
        g_symbols = false;
        Answer a = copy("x");
        check("no symbols and no program: not copied, names the package", !a.ok && a.why == "install wl-clipboard");
        setenv("WAYLAND_DISPLAY", "", 1);
        a = copy("x");
        check("an empty WAYLAND_DISPLAY is X11", !a.ok && a.why == "install xclip");
        program("wl-copy", "cat > \"$CLIP_DIR/wrong\"");
        program("xclip", "cat > /dev/null; exit 1");
        a = copy("x");
        check("a program that fails: not copied", !a.ok && a.why == "the clipboard program failed");
        check("wl-copy isn't used on X11", slurp("wrong").empty());
        program("xsel", "echo \"$*\" > \"$CLIP_DIR/args\"; cat > \"$CLIP_DIR/got\"");
        std::string big(3 << 20, 'z');
        a = copy(big);
        check("the next one is tried, and a big text arrives whole", a.ok && slurp("got") == big && slurp("args") == "--clipboard --input\n");
        unlink((g_dir + "/bin/xsel").c_str());
        program("xclip", "exec sleep 60");
        auto t = std::chrono::steady_clock::now();
        a = copy(big);
        check("a program that never ends is stopped, and the copy failed", !a.ok && std::chrono::steady_clock::now() - t < std::chrono::seconds(10));
        no_programs();
    }
    printf("\n%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
