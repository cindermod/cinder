#pragma once
// What the plugins that are on show at the names above messages and in a server's channel list. Discord builds
// these while it draws, many in one frame, so their hooks ask this first (an atomic load) and hand on to Discord at
// once when no plugin wants anything there. JavaScript keeps it up to date as
// plugins start and stop and as decorators come and go (cinder.js tellNames, __native.namesUsed).
#include <cstdint>

enum : uint32_t {
    kNamesTime = 1,       // text after a message's time: @api/MessageDecorations, renderMessageDecoration
    kNamesAuthor = 2,     // the author's name: messageAuthorName
    kNamesColor = 4,      // its colour: userColor
    kNamesChannel = 64,   // the names in a server's channel list: channelListName
    kNamesClicks = 128,   // no name: clicks on a channel in that list (core/js.cpp), onChannelClick
};

// Whether a plugin wants any of `what`. From Discord's drawing code.
bool cinder_names_used(uint32_t what);   // core/js.cpp
