#pragma once
// "Cinder Settings": a native Win32 window on its own UI thread, separate from Phoenix's UI.
// Ctrl+Shift+F10 opens it (and closes it again when it is in front). Lists the plugins from
// plugins.h; changes are written to settings.json right away.

// Starts the UI thread and registers the hotkey. Returns at once; safe to call more than once.
void settings_ui_start();
// Opens the window from any thread (starts the UI thread if needed), optionally with one plugin expanded.
void settings_ui_show(const char* expand_plugin = nullptr);
