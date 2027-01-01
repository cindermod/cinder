#pragma once
// A theme's picture on the Home button, top left in the server list ("home" in the theme's "icons").
#include <memory>
#include "ui/theme_assets.h"

// Once, after core/inline_icons.cpp found how Discord draws pictures.
void theme_home_install();
// The themes that are on have this picture now, or none (any thread).
void theme_home_set(std::shared_ptr<const theme_assets::Picture> picture);
// Why a theme's home icon isn't shown, for its card on the Themes page, or "".
const char* theme_home_note();
