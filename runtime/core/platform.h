#pragma once
// What Cinder needs from the operating system, behind one interface. Windows: core/platform_win.cpp.
// macOS: platform/mac/platform_mac.mm. Text is UTF-8 everywhere; paths are std::filesystem::path.
#include <cstdint>
#include <filesystem>
#include <functional>
#include <string>

namespace plat {
namespace fs = std::filesystem;

// Milliseconds on a monotonic clock (GetTickCount64 on Windows).
uint64_t now_ms();

// Cinder's own folder: %LOCALAPPDATA%\Cinder, ~/Library/Application Support/Cinder (Windows and
// Linux: CINDER_DATA_DIR overrides it, only with a full path to a folder that is no root; data_dir.h).
// Created if missing; empty when it could not be found or made, and then Cinder does not start.
fs::path data_dir();
#ifdef __linux__
// After an empty data_dir(): what is wrong with the folder, for the user.
std::string data_dir_problem();
#endif

// Whole file into out; false if it cannot be read.
bool read_file(const fs::path& path, std::string& out);
// Atomic replace (temp file + rename, flushed first): readers see the old or the new file, never
// half of one. On success mtime (if given) gets the new file's modification time.
bool write_file_atomic(const fs::path& path, const std::string& data, int64_t* mtime = nullptr);
// Modification time, opaque but comparable for equality; false if the file does not exist.
bool file_mtime(const fs::path& path, int64_t& mtime);

// Text onto the system clipboard. done(ok, why) says whether it's there: before this returns on Windows
// and macOS, later and from another thread on Linux. why: what the user can do about it, or "".
#ifdef __linux__
void clipboard_copy(const std::string& text, std::function<void(bool ok, std::string why)> done);
#else
bool clipboard_set(const std::string& text);
inline void clipboard_copy(const std::string& text, std::function<void(bool ok, std::string why)> done) { done(clipboard_set(text), ""); }
#endif
// Whether one of this process's windows is the active one.
bool app_focused();
// Whether the system says to show less movement. Linux asks the desktop over D-Bus: not on the UI thread.
bool reduced_motion();
// Whether the pointer is over a window of this process: 1 yes, 0 no, -1 unknown this time, -2 this system can never tell.
int pointer_inside();

// PNG, JPEG, GIF (first frame), BMP, TIFF... to straight-alpha RGBA, at most 4096x4096.
bool decode_image(const std::string& bytes, uint32_t& w, uint32_t& h, std::string& rgba);

// The system "Open" dialog, on its own thread; done(name, error, bytes) runs on that thread with
// name "" when cancelled. Files over 500 MB are refused.
void pick_file(const std::string& title, std::function<void(std::string name, std::string error, std::string bytes)> done);

// The system "Save" dialog with this name in it, then the file is written where the user said; done(saved, error) on another
// thread. Not saved and no error: cancelled.
void save_file(const std::string& title, const std::string& name, std::string bytes, std::function<void(bool saved, std::string error)> done);

// Runs fn on a new detached thread with at least `stack` bytes of stack.
void start_thread(size_t stack, std::function<void()> fn);

// Calls changed(), on another thread, soon after anything in this folder or in the ones below it has changed. The system says
// so, nothing looks again and again. Once with true: the folder is gone or can't be watched, and that was the last call.
void watch_folder(const fs::path& folder, std::function<void(bool over)> changed);

// Opens an http(s) link in the default browser.
bool open_url(const std::string& url);
}  // namespace plat
