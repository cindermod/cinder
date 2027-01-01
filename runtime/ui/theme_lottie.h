#pragma once
// The boost character of a theme ("boost" in its theme.json; docs/themes.md): Lottie animations for the character that looks
// out of a boost message, for what flies around it, and for the boost row of the channel list. A theme is somebody else's
// file, and Discord's own player gets to read these, so none of it reaches Discord as it came: each file is read here, and
// written anew from the parts that are known, with limits for everything. What isn't known is refused, with a note for the
// Themes page. Known is what Discord's own animations are made of, so its player can draw it. Knows nothing of Phoenix or of
// Windows; test/theme_lottie_test.cpp runs it.
#include <string>
#include <vector>
#include "ui/theme_assets.h"

namespace theme_lottie {

constexpr size_t kMaxFile = 1u << 20, kMaxAll = 3u << 20;      // bytes of one file, and of all of a theme's together
constexpr double kMinSeconds = 0.5, kMaxSeconds = 10;
constexpr int kMinSide = 16, kMaxSide = 1024, kMaxLayers = 200, kMaxParticleLayers = 12;

// The names in "boost" for one corner, in the order of theme_assets::Boost::corner.
extern const char* const kCornerNames[theme_assets::CORNERS];

// Everything that "boost" in `theme` names and that can be used.
theme_assets::Boost load(const nlohmann::json& theme, const theme_assets::Read& read, std::vector<std::string>& notes);

// An animation that has been read: its layers as they are written for Discord, in `rate` frames a second from frame 0.
struct Animation {
    nlohmann::json comps, layers;      // the compositions that the layers use, and the layers
    double frames = 0;                 // its length
    int w = 0, h = 0, drawn = 0;       // drawn: layers, with those of the compositions as often as they are used
};
// "" or why it can't be used. `prefix` goes before the names of its compositions.
std::string read_lottie(const std::string& file, double rate, const std::string& prefix, int max_layers, Animation& out);

}  // namespace theme_lottie
