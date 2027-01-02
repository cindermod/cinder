#pragma once
// Plugin elements in Phoenix's UI at fixed slots (ui/ui_inject.cpp, js/cinder/ui.js).
#include <cstdint>
#include <string>

// Hooks the slot sites found on this build. Call after native_page_init.
bool ui_inject_install(uint8_t* exe);
// From the JS thread: a slot's description (JSON, see js/cinder/ui.js), "" to remove it.
void ui_inject_set(const std::string& slot, const std::string& json);
// From the JS thread: the pointer left the window, no plugin element is hovered any more.
void ui_inject_hover_end();
// Clicks on plugin elements: (click id, button 0 left / 2 right).
void ui_inject_set_click_listener(void (*fn)(uint64_t id, int button));
// The keys held now, asked during a click: 1 ctrl, 2 shift, 4 alt, 8 the Windows key. Always 0 on macOS.
int ui_inject_held_mods();
// From a message row's render (ui/click_actions.cpp): the slot "message:<id>" below the row.
void ui_inject_message(void* sret, uint64_t message_id);
// From a DM row's render (ui/dm_row.cpp): the slot "dm-top:<channel id>" above the row.
void ui_inject_dm(void* sret, uint64_t channel_id);
// The height (px) the slot "dm-top:<channel id>" takes: 0 when it is empty, -1 when its height is not
// fixed (the DM list declares row heights, so ui/dm_row.cpp draws only fixed-height slots there).
float ui_inject_dm_height(uint64_t channel_id);
// The plugin element site Phoenix is building on this thread ("typing", "account_panel", ...), or
// nullptr outside them.
const char* ui_inject_current_site();
// Whether the site that hosts the hover tooltips (ui/tooltip.cpp: the server list's Home button) is
// hooked on this build.
bool ui_inject_tip_host();
// The open message box's text, as of the last time the chat bar was built ("" before that).
std::string ui_inject_draft();
std::string ui_inject_draft_in(uint64_t channel);   // that of the chat with this channel open, if two are
bool ui_inject_chat_unsure();                      // a press was in one of two chats, and not certain in which
// Adds text at the end of the open message box (applied on the UI thread at the next chat bar
// build, within 2 s or not at all).
bool ui_inject_can_write_draft();
bool ui_inject_append_draft(const std::string& text, const std::string& expected_channel);
// Replaces the open message box's text with `text` if it still holds `expected` (the next frame).
bool ui_inject_replace_draft(const std::string& expected, const std::string& text, const std::string& expected_channel);
// Called (from the UI thread) when the message box becomes empty or stops being empty.
void ui_inject_set_draft_listener(void (*fn)(bool empty));
// Called (UI thread) when the channel of the open chat pane changes, as the chat bar is built; never
// with 0. Phoenix opens a channel from its cache without any request Cinder could see, so this is
// how SelectedChannelStore knows it. With a thread beside its channel: when the pane in use changes
// (ui/chat_panes.h). pointed: somebody only points at something of Cinder's in that pane.
void ui_inject_set_channel_listener(void (*fn)(uint64_t channel, bool pointed));
void ui_inject_channel_again();   // the pane that is drawn next says its channel, also when it is the one it said last
