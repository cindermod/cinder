#pragma once
// Desktop services the Windows build gets from Win32/COM, on Linux (platform/linux/os.cpp).
// Each degrades to "not available" when the helper program or library is missing.
#include <cstdint>
#include <string>

// A file chosen in the desktop's open dialog (platform/linux/filedialog.cpp); "" when cancelled, or when there
// is no dialog (error says why). It returns when the user is done.
std::string os_pick_file(const std::string& title, std::string& error);
// Same, as an open or save dialog, with a suggested file name and a filter ("*.json"; "" for all).
std::string os_pick_file_ex(bool save, const std::string& title, const std::string& name, const std::string& filter,
                            std::string& error);
// Whether one of Phoenix's windows has the keyboard (platform/linux/keys.cpp). False too when it can't be told.
bool os_app_focused();
// Whether the pointer is over one of them: 1, 0, or -1 when it can't be told.
int os_pointer_inside();
// Image bytes (PNG, JPEG, GIF's first frame, BMP; WebP with the system's libwebp) to straight-alpha
// RGBA, at most 4096 x 4096 (platform/linux/image.cpp). False for anything else.
bool os_decode_image(const std::string& bytes, int& w, int& h, std::string& rgba);
// The same as BGRA pixels to free(), made smaller to fit max_w x max_h (aspect kept, never larger): what gpui
// draws. Null for anything else. Slow for a big picture: not on Phoenix's threads.
uint8_t* os_decode_bgra(const std::string& bytes, int max_w, int max_h, int& w, int& h);
// Whether Discord is on Wayland. A WAYLAND_DISPLAY that is set but empty means the user forces X11.
bool os_wayland();
// Whether PATH has the program.
bool os_have(const char* prog);
// Runs argv[0] with argv (PATH lookup), detached, without Cinder's preload. False if it could not start.
bool os_spawn(const char* const* argv);
// Runs argv and waits at most ms: its exit status, -1 when it could not start or a signal ended it, or
// kStillRunning: then it goes on by itself.
constexpr int kStillRunning = -2;
int os_run_a_while(const char* const* argv, int ms);
// Opens a link, or a file or folder, with the user's program for it (platform/linux/open.cpp). False: why
// says what is missing. It can take some seconds, and as long as the user needs where the desktop asks with
// which program, so never on Phoenix's threads.
bool os_open(const std::string& target, std::string& why);
bool os_open_path(const std::wstring& path, std::string& why);   // the runtime's wide paths, "\\" or "/"
// Runs argv with `input` as its stdin and waits for it: its exit status, or -1 when it could not start,
// was ended by a signal or took longer than timeout_ms (it is then killed).
int os_feed(const char* const* argv, const std::string& input, int timeout_ms);
// Runs argv and returns its stdout (exit status in *status, -1 if it could not start).
std::string os_run(const char* const* argv, int* status);
// Same, for a program that may hang: after timeout_ms, or with more than max bytes, it is killed, *status is -1 and the
// answer is "".
std::string os_run_for(const char* const* argv, int* status, int timeout_ms, size_t max);
// The report of "cinder --doctor --share" (patcher/support_report.py), made by the launcher as the user would: what it
// leaves out is decided there and only there. "" when it can't be made. It takes a second or more: not for Discord's threads.
std::string os_support_report(const char* launcher);
