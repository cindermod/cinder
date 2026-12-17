#pragma once
#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>
#include "json.hpp"

struct MsgLogStats {
    size_t cached = 0, in_cache = 0, deletes_logged = 0, deletes_uncached = 0, edits_logged = 0, parse_errors = 0,
           frames_rewritten = 0;
};

void msglog_open(const std::filesystem::path& path);
bool msglog_wants(const std::string& t);
// t = gateway event name, p/n = raw JSON of the whole frame.
// Returns a replacement frame for Phoenix to parse instead, or "" to leave it alone.
std::string msglog_on_event(const std::string& t, const uint8_t* p, size_t n);
MsgLogStats msglog_stats();
// True once the paint hook is live: rewrite with invisible line markers (Vencord look)
// instead of the text-only "-# (edited)" / "deleted" lines.
void msglog_set_styled(bool on);
// MESSAGE_UPDATE dispatch frame for a cached message with the given content, "" if not cached.
std::string msglog_update_frame(const std::string& id, const std::string& content);

// The cached message as Discord sent it (content without Cinder's markers) plus Vencord's
// MessageLogger fields: "deleted" and "editHistory" [{content, ...}]. "" if not cached.
std::string msglog_message_json(const std::string& id);

// Context menu support (Vencord: "Toggle Deleted Highlight" / "Clear Message History").
struct MsgLogMenuState {
    bool cached = false, deleted = false, edited = false, highlight_off = false;
};
MsgLogMenuState msglog_menu_state(const std::string& id);
// Flips the deleted highlight of a deleted message; returns the MESSAGE_UPDATE to inject ("" if none).
std::string msglog_toggle_highlight(const std::string& id);
// Forgets the logged history: a deleted message really goes away (MESSAGE_DELETE), an edited one
// shows only its current text (MESSAGE_UPDATE). Returns the frame to inject ("" if none).
std::string msglog_clear_history(const std::string& id);
// Cached messages of a channel that are deleted or have edit history (Vencord: the channel menu's
// "Clear Message Log" shows when there are any).
std::vector<std::string> msglog_history_ids(const std::string& channel_id);
// The user is deleting this message (seen in the outgoing REST request). Phoenix drops its own
// copy when the request succeeds, so the gateway's MESSAGE_DELETE is turned into a MESSAGE_CREATE
// that adds the message back, marked deleted, instead of a MESSAGE_UPDATE of a message it no
// longer has.
void msglog_mark_own_delete(const std::string& id);
// Messages Phoenix loaded over REST (channel history): cached like gateway messages, so their
// deletes and edits are logged too (Vencord's logger sees every message in MessageStore).
void msglog_remember(const nlohmann::json& messages);
