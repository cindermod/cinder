#pragma once
// Hover tooltips for things Cinder paints into Phoenix's UI (ui/tooltip.cpp). Windows and Linux; on
// macOS all are no-ops.
#include <string>

// From paint: `tip` is shown while the mouse is over `bounds` ({x, y, w, h}, window pixels), drawn
// in the gpui Window `window`. app: the App of the paint (may be null).
void cinder_tooltip_region(const float bounds[4], const std::string& tip, const void* window, void* app);
// From a site hook (ui/ui_inject.cpp, the server list's Home button): wraps the element in sret,
// left in the flow, with a small marker the tooltips are shown from. False when nothing was done
// (no tooltips yet, or they are off).
bool tooltip_host(void* sret);
// From the same site: it built another server list item (not Home), for the log.
void tooltip_host_skipped();
// From Phoenix's context menu builders (ui/nav_menus.cpp): a menu is open, so no tooltip shows
// until the next click or key.
void tooltip_note_menu();
#ifdef __linux__
// From the frame hook (ui/modal.cpp), on Phoenix's UI thread before each frame: runs the timers that are due.
void tooltip_frame();
#endif
