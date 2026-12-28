// A plugin's page in place of a channel's chat (js/@api/ChatPages.js): messages, message box and placeholders are not
// there, the channel's header and the member list stay.
//
// chat_body(out, ChatPaneView, window, cx) builds what a chat pane shows under the header, and the pane's render hands its
// element on (scanner/src/finders/chat.rs). Where a plugin has a page for the pane's channel, Phoenix's function isn't
// called: nothing of the chat is in the window then. So there is no message box that keys could reach and nothing that
// moves, and a screen reader finds the page and nothing else.
//
// Discord also has a way to a message box without the focus: what is typed or pasted while nothing has it goes to the open
// chat's (composer_type_target says which), drawn or not. A covered one is no answer there, else a few letters would wait
// in its draft.
//
// A forum and a media channel have a page of their own in place of a chat pane: forum_page(out, view, window, cx) builds all
// of it under the channel's header (search, sorting, posts). Where only that isn't found, chats still have pages.
//
// While no plugin has pages, all this costs is a look at the pane's channel. Otherwise the plugins are asked about a
// channel once, when a pane begins to show it, and js/cinder/ui.js keeps the answer in the slot "chat:<channel id>". That
// slot changes without Phoenix knowing: the pane that shows it is drawn again then (chat_page_frame).
#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include "MinHook.h"
#include "core/features.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "json.hpp"
#include "platform/linux/chat_panes.h"
#include "ui/native_page.h"

std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);
void ui_inject_pane_covered(const void* pane, void* window, void* cx);
void modal_redraw_chat();                                                         // ui/modal.cpp
void cinder_js_chat_channels(const std::string& ids);                             // core/js.cpp

namespace {

using ChatBody = void* (*)(void* out, void* pane, void* window, void* cx);
ChatBody g_body = nullptr;
// The same arguments, but out gets the element itself (a div) and not an AnyElement.
using ForumPage = void* (*)(void* out, void* view, void* window, void* cx);
ForumPage g_forum = nullptr;
size_t g_forum_channel = 0;          // where a forum's view has its channel's id
std::atomic<bool> g_forums{false};   // that hook is in
// Option<(Entity<RichTextState>, flag, flag)>: the message box's id first, 2 in the last byte for None
constexpr size_t kTargetNone = 0x21;
using TypeTarget = void* (*)(void* out, void* workspace, void* window, void* cx);
TypeTarget g_target = nullptr;
void (*g_handle_drop)(void* handle) = nullptr;
size_t g_composer = 0;               // where a pane has its message box's handle, whose id is first
std::atomic<bool> g_on{false};       // the hook is in and pages can be drawn
std::atomic<bool> g_never{false};    // they can't, or can't any more
std::atomic<bool> g_wanted{false};   // a plugin has pages (JS)
ChatPanes g_panes;                   // UI thread only, as all below

std::string slot_of(uint64_t channel) { return "chat:" + std::to_string(channel); }
// A page keeps how far it was scrolled while its pane shows that channel.
std::string scroll_key(const ChatPanes::Pane& p) { return "chat:" + std::to_string(p.view) + ":" + std::to_string(p.channel); }

void covered_no_more(ChatPanes::Pane& p) {
    if (!p.shown) return;
    p.shown = nullptr;
    native_tree_area_closed(scroll_key(p));
}

bool build(const std::string& key, const nlohmann::json& page, void* out, bool as_div, void* app, void* window) {
    SEH_TRY {
        return native_tree_build_area(key, page, out, as_div, app, window, &ui_inject_add_press);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// Whether a plugin's page for this channel is in `out` now: else Phoenix's function has to write there. composer: the entity
// id of the message box that goes with it, 0: there is none.
bool page_instead(uint64_t channel, uint64_t composer, void* out, bool as_div, void* window, void* cx) {
    const uint64_t view = ((const uint64_t*)cx)[1];   // the view's Context: the App, then which view it is
    ChatPanes::Pane& p = g_panes.note(view, channel, covered_no_more);
    if (!channel || !g_wanted.load(std::memory_order_acquire)) {
        covered_no_more(p);
        return false;
    }
    if (!p.asked) {
        p.asked = true;
        cinder_js_chat_channels(g_panes.channels());
    }
    auto page = ui_inject_slot(slot_of(channel));
    if (page && page->is_object() && g_on.load(std::memory_order_relaxed)) {
        if (build(scroll_key(p), *page, out, as_div, *(void**)cx, window)) {
            p.shown = std::move(page);
            p.composer = composer;
            g_panes.any_shown = true;
            return true;
        }
        g_on = false;
        g_never = true;
        native_tree_set_window(nullptr);
        native_tree_set_context(nullptr, nullptr);
        cinder_feature_try("slot.chat", [] { return false; });
        vp_log("chat pages: building one faulted, they are off");
    }
    covered_no_more(p);
    return false;
}

void* hook_chat_body(void* out, uint8_t* pane, void* window, void* cx) {
    // Option<ChannelId>, as Phoenix's function begins
    const uint64_t channel = pane[0] == 1 ? *(const uint64_t*)(pane + 8) : 0;
    if (!page_instead(channel, *(const uint64_t*)(pane + g_composer), out, false, window, cx)) return g_body(out, pane, window, cx);
    ui_inject_pane_covered(pane, window, cx);
    return out;
}

void* hook_forum_page(void* out, uint8_t* view, void* window, void* cx) {
    return page_instead(*(const uint64_t*)(view + g_forum_channel), 0, out, true, window, cx) ? out : g_forum(out, view, window, cx);
}

void* hook_type_target(uint8_t* out, void* workspace, void* window, void* cx) {
    void* r = g_target(out, workspace, window, cx);
    if (out[kTargetNone] != 2 && g_panes.covers(*(const uint64_t*)out)) {
        g_handle_drop(out);
        out[kTargetNone] = 2;
    }
    return r;
}

}  // namespace

void chat_page_install() {
    g_never = true;
    g_handle_drop = (void (*)(void*))cinder_symbol_opt("composer_handle_drop");
    const int64_t composer = cinder_field_opt("chat_composer", 0);
    const bool found = cinder_symbol_opt("chat_body") && cinder_symbol_opt("composer_type_target") && g_handle_drop && composer >= 0x100 && composer < 0x10000 && !(composer & 7);
    if (!found || !native_page_ready()) {
        vp_log("chat pages: the chat pane is not found on this build, plugins can't put a page there");
        return;
    }
    g_composer = (size_t)composer;
    // The message box first: without that a page would leave it open to what is typed.
    if (!cinder_hook("composer_type_target", (void*)&hook_type_target, (void**)&g_target) || !cinder_hook("chat_body", (void*)&hook_chat_body, (void**)&g_body)) {
        vp_log("chat pages: hook failed, plugins can't put a page in place of a chat");
        return;
    }
    const int64_t channel = cinder_field_opt("forum_channel", 0);
    if (channel >= 0x100 && channel < 0x10000 && !(channel & 7)) {
        g_forum_channel = (size_t)channel;
        g_forums = cinder_symbol_opt("forum_page") && cinder_hook("forum_page", (void*)&hook_forum_page, (void**)&g_forum);
    }
    if (!g_forums) vp_log("chat pages: a forum's page is not found on this build, plugins can't put one there");
    g_never = false;
    g_on = true;
}
bool chat_page_on() { return g_on; }
// The same from the JS thread, where a plugin may ask before the hooks are in: then nothing speaks against it.
bool chat_page_may() { return !g_never; }
bool chat_page_may_forums() { return !g_never && (g_forums || !g_on); }

// From the JS thread: whether any plugin has pages. The panes on the screen are asked about then.
void chat_page_want(bool on) {
    if (g_wanted.exchange(on, std::memory_order_acq_rel) != on) modal_redraw_chat();
}

// UI thread, before a frame (ui/modal.cpp): notify(view) for each pane that shows something else than it should.
void chat_page_frame(void (*notify)(void* app, uint64_t view), void* app) {
    const bool wanted = g_wanted.load(std::memory_order_acquire) && g_on;
    for (ChatPanes::Pane& p : g_panes.all()) {
        if (!p.view || !p.channel) continue;
        if (!wanted) p.asked = false;
        if (wanted ? !p.asked || ui_inject_slot(slot_of(p.channel)) != p.shown : p.shown != nullptr) notify(app, p.view);
    }
}

// UI thread, each frame: whether a page's scrollbar is out of date, for the panes that show one. Phoenix draws the pane
// again when somebody scrolls in it, but not once it has measured a page for the first time.
bool chat_page_scrolled(void (*notify)(void* app, uint64_t view), void* app) {
    if (!g_panes.any_shown) return false;
    bool any = false, stale = false;
    for (ChatPanes::Pane& p : g_panes.all()) {
        if (!p.shown) continue;
        any = true;
        if (native_tree_area_stale(scroll_key(p))) { notify(app, p.view); stale = true; }
    }
    g_panes.any_shown = any;
    return stale;
}
