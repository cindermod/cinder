#pragma once
// A theme's character on boost messages and its animation of the boost row ("boost" in its theme.json; ui/theme_lottie.h
// reads them) in place of Discord's.

// Once, after the overrides of Discord's own files (core/asset_overrides.h) and after themes_init.
void theme_boost_install();
// What the card of a theme that is on and has these says about them, or "".
const char* theme_boost_note(bool peek, bool row);
