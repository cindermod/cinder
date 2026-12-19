#pragma once
// Hover tooltips for things Cinder paints into Phoenix's UI (ui/tooltip.cpp). Windows; elsewhere
// both are no-ops.
#include <string>

// From paint: `tip` is shown while the mouse is over `bounds` ({x, y, w, h}, window pixels), drawn
// in the gpui Window `window`. app: the App of the paint (may be null).
void cinder_tooltip_region(const float bounds[4], const std::string& tip, const void* window, void* app);
// From a site hook (ui/ui_inject.cpp, the account panel): wraps the absolutely positioned element
// in sret (`height` tall, at the bottom of its parent) so the tooltips can be shown from there.
// False when nothing was done (no tooltips yet, or they are off).
bool tooltip_host(void* sret, float height);
// From Phoenix's context menu builders (ui/nav_menus.cpp): a menu is open, so no tooltip shows
// until the next click or key.
void tooltip_note_menu();
