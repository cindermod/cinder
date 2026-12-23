// Links on Linux (core/links.cpp on Windows): Cinder's own opens, and the plugins' say in Phoenix's
// (onOpenLink) where it starts the desktop's opener (platform/linux/link_spawn.h).
#include "platform/linux/link_spawn.h"
#include <utility>
#include "core/js.h"
#include "core/log.h"
#include "platform/linux/os.h"

void cinder_open_url_direct(const std::string& u) {
    const char* a[] = {"xdg-open", u.c_str(), nullptr};
    const bool was = std::exchange(t_link_own, true);
    if (!os_spawn(a)) vp_log("links: xdg-open could not start");
    t_link_own = was;
}

namespace {
std::string ask_plugins(const std::string& url) {
    vp_log("links: opening one (%zu bytes)", url.size());
    std::string r = cinder_js_open_link(url);   // "" too while the plugins aren't up
    if (r == "CANCEL") vp_log("links: a plugin stopped it");
    else if (!r.empty() && !cinder_allowed_link(r))
        vp_log("links: refused a plugin's replacement link (%s)", r.find(':') == std::string::npos ? "it has no scheme" : "its scheme is not allowed");
    else if (!r.empty()) vp_log("links: a plugin replaced it");
    return r;
}
[[maybe_unused]] const bool g_set = (g_link_asker = &ask_plugins, true);
}  // namespace
