// Opening a channel or message (Vencord's NavigationRouter.transitionTo, core/js.cpp's
// __native.navigate) through Phoenix's own handler for the discord:// links the OS hands it: the
// one a second launch or the open-URLs callback calls once per link (symbol deep_link_open):
//   open(const u8* url, usize len, App*)
// It resolves the active window from App and passes the link to the dispatcher, which switches the
// window to it (checked live on 2.0.101989: discord://-/channels/<guild>/<channel> from a second
// launch). The link is borrowed: Phoenix copies what it keeps. It runs on the UI thread between
// frames, like modal open and close (modal_run_ui). core/js.cpp checks and builds the link; this
// only hands it over. False when the symbol or the UI hand-off is missing: the caller then gives the
// link to the OS (Linux: to Cinder's launcher, platform/linux/open.cpp), which reaches the running Phoenix.
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>

#include "core/log.h"
#include "core/symbols.h"

extern uint8_t* cinder_exe_base();
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn);   // ui/modal.cpp

namespace {
#ifdef _WIN32
using open_fn = void(__fastcall*)(const char* url, size_t len, void* app);
#else
using open_fn = void (*)(const char* url, size_t len, void* app);
#endif
}  // namespace

bool ui_open_deep_link(const std::string& url) {
#if defined(_M_ARM64)
    // Windows ARM64: Phoenix's deep link handler would be called with the x64 ABI; links go to
    // the OS until it is ported (modal_run_ui would refuse too, this does not rely on it).
    (void)url;
    return false;
#endif
    auto fn = (open_fn)cinder_symbol_opt("deep_link_open");
    if (!fn) {
        static bool told = false;
        if (!told) { told = true; vp_log("navigate: no deep link handler on this build, links go to the OS"); }
        return false;
    }
    return modal_run_ui([fn, url](const void*, void* app, void*) {
        static bool told = false;
        if (!told) {
            told = true;
            vp_log("navigate: deep link handler +%#llx", (unsigned long long)((uint8_t*)fn - cinder_exe_base()));
        }
        fn(url.data(), url.size(), app);
    });
}
