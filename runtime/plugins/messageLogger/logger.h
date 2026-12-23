// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>
#include "core/gateway_events.h"
#include "json.hpp"

struct MsgLogStats {
    size_t cached = 0, in_cache = 0, deletes_logged = 0, deletes_uncached = 0, edits_logged = 0, parse_errors = 0,
           frames_rewritten = 0, outgoing_stripped = 0;
};

void msglog_open(const std::filesystem::path& path);
bool msglog_wants(const std::string& t);
// t = gateway event name, frame = raw JSON of the whole frame.
// Returns a replacement frame for Phoenix to parse instead, or "" to leave it alone.
std::string msglog_on_event(const std::string& t, GatewayText& frame);
inline std::string msglog_on_event(const std::string& t, const uint8_t* p, size_t n) { GatewayText f(p, n); return msglog_on_event(t, f); }
MsgLogStats msglog_stats();
// True once the paint hook is live: a deleted message's words get invisible red markers (Vencord
// look); without it its content stays as it was and index.tsx draws a "deleted" label.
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
// Flips the deleted highlight of a deleted message; returns the MESSAGE_UPDATE to inject ("" if none
// is needed: without the paint hook the highlight is index.tsx's label).
std::string msglog_toggle_highlight(const std::string& id);
// Forgets the logged history at once (the drawn history and label go on the next draw). A deleted
// message leaves the chat where Cinder can inject frames (can_remove): returns the MESSAGE_DELETE.
// Elsewhere (macOS) it only loses its edit history and stays marked deleted. An edited one needs a
// frame only if the editsInContent fallback wrote its history into the content. "" if none.
std::string msglog_clear_history(const std::string& id, bool can_remove = true);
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
// The same from the answer to a request, read on Cinder's background thread (core/js.cpp cinder_js_http): whether
// this one is asked for ("res:GET /channels/:id/messages" while the plugin is on), and its text.
bool msglog_wants_http(const std::string& key);
void msglog_on_http(int status, std::shared_ptr<const std::string> body);
// Messages of a channel with logged history, for drawing it (index.tsx's message accessory):
// JSON {id: {edits: [{content, timestamp}], deleted, label}}. edits is empty where the
// editsInContent fallback already wrote them into the content; label: draw "deleted" (the paint
// hook's red is not in the content and the highlight is on).
std::string msglog_entries_json(const std::string& channel_id);
// Outgoing message bodies (PATCH /channels/:id/messages/:id, POST /channels/:id/messages): if the
// content holds text Cinder wrote into a message (the fallback's history prefix, or a whole
// rewritten content), exactly that is taken out. Returns the new JSON body, "" to leave it alone.
std::string msglog_guard_outgoing(const std::string& method, const std::string& path, const std::string& body);
// Sends a frame to Phoenix as if the gateway had sent it (native.cpp on Windows; none on macOS,
// where clearing a deleted message's history forgets it but cannot take the row away).
void msglog_set_injector(bool (*inject)(const std::string& frame), bool (*can_inject)());
