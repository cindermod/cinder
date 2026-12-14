#pragma once
#include <cstdint>
// Paint-time recoloring of marked message lines (deleted = red, old edits = faded). See render.cpp.
bool render_install(uint8_t* text_paint);
bool render_active();
void render_report();
