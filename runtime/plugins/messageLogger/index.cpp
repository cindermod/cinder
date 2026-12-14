// MessageLogger: temporarily logs deleted and edited messages (Vencord's MessageLogger).
//   logger.cpp  gateway side: caches messages, rewrites MESSAGE_DELETE/UPDATE frames so
//               Phoenix keeps showing deleted text and edit history, logs to msglog.jsonl
//   render.cpp  paint side: recolors the marked words (deleted = red, history = faded)
//   index.cpp   definition, settings and the message context menu items
#include "core/context_menu.h"
#include "core/gateway.h"
#include "core/plugins.h"
#include "plugins/messageLogger/logger.h"

extern void vp_log(const char* fmt, ...);

namespace {

// Same list and ids as Vencord (src/plugins/messageLogger/index.tsx).
const char* const kButtonsToRemove[] = {"edit", "reply", "forward", "thread", "pin", "delete",
                                        "mark-unread", "apps", "bookmark", "reminder"};
constexpr const char* REMOVE_HISTORY_ID = "ml-remove-history";
constexpr const char* TOGGLE_DELETE_STYLE_ID = "ml-toggle-style";

void inject(const std::string& frame, const char* what) {
    if (frame.empty()) { vp_log("MessageLogger: %s: message no longer cached", what); return; }
    gateway_inject(frame);
}

void message_menu(MessageMenu& m) {
    if (!gateway_can_inject()) return;
    std::string id = std::to_string(m.message_id);
    MsgLogMenuState st = msglog_menu_state(id);
    if (!st.cached || (!st.deleted && !st.edited)) return;
    if (st.deleted) {
        for (const char* b : kButtonsToRemove) m.hide.push_back(b);
        m.add.push_back({TOGGLE_DELETE_STYLE_ID, "Toggle Deleted Highlight", "Eye", false,
                         [](uint64_t mid) { inject(msglog_toggle_highlight(std::to_string(mid)), "toggle highlight"); }});
    }
    m.add.push_back({REMOVE_HISTORY_ID, "Clear Message History", "Clock", true,
                     [](uint64_t mid) { inject(msglog_clear_history(std::to_string(mid)), "clear history"); }});
}

// Vencord's channel menu item: forgets the logged history of every cached message in the channel.
void channel_menu(const std::string& nav, uint64_t channel, uint64_t, std::vector<MenuItem>& add) {
    if ((nav != "channel-context" && nav != "gdm-context") || !gateway_can_inject()) return;
    std::string id = std::to_string(channel);
    if (msglog_history_ids(id).empty()) return;
    add.push_back({"vc-ml-clear-channel", "Clear Message Log", "Clock", true, [id](uint64_t) {
        for (const std::string& mid : msglog_history_ids(id)) inject(msglog_clear_history(mid), "clear history");
    }});
}

void start() {
    context_menu_add_message_patch("MessageLogger", message_menu);
    context_menu_add_nav_patch("MessageLogger", channel_menu);
}

} // namespace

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
        .start = start,
    };
    return def;
}
