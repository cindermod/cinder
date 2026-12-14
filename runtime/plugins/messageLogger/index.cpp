// MessageLogger: temporarily logs deleted and edited messages (Vencord's MessageLogger).
//   logger.cpp  gateway side: caches messages, rewrites MESSAGE_DELETE/UPDATE frames so
//               Phoenix keeps showing deleted text and edit history, logs to msglog.jsonl
//   render.cpp  paint side: recolors the marked words (deleted = red, history = faded)
#include "core/plugins.h"

const PluginDef& plugin_messageLogger() {
    static const PluginDef def = {
        .name = "MessageLogger",
        .description = "Temporarily logs deleted and edited messages",
        .authors = {"Cinder"},
        .options = {
            plugin_bool("showDeleted", "Whether to keep deleted messages in chat, marked as deleted", true),
            plugin_bool("showEdits", "Whether to show the previous text under edited messages", true),
            plugin_bool("ignoreBots", "Whether to ignore messages by bots", false),
            plugin_bool("ignoreSelf", "Whether to ignore messages by yourself", false),
            plugin_bool("logToFile", "Whether to save deleted and edited messages to msglog.jsonl", true),
        },
    };
    return def;
}
