#pragma once
// The Discord builds the parts below were compared on. The finders' checks alone could pass on something else on a build
// nobody looked at, and these parts have little of their own to notice it, so elsewhere they stay off:
//   ui/spoilers.cpp, ui/channel_click.cpp, ui/composer_sticker.cpp, the author's colour in ui/message_header.cpp, and the
//   plugins SecretRingToneEnabler, DisableCallIdle, NoPendingCount, NotificationVolume and OverrideForumDefaults.
// A build comes in here only when all of them are the same on it: each function whole, what it calls and reads (by
// content), every caller, and what gives its answer the meaning. If only some are the same, those need a list of their own.
#include <cstddef>
#include <cstring>
#include "core/features.h"
#include "core/symbols.h"

inline constexpr const char* kComparedBuilds[] = {
    "phoenix-2.0.101989",
    "phoenix-2.0.102170",   // the same code at the same places (Windows x64)
};

template <size_t N>
inline bool cinder_build_in(const char* const (&builds)[N]) {
    for (const char* b : builds)
        if (strcmp(cinder_build(), b) == 0) return true;
    return false;
}

// For a part that also runs on Linux, with the list of the builds there that it was compared on. A map there is named
// by the first 12 digits of the app's sha256 ("linux-e2779f8468c8").
template <size_t N>
inline bool cinder_build_compared(const char* const (&linux_builds)[N]) {
    return cinder_build_in(kComparedBuilds) || cinder_build_in(linux_builds);
}

inline bool cinder_build_compared() {
    if (cinder_build_in(kComparedBuilds)) return true;
#ifdef __linux__
    cinder_feature_none();   // none of its builds was compared yet
#endif
    return false;
}
