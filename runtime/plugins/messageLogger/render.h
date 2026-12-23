// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
#include <cstdint>
// Paint-time recoloring of marked message lines (deleted = red, old edits = faded). See render.cpp.
// kind: 0 = text_paint (TextLayout), 1 = wrapped_line_paint, 2 = shaped_line_paint, 3 = shaped_line_paint_runs
bool render_install(int kind, const char* name, uint8_t* target);
#ifdef __linux__
// From the paint_line hook (core/inline_icons.cpp), on the UI thread: the runs (0x5c bytes each) to
// draw the line `t` with, or null to keep `runs`. Good until the next call.
const uint8_t* render_line_runs(const uint8_t* t, size_t n, const uint8_t* runs, size_t nruns);
#endif
void render_report();
