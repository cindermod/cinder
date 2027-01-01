#pragma once
// A theme's taskbar, badge and tray icons (ui/theme_assets.h reads them) on Windows, and the tray icons on Linux
// (platform/linux/theme_tray.cpp; its desktops take the other two from Discord's menu entry), while Discord runs: nothing of
// Discord's files, and no shortcut, is changed. Discord's own icons are kept, and come back when the theme goes off.
#include <cstdint>

// Before Discord makes its tray icon (vpcore.cpp, early_hooks): the tray's state, and on Windows Shell_NotifyIconW.
void theme_icons_early();
// After the themes folder was read: from here on the icons follow the themes that are on.
void theme_icons_install();
// What of a theme's icons can't be shown here, for its card on the Themes page, or "". tray: it has one for the tray;
// taskbar: one for the taskbar or its badge.
const char* theme_icons_note(bool any, bool tray, bool taskbar);

#ifdef __linux__
// For NoSystemBadge (plugins/noSystemBadge/native.cpp): the tray shows `shows(state)` in place of every state Discord asks
// for (theirs are below), in its own pictures and a theme's. False when Discord's function isn't hooked.
bool theme_icons_tray_shows(int (*shows)(int state));
#endif

#ifdef _WIN32
#include <windows.h>
// From NoSystemBadge's two hooks (plugins/noSystemBadge/native.cpp), the only ones in these functions. Its choice comes
// first: what it hides, a theme doesn't show.
using ThemeOverlayFn = HRESULT(STDMETHODCALLTYPE*)(struct ITaskbarList3*, HWND, HICON, LPCWSTR);
// Discord sets its badge (icon null: takes it away); hidden: the plugin leaves it out.
HRESULT theme_icons_overlay(ITaskbarList3* self, HWND hwnd, HICON icon, LPCWSTR description, bool hidden, ThemeOverlayFn orig);
// Discord loads the tray's picture for this state: 0 plain, 1 unread, 2 in a call, 3 speaking, 4 muted, 5 deafened.
void theme_icons_tray_state(int state);
#endif
