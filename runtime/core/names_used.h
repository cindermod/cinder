#pragma once
// What the plugins that are on show at names. Discord builds rows and message headers while it draws,
// many in one frame when a list opens or scrolls, so their hooks ask this first (an atomic load) and
// hand on to Discord at once when no plugin wants anything there. JavaScript keeps it up to date as
// plugins start and stop and as decorators come and go (cinder.js tellNames, __native.namesUsed).
#include <cstddef>
#include <cstdint>

enum : uint32_t {
    kNamesTime = 1,       // text after a message's time: @api/MessageDecorations, renderMessageDecoration
    kNamesAuthor = 2,     // the author's name: messageAuthorName
    kNamesColor = 4,      // its colour: userColor
    kNamesMember = 8,     // text after names in member lists: @api/MemberListDecorators, renderMemberListDecorator
    kNamesDm = 16,        // the same in the DM list
    kNamesCrown = 32,     // the owner's crown in a server's member list: ForceOwnerCrown
};

// What fits after a name in a list, in bytes. An icon is about a hundred of them (core/inline_icons.cpp): somebody on three
// devices and in a call has four.
inline constexpr size_t kNamesTextMax = 800;

// Whether a plugin wants any of `what`. From Discord's drawing code.
bool cinder_names_used(uint32_t what);   // core/js.cpp
