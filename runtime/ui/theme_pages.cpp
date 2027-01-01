// A page's own background (ui/theme_pages.h) in Discord.
#include "ui/theme_pages.h"
#include "core/asset_overrides.h"
#include "core/log.h"
#include "ui/themes.h"

namespace theme_pages {
namespace {

// Any thread, one call at a time (themes_on_pages).
void changed(const Pages& now) {
    static Pages was{};
    if (!(now[LOGIN] == was[LOGIN])) asset_overrides_theme(kLoginPicture, login_picture(now[LOGIN]));
    was = now;
}

}  // namespace

void install() {
    // Discord keeps a picture it has drawn: a login page that was already on the screen changes after the next start.
    if (asset_overrides_active()) g_can |= 1 << LOGIN;
    themes_on_pages(&changed);
    vp_log("themes: own backgrounds: login %s", g_can >> LOGIN & 1 ? "on" : "off, asset_embedded_get not in this build's map");
}

}  // namespace theme_pages
