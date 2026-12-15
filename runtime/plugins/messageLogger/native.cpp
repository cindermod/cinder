// MessageLogger: temporarily logs deleted and edited messages (Vencord's MessageLogger).
//   logger.cpp  gateway side: caches messages, rewrites MESSAGE_DELETE/UPDATE frames so
//               Phoenix keeps showing deleted text and edit history, logs to msglog.jsonl
//   render.cpp  paint side: recolors the marked words (deleted = red, history = faded)
//   native.cpp  helpers index.tsx calls for its menu actions (they work on the native cache)
//   index.tsx   the plugin's definition, settings and context menu items
#include "core/gateway.h"
#include "core/plugins.h"
#include "plugins/messageLogger/logger.h"

extern void vp_log(const char* fmt, ...);
using json = nlohmann::json;

namespace {

// Builds the frame and hands it to Phoenix as if the gateway had sent it. Returns whether it did.
bool inject(const std::string& frame, const char* what) {
    if (!gateway_can_inject()) return false;
    if (frame.empty()) { vp_log("MessageLogger: %s: message no longer cached", what); return false; }
    gateway_inject(frame);
    return true;
}

std::string arg_id(const json& args) {
    if (args.empty()) return {};
    return args[0].is_string() ? args[0].get<std::string>() : args[0].dump();
}

// Helpers for index.tsx (VencordNative.pluginHelpers.MessageLogger):

// toggleHighlight(messageId): Vencord's "Toggle Deleted Highlight" (it toggles a CSS class).
json toggle_highlight(const json& args) {
    return inject(msglog_toggle_highlight(arg_id(args)), "toggle highlight");
}

// clearHistory(messageId): Vencord's clearMessageHistory (drops the edit history; a deleted
// message leaves the chat).
json clear_history(const json& args) {
    return inject(msglog_clear_history(arg_id(args)), "clear history");
}

// historyIds(channelId): the cached messages of a channel that have history (deleted or edited).
json history_ids(const json& args) {
    return msglog_history_ids(arg_id(args));
}

// ownDelete(messageId): the user is deleting the message (see index.tsx's httpRequest).
json remember(const json& args) {
    if (args.is_array() && !args.empty()) msglog_remember(args[0]);
    return nullptr;
}

json own_delete(const json& args) {
    msglog_mark_own_delete(arg_id(args));
    return nullptr;
}

} // namespace

static NativeHelper h1{"MessageLogger", "toggleHighlight", toggle_highlight};
static NativeHelper h2{"MessageLogger", "clearHistory", clear_history};
static NativeHelper h3{"MessageLogger", "historyIds", history_ids};
static NativeHelper h4{"MessageLogger", "ownDelete", own_delete};
static NativeHelper h5{"MessageLogger", "remember", remember};
