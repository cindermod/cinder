#pragma once
// The Discord builds the parts below were compared on. The finders' checks alone could pass on something else on a build
// nobody looked at, and these parts have little of their own to notice it, so elsewhere they stay off:
//   ui/spoilers.cpp, ui/channel_click.cpp, ui/composer_sticker.cpp, and the plugins SecretRingToneEnabler, DisableCallIdle,
//   NoPendingCount, NotificationVolume and OverrideForumDefaults (kComparedBuilds);
//   the author's colour in ui/message_header.cpp (kComparedNameColor).
// A build comes into a list only when everything the list is for is the same on it: each function whole, what it calls and
// reads (by content), every caller, and what gives its answer the meaning. If only some are the same, those need a list of
// their own.
#include <cstddef>
#include <cstring>
#include "core/features.h"
#include "core/symbols.h"

inline constexpr const char* kComparedBuilds[] = {
    "phoenix-2.0.101989",
    "phoenix-2.0.102170",   // the same code at the same places (Windows x64)
    // Canary (Windows x64): compiled anew, so compared by what it does. What differs changes none of the parts: a cache in
    // front of the friend counts, an experiment that lets some media channels start as a list, the sound commands' tags (the
    // map's sound_ring_tag), and a ring that is not started again while it plays.
    "phoenix-2.0.102335",
    "phoenix-2.0.102344",   // the same code as 2.0.102335 in all that matters: a check more before the cached friend counts
};

// Not 2.0.102335 and 2.0.102344: their name producers get the name and the colour in other structs (argument 4 is no colour there).
inline constexpr const char* kComparedNameColor[] = {
    "phoenix-2.0.101989",
    "phoenix-2.0.102170",
};

template <size_t N>
inline bool cinder_build_in(const char* const (&builds)[N]) {
    for (const char* b : builds)
        if (strcmp(cinder_build(), b) == 0) return true;
#ifdef __linux__
    cinder_feature_none();   // none of its builds was compared yet
#endif
    return false;
}

inline bool cinder_build_compared() { return cinder_build_in(kComparedBuilds); }
inline bool cinder_name_color_compared() { return cinder_build_in(kComparedNameColor); }
