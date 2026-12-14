// Draws Cinder's settings pages inside Phoenix's User Settings view (see core/settings_entry.cpp).
#include "core/settings_entry.h"
extern void vp_log(const char* fmt, ...);

void settings_panel_show(int page) {
    vp_log("settings panel: page %d", page);
}
