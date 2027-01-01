#pragma once
// Cinder's pages inside Phoenix's User Settings (core/settings_entry.cpp).

// Installs the "Cinder Settings" category. Call once at startup, after symbols are loaded.
void settings_entry_install();
// The category is in, and its pages can be drawn.
bool settings_entry_on();
// Which of Cinder's pages is on the screen (0 Cinder, 1 Plugins, 2 Themes), -1 for one of Discord's.
int settings_entry_shown();
// Opens User Settings on one of Cinder's pages (0 = Cinder, 1 = Plugins, 2 = Themes). It can take many seconds, so
// not on Phoenix's threads. False: it isn't on the screen, tell the user where it is.
bool settings_entry_open(int page);
// Called on Phoenix's UI thread when one of Cinder's settings pages is selected (0 = Cinder,
// 1 = Plugins, 2 = Themes) or left (-1). Implemented by the page renderer (ui/settings_panel.cpp).
void settings_panel_show(int page);
