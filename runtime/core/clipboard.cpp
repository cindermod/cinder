// Copying text the way Discord's own "Copy" items do it, for plugins (Vencord's copyToClipboard).
//
// On Linux a program that wants to copy has to stay and answer whoever pastes, and on Wayland only a focused window may
// copy at all. wl-copy, xclip and xsel do that, but a plain Ubuntu or Fedora has none of them. Phoenix does it for itself
// on X11 and on Wayland, so Cinder asks Phoenix, with the three calls of its own code (scanner/src/finders/clipboard.rs):
//     clipboard_item_new(ClipboardItem* out, String* text)          text is moved
//     clipboard_write(Task* out, App* app, ClipboardItem* item)     item is moved
//     clipboard_write_done(Task* task, App* app, const Location* at)
// App is only touched on the UI thread, between frames (modal_run_ui).
#ifdef __linux__
#include "core/clipboard.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <functional>
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn);   // ui/modal.cpp
void modal_redraw_any();

namespace {
using ItemNew = void* (*)(void* out, void* text);
using Write = void* (*)(void* out, void* app, void* item);
using Done = void (*)(void* task, void* app, const void* at);
using Alloc = void* (*)(size_t size, size_t align);
ItemNew g_item_new = nullptr;
Write g_write = nullptr;
Done g_done = nullptr;
Alloc g_alloc = nullptr;
const void* g_at = nullptr;
std::atomic<bool> g_on{false};

struct RustString { size_t cap; char* ptr; size_t len; };

bool write_guarded(void* app, RustString* s) {
    SEH_TRY {
        // Larger than what Phoenix writes there (0x18 each).
        alignas(16) uint8_t item[0x40] = {}, task[0x80] = {};
        g_item_new(item, s);
        g_write(task, app, item);
        g_done(task, app, g_at);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void write(void* app, const std::string& text) {
    if (!app || !g_on) return;
    RustString s{text.size(), (char*)g_alloc(text.size(), 1), text.size()};
    if (!s.ptr) return;
    memcpy(s.ptr, text.data(), text.size());
    if (write_guarded(app, &s)) return;
    g_on = false;
    vp_log("copy: Phoenix's clipboard faulted, the next copy uses wl-copy, xclip or xsel");
}
}  // namespace

bool clipboard_install() {
    g_item_new = (ItemNew)cinder_symbol_opt("clipboard_item_new");
    g_write = (Write)cinder_symbol_opt("clipboard_write");
    g_done = (Done)cinder_symbol_opt("clipboard_write_done");
    g_alloc = (Alloc)cinder_symbol_opt("rust_alloc");
    if (uint8_t* lea = cinder_symbol_opt("clipboard_write_at")) {   // lea rdx, [rip + Location]
        int32_t disp;
        memcpy(&disp, lea + 3, 4);
        g_at = lea + 7 + disp;
    }
    g_on = g_item_new && g_write && g_done && g_at && g_alloc;
    vp_log(g_on ? "copy: through Phoenix" : "copy: Phoenix's clipboard not found on this build, copying needs wl-copy, xclip or xsel");
    return g_on;
}

bool clipboard_copy(const std::string& text) {
    if (!g_on || text.empty() || !modal_run_ui([text](const void*, void* app, void*) { write(app, text); })) return false;
    modal_redraw_any();   // the next frame does it
    return true;
}
#endif
