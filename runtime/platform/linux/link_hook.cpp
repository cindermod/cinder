// Links Phoenix opens on Linux go past the JS plugins first (core/links.cpp's ShellExecute hooks on
// Windows): a plugin's onOpenLink(url) can return another link to open instead (OpenInApp), or
// false to not open it at all (NoF1).
//
// link_open(&mut App, url, len, Instant{seconds, nanoseconds}) is what Phoenix calls for every link
// that leaves it, before it asks the desktop (its portal, xdg-open and others). No result.
// Cinder's own opens (platform/linux/open.cpp) don't come by here.
#include <windows.h>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/js.h"
#include "core/link_schemes.h"
#include "core/log.h"
#include "core/platform.h"
#include "core/symbols.h"
#include <cstdint>
#include <string>
#include <strings.h>

namespace {
using LinkOpen = void (*)(void* app, const char* url, size_t len, uint64_t secs, uint32_t nanos);
LinkOpen g_open = nullptr;
bool g_on = false;
thread_local bool t_inside = false;   // a link opened from onOpenLink itself skips the plugins

bool is_web(const char* url, size_t len) {
    return (len > 8 && strncasecmp(url, "https://", 8) == 0) || (len > 7 && strncasecmp(url, "http://", 7) == 0);
}

void on_link(void* app, const char* url, size_t len, uint64_t secs, uint32_t nanos) {
    if (t_inside || !url || len > 65536 || !is_web(url, len)) return g_open(app, url, len, secs, nanos);
    vp_log("links: opening one (%zu bytes)", len);
    t_inside = true;
    const std::string r = cinder_js_open_link(std::string(url, len));   // "" keeps it, "CANCEL" drops it
    t_inside = false;
    if (r.empty()) return g_open(app, url, len, secs, nanos);
    if (r == "CANCEL") { vp_log("links: a plugin stopped it"); return; }
    if (!cinder_allowed_link(r)) {
        vp_log("links: refused a plugin's replacement link (%s)", r.find(':') == std::string::npos ? "it has no scheme" : "its scheme is not allowed");
        return g_open(app, url, len, secs, nanos);
    }
    vp_log("links: a plugin replaced it");
    // Phoenix opens web links only; an app's own (spotify:, steam://) goes to the desktop.
    if (is_web(r.data(), r.size())) g_open(app, r.data(), r.size(), secs, nanos);
    else plat::open_url(r);   // (not on this thread: it waits for the desktop's answer)
}
}  // namespace

void linux_links_install() {
    uint8_t* at = cinder_symbol_opt("link_open");
    if (!at) { vp_log("links: Phoenix's link opener not found on this build, plugins don't see opened links"); return; }
    MH_STATUS st = MH_CreateHook(at, (void*)&on_link, (void**)&g_open);
    if (st == MH_OK) st = cinder_enable_hook(at, "link_open");
    g_on = st == MH_OK;
    vp_log("links: hook link_open: %s", MH_StatusToString(st));
}

bool cinder_link_hook_on() { return g_on; }
