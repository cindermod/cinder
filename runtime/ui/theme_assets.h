#pragma once
// The pictures and sounds of a theme ("icons" and "sounds" in its theme.json; docs/themes.md). A theme is somebody else's
// file: only PNG pictures and WAV sounds, each measured before it is unpacked, and only from inside the theme. What
// can't be used is left out with a note for the Themes page, and Discord's own stays. Knows nothing of Phoenix or of
// Windows; test/theme_assets_test.cpp runs it.
#include <array>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>
#include "json.hpp"

namespace theme_assets {

enum Icon { HOME, TASKBAR, BADGE, TRAY, TRAY_UNREAD, TRAY_CALL, TRAY_SPEAKING, TRAY_MUTED, TRAY_DEAFENED, ICONS };
enum Sound { MESSAGE, RING, JOIN, LEAVE, MUTE, UNMUTE, DEAFEN, UNDEAFEN, PTT_START, PTT_STOP, SOUNDS };
extern const char* const kIconNames[ICONS];     // as in theme.json
extern const char* const kSoundNames[SOUNDS];

constexpr size_t kMaxFile = 2u << 20, kMaxAll = 4u << 20;      // bytes of one file, and of all of a theme's together
constexpr uint32_t kMinSide = 16, kMaxSide = 1024;             // pixels
constexpr int kKeptSide = 256;                                 // a larger picture is made smaller when it is read
constexpr double kMaxSeconds = 10, kMaxRingSeconds = 30;

struct Picture {
    int w = 0, h = 0;
    std::vector<uint8_t> rgba;    // straight alpha, w * h * 4
};
struct Audio {
    std::string data;             // a WAV written anew: a header of 44 bytes and 16 bit samples
    double seconds = 0;
};
// The boost animations of a theme, written for Discord's player (ui/theme_lottie.h). Null: Discord's own.
enum Corner { TOP_LEFT, TOP_RIGHT, BOTTOM_LEFT, BOTTOM_RIGHT, CORNERS };
struct Boost {
    std::array<std::shared_ptr<const std::string>, CORNERS> corner{};
    std::shared_ptr<const std::string> row;
    bool peeks() const { for (const auto& c : corner) if (c) return true; return false; }
    bool any() const { return row || peeks(); }
};
struct Media {
    std::array<std::shared_ptr<const Picture>, ICONS> icons{};
    std::array<std::shared_ptr<const Audio>, SOUNDS> sounds{};
    Boost boost;
    void add(const Media& over);  // what `over` has goes before what is here
    int icon_count() const;
    int sound_count() const;
};

// Reads a file of the theme, at most `max` bytes: "" or why not, in a few words.
using Read = std::function<std::string(const std::string& path, size_t max, std::string& out)>;
// One inside a folder on the disk, without following a link anywhere below `folder` (UTF-8 path as the theme has it).
std::string read_in_folder(const std::filesystem::path& folder, const std::string& path, size_t max, std::string& out);

// Everything that `theme` (its theme.json) names and that can be used.
Media load(const nlohmann::json& theme, const Read& read, std::vector<std::string>& notes);

// Each: "" or why it can't be used.
std::string read_png(const std::string& file, Picture& out);
std::string read_sound(const std::string& file, double max_seconds, Audio& out);

// How loud a sound is, as parts of the loudest that there is: its highest sample, and as it is heard (ITU-R BS.1770) in its
// loudest 100 ms and its loudest 400 ms.
struct Level { double peak = 0, moment = 0, longer = 0; };
Level level(const std::string& wav);              // of an Audio's data
void no_louder(std::string& wav, const Level& than);   // turned down until it is at most that loud; never turned up
void at_least(std::string& wav, double seconds);       // with silence behind it, if it is shorter

// Whether a path is a plain one below "icons/" or "sounds/", with an ending that is allowed there.
bool good_path(const std::string& path, bool icon);
bool good_path_in(const std::string& path, const std::string& folder, const std::string& ending);     // (both in small letters)
// The picture at another size, its shape kept, in the middle of w x h: RGBA, or BGRA as an HICON has it. Straight alpha.
std::vector<uint8_t> fitted(const Picture& p, int w, int h, bool bgra);

}  // namespace theme_assets
