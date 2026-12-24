#pragma once
// The Discord builds the parts below were compared on. The finders' checks alone could pass on something else on a build
// nobody looked at, and these parts have little of their own to notice it, so elsewhere they stay off:
//   ui/spoilers.cpp, ui/channel_click.cpp, ui/composer_sticker.cpp, the author's colour in ui/message_header.cpp, and the
//   plugins SecretRingToneEnabler, DisableCallIdle, NoPendingCount, NotificationVolume and OverrideForumDefaults.
// A build comes in here only when all of them are the same on it: each function whole, what it calls and reads (by
// content), every caller, and what gives its answer the meaning. If only some are the same, those need a list of their own.
// Linux needs no list: cinder-scan checks in each build it scans the code these parts rely on (scanner/src/finders), and
// has no symbol where that is different.
#include <cstring>
#include "core/symbols.h"

inline constexpr const char* kComparedBuilds[] = {
    "phoenix-2.0.101989",
    "phoenix-2.0.102170",   // the same code at the same places (Windows x64)
};

inline bool cinder_build_compared() {
    if (cinder_build_is_scanned(cinder_build())) return true;
    for (const char* b : kComparedBuilds)
        if (strcmp(cinder_build(), b) == 0) return true;
    return false;
}
