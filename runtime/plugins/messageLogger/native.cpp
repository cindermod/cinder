// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// MessageLogger: temporarily logs deleted and edited messages (Vencord's MessageLogger).
//   logger.cpp  gateway side: caches messages and their edit history, keeps deleted messages in
//               chat (MESSAGE_DELETE -> MESSAGE_UPDATE), logs to msglog.jsonl, guards outgoing
//               message bodies, and the helpers index.tsx calls (portable, macOS too)
//   render.cpp  paint side: recolors the marked words (deleted = red, fallback history = faded)
//   native.cpp  lets those helpers hand Phoenix a frame (clear a deleted message, toggle
//               its red) through the gateway injection (Windows and macOS)
//   index.tsx   the plugin's definition, settings, edit history drawing and context menu items
#include "core/gateway.h"
#include "plugins/messageLogger/logger.h"

#include "core/log.h"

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

struct Register {
    Register() { msglog_set_injector(&inject, &gateway_can_inject); }
} g_register;

} // namespace
