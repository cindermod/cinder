// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// PictureInPicture: Phoenix's own floating media player (the `2026-11-media-picture-in-picture`
// experiment) while the plugin is on. The override itself is core's (core/experiments.cpp, the
// fixed list in core/experiment_override.h has this plugin's experiment); this file puts the
// hook in and tells index.tsx whether it is.
#include "core/experiments.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/symbols.h"

namespace {

bool start() {
    if (!cinder_exe_base()) return false;
    if (!experiment_overrides_install()) {
        vp_log("PictureInPicture: not available on this build (no experiment check); Phoenix's player stays as the account has it");
        return false;
    }
    return true;
}

// Whether the override is in (index.tsx shows "not available on this build" when not). Portable:
// only Cinder's own state.
nlohmann::json status(const nlohmann::json&) {
    return {{"available", experiment_overrides_active()}};
}

}  // namespace

// Portable: only the mapped evaluator, its arguments and the definition's name slice the finder
// checked (the evaluator is only taken where the definitions it is given have their name there).
static NativePatch reg{"PictureInPicture", start, true};
static NativeHelper status_helper{"PictureInPicture", "status", status, true};
