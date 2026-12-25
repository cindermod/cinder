// Text onto the clipboard on Linux, for core/platform.h's clipboard_copy.
//
// First the way Phoenix's own Copy items do it: ClipboardItem::new_string and App::write_to_clipboard
// (symbols clipboard_item_new and clipboard_write, scanner/src/finders/clipboard.rs). That works on
// Wayland and X11 with no other program, and Phoenix answers whether it took the text. It changes App,
// so it runs on the UI thread, between frames (modal_run_ui).
// Where that isn't possible (the symbols are missing on this build, no frame is drawn, or Phoenix has
// no focus and no input to own the clipboard with) wl-copy, xclip or xsel does it, if there is one.
//
// One thread does the copies one after the other, so the last text asked for is the one that stays.
#include <windows.h>
#include "platform/linux/os.h"
#include "platform/linux/ui_call.h"
#include "core/platform.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "core/log.h"
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <mutex>

namespace {

// A Rust String (rustc's order on x86-64: capacity, pointer, length), from malloc as Phoenix's are.
struct RustString { size_t cap; char* ptr; size_t len; };
using ItemNew = void* (*)(void* item, RustString* text);                // moves *text into a 24-byte item
using Write = void* (*)(uint64_t* answer, void* app, void* item);       // moves the item; {1, 0}: done, {1, error}

ItemNew g_item_new = nullptr;
Write g_write = nullptr;

bool find_native() {
    static std::once_flag once;
    std::call_once(once, [] {
        g_item_new = (ItemNew)cinder_symbol_opt("clipboard_item_new");
        g_write = (Write)cinder_symbol_opt("clipboard_write");
        if (!g_item_new || !g_write) vp_log("copy: Phoenix's clipboard not found on this build, copying needs wl-copy, xclip or xsel");
    });
    return g_item_new && g_write;
}

// UI thread. 1: Phoenix has the text on the clipboard, 0: it refused, -1: a fault.
int write_guarded(void* app, RustString* text) {
    SEH_TRY {
        alignas(16) uint8_t item[64] = {};
        alignas(16) uint64_t answer[4] = {};
        g_item_new(item, text);
        g_write(answer, app, item);
        // (An error is a small allocation of Phoenix's, left alone: it happens rarely and freeing it needs its type.)
        return answer[0] == 1 && answer[1] == 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}

int write_native(void* app, const std::string& raw) {
    std::string text = utf8_repair(raw);   // (a Rust String has to be UTF-8)
    RustString s{text.size(), (char*)1, text.size()};   // (Rust's empty String: no allocation, a pointer of 1)
    if (!text.empty()) {
        s.ptr = (char*)malloc(text.size());
        if (!s.ptr) return 0;
        memcpy(s.ptr, text.data(), text.size());
    }
    return write_guarded(app, &s);
}

// Hands the text to the UI thread and says whether it was copied.
bool copy_native(const std::string& text) {
    static bool faulted = false;   // (copy thread only)
    if (faulted || !find_native()) return false;
    int answer = run_on_ui([text](void* app) { return write_native(app, text); });
    if (answer == kNotRun) vp_log("copy: Discord's window isn't drawing, trying another way");
    if (answer == 0) vp_log("copy: Phoenix could not take the clipboard");
    if (answer == -1) {
        faulted = true;
        vp_log("copy: Phoenix's clipboard faulted, not used again in this run");
    }
    return answer == 1;
}

// 1 copied, 0 none of them could, -1 there is none.
int copy_with_program(const std::string& text) {
    static const char* const wl[] = {"wl-copy", "--type", "text/plain", nullptr};
    static const char* const xclip[] = {"xclip", "-selection", "clipboard", nullptr};
    static const char* const xsel[] = {"xsel", "--clipboard", "--input", nullptr};
    int found = -1;
    for (const char* const* argv : {wl, xclip, xsel}) {
        if ((argv == wl && !os_wayland()) || !os_have(argv[0])) continue;
        found = 0;
        // Each forks a process that keeps the text and ends itself, so its exit status says whether it worked.
        int st = os_feed(argv, text, 3000);
        if (st == 0) return 1;
        vp_log("copy: %s failed (%d)", argv[0], st);
    }
    return found;
}

struct Job { std::string text; std::function<void(bool, std::string)> done; };
std::mutex g_mu;
std::deque<Job> g_jobs;
bool g_running = false;

void run_jobs() {
    for (;;) {
        Job j;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_jobs.empty()) { g_running = false; return; }
            j = std::move(g_jobs.front());
            g_jobs.pop_front();
        }
        std::string why;
        bool ok = copy_native(j.text);
        if (!ok) {
            int p = copy_with_program(j.text);
            ok = p == 1;
            if (!ok) why = find_native() ? "click into Discord's window and try again"
                         : p == -1 ? std::string("install ") + (os_wayland() ? "wl-clipboard" : "xclip")
                                   : "the clipboard program failed";
        }
        if (!ok) vp_log("copy: nothing was copied (%s)", why.c_str());
        if (j.done) j.done(ok, why);
    }
}

}  // namespace

namespace plat {
void clipboard_copy(const std::string& text, std::function<void(bool ok, std::string why)> done) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_jobs.push_back({text, std::move(done)});
    if (g_running) return;
    g_running = true;
    start_thread(256 << 10, run_jobs);
}
}  // namespace plat
