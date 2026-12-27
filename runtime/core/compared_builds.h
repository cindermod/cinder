#pragma once
// The Discord builds the parts below were compared on. The finders' checks alone could pass on something else on a build
// nobody looked at, and these parts have little of their own to notice it, so elsewhere they stay off:
//   ui/spoilers.cpp, ui/channel_click.cpp, ui/composer_sticker.cpp, the author's colour in ui/message_header.cpp, and the
//   plugins SecretRingToneEnabler, DisableCallIdle, NoPendingCount, NotificationVolume and OverrideForumDefaults.
// A build comes in here only when all of them are the same on it: each function whole, what it calls and reads (by
// content), every caller, and what gives its answer the meaning. If only some are the same, those need a list of their own.
#include <cstring>
#include "core/features.h"
#include "core/symbols.h"

inline constexpr const char* kComparedBuilds[] = {
    "phoenix-2.0.101989",
    "phoenix-2.0.102170",   // the same code at the same places (Windows x64)
};

inline bool cinder_build_compared() {
    for (const char* b : kComparedBuilds)
        if (strcmp(cinder_build(), b) == 0) return true;
#ifdef __linux__
    cinder_feature_none();   // none of its builds was compared yet
#endif
    return false;
}

// The same question for SecretRingToneEnabler, DisableCallIdle and NotificationVolume, which run on Linux too. Its map
// comes from a scan of the very program that runs, and the finders of these three (scanner/src/finders/plugin_ringtone.rs,
// plugin_call_idle.rs, plugin_sounds.rs) compare all that the plugins rely on in it: the changed code instruction by
// instruction with what gives it its meaning, the arguments, the places in the command. Anything else there and the map
// lacks the function, so no list of builds is needed.
inline bool cinder_plugin_build_compared() { return strncmp(cinder_build(), "linux-", 6) == 0 || cinder_build_compared(); }
