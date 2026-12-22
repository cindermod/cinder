// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
#include <cstdint>
// Paint-time recoloring of marked message lines (deleted = red, old edits = faded). See render.cpp.
// kind: 0 = text_paint (TextLayout), 1 = wrapped_line_paint, 2 = shaped_line_paint, 3 = shaped_line_paint_runs
bool render_install(int kind, const char* name, uint8_t* target);
bool render_active();
void render_report();
