#pragma once
// A person's avatar and name drawn by Discord's own elements, in Cinder's element trees: moving avatars and
// decorations, and the fonts and effects of names (ui/user_look.cpp).
#include <string>
#include "json.hpp"

#if defined(_WIN32) && !defined(_M_ARM64)
// Once, before the first tree: looks up what the map has. alloc(align, size) is Discord's allocator.
void user_look_init(void* (*alloc)(size_t align, size_t size));
// The element of a "look" node as a gpui AnyElement in any_out (0x20 bytes). False: this build or this person has
// none, and the node's children, Cinder's own still look, are drawn. keep(text) gives a copy that is never freed.
// moves: false draws it still. *early: its pictures may not be there yet.
bool user_look_element(const nlohmann::json& node, bool moves, const char* (*keep)(const std::string&), void* any_out, bool* early);
// The gpui id under which Discord keeps where its motion is, empty: none. Another one for the same person standing still.
std::string user_look_id(const nlohmann::json& node, bool moves);
#else
inline void user_look_init(void* (*)(size_t, size_t)) {}
inline bool user_look_element(const nlohmann::json&, bool, const char* (*)(const std::string&), void*, bool*) { return false; }
inline std::string user_look_id(const nlohmann::json&, bool) { return {}; }
#endif
