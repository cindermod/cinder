// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// MessageLogger: temporarily logs deleted and edited messages (Vencord's MessageLogger).
//   logger.cpp  gateway side: caches messages and their edit history, keeps deleted messages in
//               chat (MESSAGE_DELETE -> MESSAGE_UPDATE), logs to msglog.jsonl, guards outgoing
//               message bodies, and the helpers index.tsx calls (portable, macOS too)
//   render.cpp  paint side: recolors the marked words (deleted = red, fallback history = faded)
//   native.cpp  lets those helpers hand Phoenix a frame (clear a deleted message, toggle
//               its red) through the gateway injection (Windows and macOS), and tints the rows of
//               deleted messages for the "Red overlay" style (Windows and Linux) and takes the
//               colours out of their pictures (Linux)
//   index.tsx   the plugin's definition, settings, edit history drawing and context menu items
#include "core/gateway.h"
#include "plugins/messageLogger/logger.h"

#include "core/log.h"

#ifdef __linux__
#include "ui/themes.h"
void click_actions_set_row_images(GreyImages (*images)(uint64_t message, std::vector<GreyAttachment>* attachments));   // ui/click_actions.cpp
bool click_actions_row_images();                                             // the same
bool modal_redraw_views();                                                   // ui/modal.cpp
#endif
#ifndef __APPLE__   // no message row hook there: the "deleted" label
void click_actions_set_row_tint(uint32_t (*tint)(uint64_t message));   // ui/click_actions.cpp
bool click_actions_rows();                                             // the same
#endif

namespace {

// Hands the frame to Phoenix as if the gateway had sent it. Returns whether it did.
bool inject(const std::string& frame) {
    if (!gateway_can_inject()) {
        vp_log("MessageLogger: gateway injection is not available, the chat updates on its next load");
        return false;
    }
    gateway_inject(frame);
    return true;
}

#ifdef __linux__
bool red_row() { return click_actions_row_images() && themes_ready(); }   // render.cpp knows the colours by the theme's
#endif

struct Register {
    Register() {
        msglog_set_injector(&inject, &gateway_can_inject);
#ifndef __APPLE__
        msglog_set_can_overlay(&click_actions_rows);
        click_actions_set_row_tint(&msglog_row_tint);
#endif
#ifdef __linux__
        msglog_set_redraw([] { modal_redraw_views(); });
        msglog_set_can_grey(&click_actions_row_images);
        msglog_set_can_red_row(&red_row);
        click_actions_set_row_images(&msglog_row_images);
#endif
    }
} g_register;

} // namespace
