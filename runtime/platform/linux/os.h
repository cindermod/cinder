#pragma once
// Desktop services the Windows build gets from Win32/COM, on Linux (platform/linux/os.cpp).
// Each degrades to "not available" when the helper program or library is missing.
#include <string>

// Clipboard text through wl-copy (Wayland) or xclip / xsel (X11).
bool os_clipboard_set(const std::string& utf8);
// A file chosen in zenity's or kdialog's open dialog; "" when cancelled or no dialog program
// (error says which).
std::string os_pick_file(const std::string& title, std::string& error);
// Same, as an open or save dialog, with a suggested file name and a filter ("*.json"; "" for all).
std::string os_pick_file_ex(bool save, const std::string& title, const std::string& name, const std::string& filter,
                            std::string& error);
// Whether Phoenix's window has the keyboard focus. Unknown on Linux for now: false.
bool os_app_focused();
// Image bytes to straight-alpha RGBA. Not available on Linux yet: false.
bool os_decode_image(const std::string& bytes, int& w, int& h, std::string& rgba);
// Runs argv[0] with argv (PATH lookup), detached, without Cinder's preload; stdin gets `input`
// when given. Returns false if it could not start.
bool os_spawn(const char* const* argv, const std::string* input = nullptr);
// Runs argv and returns its stdout (exit status in *status, -1 if it could not start).
std::string os_run(const char* const* argv, int* status);
