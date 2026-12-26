// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
#include <cstdint>
#include "core/features.h"
// Paint-time recoloring of marked message lines (deleted = red, old edits = faded). See render.cpp.
// kind: 0 = text_paint (TextLayout), 1 = wrapped_line_paint, 2 = shaped_line_paint, 3 = shaped_line_paint_runs
// 4 = rich_text_glyph_runs, which has the text of what 3 paints.
constexpr int kRenderKinds = 5;
bool render_install(int kind, const char* name, uint8_t* target);
// Whether names in texts get their colours with these hooks (by kind, null: not made). Each paints another kind of text, so
// one is enough, but 3 and 4 only do something together.
inline bool render_colours_on(void* const (&hooks)[kRenderKinds]) {
    return cinder_hooks_all_in({hooks[0]}) || cinder_hooks_all_in({hooks[1]}) || cinder_hooks_all_in({hooks[2]}) ||
           cinder_hooks_all_in({hooks[3], hooks[4]});
}
#if defined(__linux__) || defined(CINDER_PAINT_LINES)
// From the paint_line hook (core/inline_icons.cpp), on the UI thread: the runs (0x5c bytes each) to
// draw the line `t` with, or null to keep `runs`. Good until the next call. origin: the line's {x, y}, null for a
// span of a rich text (a part of a message's line); line: its height.
const uint8_t* render_line_runs(const uint8_t* t, size_t n, const uint8_t* runs, size_t nruns, const float* origin, float line);
#endif
void render_report();
