// Plugin elements in Phoenix's own UI (Vencord's ServerListAPI and the like).
//
// js/cinder/ui.js renders each slot's elements into a JSON description and sends it here when it
// changes. A slot is a place in Phoenix's UI: a Phoenix function that builds that part of the
// window and returns it by value (through its sret pointer). Cinder hooks the function and, after
// it returns, wraps the result in a column with the slot's elements before or after it
// (native_tree_wrap). Nothing is changed while a slot is empty.
//
// Each site is checked like every other hook: the symbol map first, else a fixed RVA whose first
// 16 bytes must match this build. A site that is not found leaves its slot empty.
#include <windows.h>
#include "core/features.h"
#include "core/seh.h"
#include <algorithm>
#include <atomic>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <vector>
#include <string>
#include <string_view>
#include "MinHook.h"
#include "json.hpp"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/node_slots.h"
#include "ui/pane_list.h"
#include "ui/ui_inject.h"
#include "ui/chat_panes.h"
#include "ui/hover_colors.h"
#include "ui/tooltip.h"
#include "core/drawn_messages.h"
#include "core/log.h"
#include "core/settings.h"
#include "core/hook_batch.h"
void click_actions_two_chats(bool two);
bool click_actions_add_chat_press(void* any, uint64_t id, void (*handler)(uint64_t id, bool sure));
bool modal_any_open();   // ui/modal.cpp
bool click_actions_add_press(uint8_t* div, uint64_t id, void (*handler)(uint64_t id, int button, uint64_t clicks));
bool click_actions_wrap_context(void* sret, float height, uint64_t id, void (*handler)(uint64_t id, int button, uint64_t clicks));
bool click_actions_overlay_context(void* div, float height, uint64_t id, void (*handler)(uint64_t id, int button, uint64_t clicks));
bool click_actions_add_hover(uint8_t* div, uint64_t id, void (*handler)(uint64_t id, bool on));
void click_actions_hover_end();
bool click_actions_hovered(uint64_t id);
static void redraw_slot(const std::string& name, bool from_event = false);

namespace {

std::mutex g_mu;
// std::less<> lets find() take the const char* names the hooks pass, without building a string.
std::map<std::string, std::shared_ptr<const nlohmann::json>, std::less<>> g_slots;
// The slots Phoenix's hooks ask for: they run on the UI thread every frame (once per server list
// item, per chat bar button, ...), so which of these are set is kept in a mask read without the
// lock, and an unset one costs a few string compares.
const char* const kHookSlots[] = {"serverlist-above", "accountpanel-above", "account-panel:context", "typing-above",
                                  "typing-below", "settings-footer", "chatbar-buttons", "channel-toolbar", "memberlist-above"};
std::atomic<uint32_t> g_hook_slots{0};
int hook_slot_bit(std::string_view name) {
    for (int i = 0; i < (int)(sizeof kHookSlots / sizeof kHookSlots[0]); i++)
        if (name == kHookSlots[i]) return i;
    return -1;
}
void (*g_click)(uint64_t, int) = nullptr;
std::atomic<bool> g_failed{false};

std::atomic<int> g_message_slots{0};   // slots named "message:<id>"
std::atomic<int> g_bar_slots{0};       // slots named "chatbar-buttons:<channel id>"
std::atomic<int> g_dm_slots{0};        // slots named "dm-top:<channel id>"
std::atomic<bool> g_message_top{false};  // the slot "message-top" (elements above messages wanted)

std::shared_ptr<const nlohmann::json> slot(const char* name) {
    int bit = hook_slot_bit(name);
    if (bit >= 0 && !(g_hook_slots.load(std::memory_order_relaxed) & (1u << bit))) return nullptr;
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_slots.find(std::string_view(name));
    return it == g_slots.end() ? nullptr : it->second;
}

void on_press(uint64_t id, int button, uint64_t) {
    if (native_page_press(id, button)) return;   // the settings pages' own links
    native_tree_report_typing();
    if (g_click) g_click(id, button);
}
// The chat pane whose bar is being built on this thread (ChatPanes' place), -1 for none. A button there is its pane's: the
// pane somebody points at or clicks in is the one in use, before JavaScript hears of it.
thread_local int t_chat_pane = -1;
struct InChatPane {   // for as long as the pane's bar is built, and not a moment more
    InChatPane(int place, uint16_t opened);
    ~InChatPane() { t_chat_pane = -1; }
    InChatPane(const InChatPane&) = delete;
    InChatPane& operator=(const InChatPane&) = delete;
};
bool use_pane(int place, uint16_t opened, bool click);
// There is one handler for all presses and one for hovering (ui/click_actions.cpp), so an element says itself whose it is:
// its id has kPaneMark + the pane's place on top, then the number of that opening (ChatPanes::Pane::opened), then
// JavaScript's id. A pane that was closed, or shows another channel, since the element was drawn: nothing happens.
// (The settings pages' ids are marked 0xC1DE there, native_page.cpp.)
constexpr uint64_t kPaneMark = 0x50;
constexpr int kOpenedBit = 40;
thread_local uint16_t t_chat_opened = 0;
InChatPane::InChatPane(int place, uint16_t opened) { t_chat_pane = place; t_chat_opened = opened; }
uint64_t pane_id(uint64_t id) {
    return t_chat_pane < 0 || id >> kOpenedBit ? id : (kPaneMark + t_chat_pane) << 56 | (uint64_t)t_chat_opened << kOpenedBit | id;
}
struct OfPane { int place = -1; uint16_t opened = 0; };
OfPane take_pane(uint64_t& id) {   // `id` is JavaScript's again
    const uint64_t mark = id >> 56;
    if (mark < kPaneMark || mark >= kPaneMark + ChatPanes::kMax) return {};
    const OfPane of{(int)(mark - kPaneMark), (uint16_t)(id >> kOpenedBit)};
    id &= (1ull << kOpenedBit) - 1;
    return of;
}
void on_element_press(uint64_t id, int button, uint64_t clicks) {
    if (const OfPane of = take_pane(id); of.place >= 0 && !use_pane(of.place, of.opened, true)) return;
    on_press(id, button, clicks);
}
void add_press(uint8_t* div, uint64_t id) { click_actions_add_press(div, pane_id(id), &on_element_press); }
std::atomic<bool> g_chat_unsure{false};   // a press was in one of two chats, and not certain in which
void on_chat_press(uint64_t id, bool sure) {
    const OfPane of = take_pane(id);
    if (of.place < 0 || modal_any_open()) return;   // (under a window of Cinder's it isn't a press in the chat)
    if (!sure) g_chat_unsure = true;
    else if (use_pane(of.place, of.opened, true)) g_chat_unsure = false;
}
HoverColors g_hover_colors;   // under g_mu
void on_hover(uint64_t id, bool on) {   // to JS as buttons 3 (enter) and 4 (leave)
    if (native_page_hover(id, on)) return;
    std::string in;   // the slot to redraw, for an element that changes colour
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (const std::string* s = g_hover_colors.slot(id)) in = *s;
    }
    if (!in.empty()) redraw_slot(in, true);
    if (g_click) g_click(id, on ? 3 : 4);
}
void on_element_hover(uint64_t id, bool on) {
    if (const OfPane of = take_pane(id); of.place >= 0 && on && !use_pane(of.place, of.opened, false)) return;
    on_hover(id, on);
}

bool wrap_guarded(void* any, const nlohmann::json* node, bool after, bool horizontal = false) {
    SEH_TRY {
        return native_tree_wrap(any, *node, after, &add_press, horizontal);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// sret result -> [before slot] result [after slot]
void decorate(void* sret, const char* before, const char* after, bool horizontal = false) {
    if (g_failed || !sret || !native_page_ready()) return;
    for (int i = 0; i < 2; i++) {
        const char* name = i == 0 ? before : after;
        if (!name) continue;
        auto node = slot(name);
        if (!node || !node->is_object()) continue;
        if (!wrap_guarded(sret, node.get(), i == 1, horizontal)) {
            g_failed = true;
            vp_log("ui: building slot %s faulted, plugin elements off", name);
            return;
        }
    }
}

// Sites: a Phoenix function returning an element through sret (rcx). The detour forwards rdx, r8,
// r9 and eight stack arguments unchanged.
struct Site {
    const char* name;      // symbol name in vp-symbols.json: "ui_site_<name>"
    const char* before;    // slot drawn above the element, or nullptr
    const char* after;     // slot drawn below it
    bool (*only)(void* a1, void* a2);   // nullptr: always; else only when it returns true
    // Right-clicks on the element itself go to JS (cinder/ui addElementContextMenu) while the
    // pseudo-slot "<context>:context" is set, as click id kElementIdBase + the site's index. The
    // element is absolutely positioned at the bottom of its parent, context_height tall.
    const char* context = nullptr;
    float context_height = 0;
    // Hosts the hover tooltips of icons drawn in text (ui/tooltip.cpp): a small marker over the
    // element's top left, the element itself left in the flow (only where `only` says). One site,
    // always on screen in the main window.
    bool tip_host = false;
    bool horizontal = false;   // the slots stand left and right of the element
};
constexpr uint64_t kElementIdBase = 0x7fff0000;
using SiteFn = void* (*)(void*, void*, void*, void*, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);

// Server list (rail.rs): one item per call, (out, RailView*, index, ...). Items are a slice at
// rail+0x348 (ptr) / +0x350 (len) of {u32 kind, u32, u64}; kind 0 is the Home button. The offset
// comes from the symbol map's fields (2.0.101652: +0x358).
int64_t g_rail_items = 0x348;
bool rail_home(void* rail, void* ix) {
    SEH_TRY {
        uint8_t* r = (uint8_t*)rail;
        uint8_t* items = *(uint8_t**)(r + g_rail_items);
        size_t n = *(size_t*)(r + g_rail_items + 8), i = (size_t)ix;
        return items && i < n && *(uint32_t*)(items + i * 16) == 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

const Site kSites[] = {
    // The Home button in the server list: Vencord's ServerListRenderPosition.Above goes below it.
    // It also hosts the hover tooltips (on every build, always on screen in the main window).
    {"rail_item", nullptr, "serverlist-above", &rail_home, nullptr, 0.f, true},
    // The account panel (user_panel.rs), bottom left: elements above it (SpotifyControls' place).
    // Not on 2.0.101989 (a frame region): there the slot and the right-click layer go into its cards
    // (user_panels_child).
    {"account_panel", "accountpanel-above", nullptr, nullptr, "account-panel", 64.f},
    // The typing indicator row under the composer (chat/typing.rs; Linux since 2.0.102251: the component's
    // own function, which makes the row's node an element).
    {"typing", "typing-above", "typing-below", nullptr},
    // The User Settings sidebar's footer (nav/settings/user/footer.rs: build info, Privacy Policy,
    // Terms of Service, More): the Settings plugin's "Cinder <version> (<hash>)" goes under it,
    // where Vencord's info rows are.
    {"settings_footer", nullptr, "settings-footer", nullptr},
    // The buttons at the right of the channel header (nav/toolbar.rs "tb-toolbar": threads, notifications, pins, members):
    // plugins' buttons go before them, where Vencord's plugins put theirs.
    {"channel_toolbar", "channel-toolbar", nullptr, nullptr, nullptr, 0.f, false, true},
};
constexpr int kSiteCount = sizeof kSites / sizeof kSites[0];
int g_footer_site = -1;          // kSites index of settings_footer
bool g_account_hooked = false;   // the account_panel site is hooked (not on 2.0.101989)
bool g_account_cards = false;    // ... or its cards take the slot (user_panels_install)
bool g_footer_inline = false;   // Linux: its slot goes between the build line and the links
SiteFn g_orig[kSiteCount] = {};
bool g_hooked[kSiteCount] = {};   // MH_EnableHook succeeded (g_orig is set by MH_CreateHook alone)
thread_local const char* t_site = nullptr;   // the site whose original is running on this thread

template <int I>
void* site_hook(void* sret, void* a1, void* a2, void* a3, uint64_t s0, uint64_t s1, uint64_t s2, uint64_t s3,
                uint64_t s4, uint64_t s5, uint64_t s6, uint64_t s7) {
    const char* outer = t_site;
    t_site = kSites[I].name;
    void* r = g_orig[I](sret, a1, a2, a3, s0, s1, s2, s3, s4, s5, s6, s7);
    t_site = outer;
    static const std::string context_slot = kSites[I].context ? std::string(kSites[I].context) + ":context" : "";
    if (kSites[I].context && !g_failed && native_page_ready() && slot(context_slot.c_str())) {
        // Before the slots, so the listener covers Phoenix's element only.
        static bool context_failed = false;   // once per site: not retried every frame
        if (!context_failed && !click_actions_wrap_context(sret, kSites[I].context_height, kElementIdBase + I, &on_element_press)) {
            context_failed = true;
            vp_log("ui: wrapping %s for its context menu failed, its right-click menu is off", kSites[I].name);
        }
    }
    static const bool header = strcmp(kSites[I].name, "channel_toolbar") == 0;
    if (header && !g_failed && native_page_ready()) click_actions_add_chat_press(sret, 0, nullptr);
    bool here = !kSites[I].only || kSites[I].only(a1, a2);
    // Before the slots, so the marker sits over Phoenix's element. The others it builds are counted
    // for the tooltips' log (a server list that never builds Home leaves them without a host).
    if (kSites[I].tip_host) {
        if (here && !g_failed && native_page_ready()) tooltip_host(sret);
        else if (!here) tooltip_host_skipped();
    }
    if (I == g_footer_site && g_footer_inline) return r;   // drawn inside the footer instead
    if (here) decorate(sret, kSites[I].before, kSites[I].after, kSites[I].horizontal);
    return r;
}

template <int... I> struct Seq {};
template <int N, int... I> struct MakeSeq : MakeSeq<N - 1, N - 1, I...> {};
template <int... I> struct MakeSeq<0, I...> { using type = Seq<I...>; };
template <int... I> constexpr void* hooks_of(int i, Seq<I...>) {
    void* table[] = {(void*)&site_hook<I>...};
    return table[i];
}
void* hook_for(int i) { return hooks_of(i, typename MakeSeq<kSiteCount>::type{}); }

// The chat bar buttons (Vencord's ChatInputButtonAPI). The composer (0x6e371d5) builds its buttons
// in a fixed order of kinds, each from a builder registered for it at startup:
//   0 gift, 1 GIF, 2 sticker, 3 emoji, 4 apps, 5 send
// all called from one place with (out: Option<AnyElement>, rdx, r8, r9, one stack argument). A
// builder writes None (first qword 0) when its button is hidden. The slot "chatbar-buttons" goes
// to the left of the first button that is drawn, where Vencord unshifts its buttons. Kind 0 is
// always called first, so its hook starts a new pass.
struct ChatKind {
    const char* name;   // "ui_site_chatbar_<name>"
};
const ChatKind kChatKinds[] = {
    {"gift"},
    {"gif"},
    {"sticker"},
    {"emoji"},
    {"apps"},
    {"send"},
};
constexpr int kChatKindCount = sizeof kChatKinds / sizeof kChatKinds[0];
using ChatFn = void* (*)(void*, void*, void*, void*, uint64_t);
ChatFn g_chat_orig[kChatKindCount] = {};
void* g_chat_hooked[kChatKindCount] = {};   // the builders whose hook is in, or queued
thread_local bool t_chat_placed = false;   // this pass already has the slot
thread_local struct : OfPane { uint64_t channel = 0; } t_chat_pass;   // the pane this pass is for

void chat_decorate(void* sret, uint64_t channel) {
    if (g_failed || !native_page_ready()) return;
    if (t_chat_pane >= 0 && !click_actions_add_chat_press(sret, pane_id(0), &on_chat_press)) {
        g_failed = true;
        vp_log("ui: wrapping a message box button faulted, plugin elements off");
        return;
    }
    std::shared_ptr<const nlohmann::json> node;
    if (channel && g_bar_slots.load(std::memory_order_relaxed) > 0) {   // two chats: each has its own
        char name[48];
        snprintf(name, sizeof name, "chatbar-buttons:%llu", (unsigned long long)channel);
        node = slot(name);
    }
    if (!node) node = slot("chatbar-buttons");
    if (!node || !node->is_object()) return;
    if (!wrap_guarded(sret, node.get(), false, true)) {
        g_failed = true;
        vp_log("ui: building slot chatbar-buttons faulted, plugin elements off");
    }
}

// The message box text (Vencord's DraftStore), read while the chat bar is built: the builders get
// (out, &ChatPaneView, _, &Window, &Context), the same view pane_send gets. Its composer is the
// Entity<RichTextState> at +0x1830; Entity::read(handle, &App) gives the state, whose text is the
// String {cap, ptr, len} at +0x30, +0x50 from canary 2.0.102318 on (docs/composer-submit-research.md).
// The bar is rebuilt as the text changes (the send button follows it), so this stays current.
using EntityReadFn = uint8_t* (*)(const void* handle, void* app);
EntityReadFn g_entity_read = nullptr;
std::mutex g_draft_mu;
std::string g_draft;
void (*g_draft_listener)(bool empty) = nullptr;
constexpr size_t kHandleTypeId = 0x10;
size_t g_state_text = 0x30;        // where that String is, from state_text_at
size_t g_pane_composer = 0x1830;   // from the symbol map's fields (2.0.101652: +0x1848)
// The RichTextState TypeId Entity::read checks against (its pcmpeqb operand). The handle at
// pane+0x1830 carries its type's TypeId at +0x10, so a different pane layout is caught here and
// Cinder stays off, instead of Entity::read panicking on a wrong handle.
const uint8_t* g_composer_type = nullptr;

// Where RichTextState keeps its text, from RichTextState::set_text, which first compares the new text with it:
//   mov r8, [rdi+len]; cmp [rbp+new len], r8; jne; mov rcx, [rbp+new ptr]; mov rdx, [rdi+ptr]; call memcmp; test eax, eax
// The same instructions on 2.0.102170 and on canary 2.0.102318 to 2.0.102346. -1: not there, or not exactly once.
int state_text_at(const uint8_t* set_text) {
    constexpr int kLook = 0x200, kShape = 24;
    int at = -1;
    SEH_TRY {
        for (int i = 0; i + kShape <= kLook; i++) {
            const uint8_t* p = set_text + i;
            if (memcmp(p, "\x4c\x8b\x47", 3) || memcmp(p + 4, "\x4c\x39\x45", 3) || p[8] != 0x75 || memcmp(p + 10, "\x48\x8b\x4d", 3)
                || memcmp(p + 14, "\x48\x8b\x57", 3) || p[18] != 0xe8 || p[23] != 0x85) continue;
            const int len = p[3], ptr = p[17];
            if (at >= 0 || len >= 0x80 || ptr != len - 8 || ptr < 8) return -1;
            at = ptr - 8;
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
    return at;
}

// The releases up to 2.0.102170 have it at +0x30, whatever set_text looks like there.
bool state_text_known(const char* build) {
    int n = 0;
    return sscanf(build, "2.0.%d", &n) == 1 && n >= 101321 && n <= 102170;
}

// The text behind an &Entity<RichTextState>. False when the handle isn't one, or on a fault.
bool read_text_raw(const uint8_t* handle, void* app, const char** ptr, size_t* len) {
    SEH_TRY {
        if (!g_composer_type || memcmp(handle + kHandleTypeId, g_composer_type, 16) != 0) return false;
        uint8_t* st = g_entity_read(handle, app);
        if (!st) return false;
        *ptr = *(const char**)(st + g_state_text + 8);
        *len = *(const size_t*)(st + g_state_text + 16);
        return *len == 0 || (*ptr && *len < (1u << 20));
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool read_draft_raw(void* pane, uint64_t cx, const char** ptr, size_t* len) {
    void* app = nullptr;
    SEH_TRY { app = *(void**)cx; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
    return read_text_raw((uint8_t*)pane + g_pane_composer, app, ptr, len);
}

bool copy_guarded(char* dst, const char* src, size_t n) {
    SEH_TRY { if (n) memcpy(dst, src, n); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Writing the message box (Vencord's insertTextIntoChatInputBox): the JS thread queues the text,
// and the next chat bar build (UI thread, the pane at hand) sets the composer's text through
// App::update_entity with a closure of ours that does what Phoenix's own clear closure (0x6c2c380,
// reset_composer) does: Context<RichTextState> = {App*, weak clone of the handle}, then
// RichTextState::set_text(state, ptr, len, &ctx), then drop the clone.
using UpdateEntityFn = void (*)(void* app, const void* entity, const char* type, size_t type_len, void* env, const void* vtable);
using SetTextFn = void (*)(void* state, const char* ptr, size_t len, void* ctx);
using HandleCloneFn = void* (*)(void* out, const void* handle);
using WeakDropFn = void (*)(void* weak_ptr_field);
UpdateEntityFn g_update_entity = nullptr;
SetTextFn g_set_text = nullptr;
HandleCloneFn g_handle_clone = nullptr;
WeakDropFn g_weak_drop = nullptr;
const char kRichTextStateType[] = "mana_gpui::components::rich_text::state::RichTextState";
struct PendingText { std::string text; ULONGLONG at; uint64_t channel; const void* pane; };   // pane: the one it is for
std::vector<PendingText> g_pending;   // under g_draft_mu; appended in order, dropped after 2 s
constexpr ULONGLONG kPendingTtlMs = 2000;
// replaceDraftText's queue (kept apart from g_pending): the whole text, written only while the box
// still holds `expected`.
struct PendingReplace { std::string expected, text; ULONGLONG at; uint64_t channel; const void* pane; };

// A queued edit belongs only to its original chat. Its pane with a different or unidentified
// channel discards it immediately, even when both drafts contain the same text. Another pane
// (a thread beside the channel) leaves it alone.
constexpr bool draft_matches(uint64_t expected, uint64_t shown, ULONGLONG elapsed) {
    return expected && expected == shown && elapsed <= kPendingTtlMs;
}
std::vector<PendingReplace> g_pending_replace;   // under g_draft_mu; applied in order, dropped after 2 s

// Takes from `queue` what the pane being built has to look at, and drops what is too old.
template <class T> std::vector<T> pending_for(std::vector<T>& queue, const void* pane, ULONGLONG now) {
    std::vector<T> mine, others;
    for (T& p : queue) {
        if (p.pane == pane) mine.push_back(std::move(p));
        else if (now - p.at <= kPendingTtlMs) others.push_back(std::move(p));
    }
    queue.swap(others);
    return mine;
}

struct SetTextEnv { const std::string* text; const void* handle; uint8_t* done; };
void set_text_call(SetTextEnv* env, void* state, void* /*any entity*/, void* app) {
    struct alignas(8) { void* app; uint8_t handle[0x20]; } ctx;
    ctx.app = app;
    g_handle_clone(ctx.handle, env->handle);
    const std::string& t = *env->text;
    g_set_text(state, t.empty() ? (const char*)1 : t.data(), t.size(), &ctx);
    g_weak_drop(ctx.handle + 8);
    *env->done = 1;
}
// FnMut vtable {drop, size, align, call_once, call_mut}; the env is plain data, nothing to drop.
const void* const kSetTextVtable[5] = {nullptr, (void*)sizeof(SetTextEnv), (void*)alignof(SetTextEnv), (void*)&set_text_call, (void*)&set_text_call};

bool set_text_guarded(void* app, const void* handle, SetTextEnv* env) {
    SEH_TRY {
        g_update_entity(app, handle, kRichTextStateType, sizeof kRichTextStateType - 1, env, kSetTextVtable);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Appends the queued texts to the live text of the pane being built.
void write_pending(void* pane, uint64_t cx, uint64_t channel) {
    std::string add;
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        if (g_pending.empty()) return;
        ULONGLONG now = GetTickCount64();
        for (auto& p : pending_for(g_pending, pane, now)) if (draft_matches(p.channel, channel, now - p.at)) add += p.text;
    }
    if (add.empty() || !g_update_entity || !g_set_text || !g_handle_clone || !g_weak_drop || !g_entity_read || !pane || !cx) return;
    const char* p = nullptr;
    size_t n = 0;
    if (!read_draft_raw(pane, cx, &p, &n)) return;
    std::string text(n, '\0');
    if (!copy_guarded(text.data(), p, n)) return;
    text += add;
    uint8_t done = 0;
    SetTextEnv env{&text, (uint8_t*)pane + g_pane_composer, &done};
    void* app = *(void**)cx;
    if (!set_text_guarded(app, env.handle, &env) || !done) {
        g_set_text = nullptr;
        vp_log("ui: writing the message box failed, insertTextIntoChatInputBox falls back to the clipboard");
    }
}

// Applies the queued replacements to the live text of the pane being built (after write_pending).
void write_pending_replace(void* pane, uint64_t cx, uint64_t channel) {
    std::vector<PendingReplace> todo;
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        if (g_pending_replace.empty()) return;
        todo = pending_for(g_pending_replace, pane, GetTickCount64());
    }
    if (todo.empty() || !g_update_entity || !g_set_text || !g_handle_clone || !g_weak_drop || !g_entity_read || !pane || !cx) return;
    const char* p = nullptr;
    size_t n = 0;
    if (!read_draft_raw(pane, cx, &p, &n)) return;
    std::string text(n, '\0');
    if (!copy_guarded(text.data(), p, n)) return;
    const std::string before = text;
    ULONGLONG now = GetTickCount64();
    for (auto& r : todo) {
        if (!draft_matches(r.channel, channel, now - r.at)) continue;
        if (text == r.expected) text = r.text;
        else vp_log("ui: the message box changed before a plugin's replaceDraftText, left as it is");
    }
    if (text == before) return;
    uint8_t done = 0;
    SetTextEnv env{&text, (uint8_t*)pane + g_pane_composer, &done};
    void* app = *(void**)cx;
    if (!set_text_guarded(app, env.handle, &env) || !done) {
        g_set_text = nullptr;
        vp_log("ui: writing the message box failed, insertTextIntoChatInputBox falls back to the clipboard");
    }
}

// What the pane's message box has. False: not known.
bool read_box(void* pane, uint64_t cx, std::string* out) {
    if (!g_entity_read || !pane || !cx) return false;
    const char* p = nullptr;
    size_t n = 0;
    if (!read_draft_raw(pane, cx, &p, &n)) {
        g_entity_read = nullptr;
        cinder_feature_try("composer.text", [] { return false; });   // (health.json and the plugins' pages say it too)
        vp_log("ui: the message box is not where Cinder expects it on this build (or faulted), DraftStore off");
        return false;
    }
    out->assign(n, '\0');
    return copy_guarded(out->data(), p, n);
}
void note_draft(std::string text) {
    // Empty as the chat bar props mean it: nothing but whitespace.
    auto blank = [](const std::string& s) { return s.find_first_not_of(" \t\r\n") == std::string::npos; };
    bool was_empty, empty = blank(text);
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        if (g_draft == text) return;
        was_empty = blank(g_draft);
        g_draft.swap(text);
    }
    if (was_empty != empty && g_draft_listener) g_draft_listener(empty);
}
void read_draft(void* pane, uint64_t cx) {
    std::string text;
    if (read_box(pane, cx, &text)) note_draft(std::move(text));
}

}  // namespace
void modal_capture(void* window, void* app);   // ui/modal.cpp
#ifdef _WIN32
bool modal_refresh_views();                     // ui/modal.cpp
void modal_refresh_bar();                       // ui/modal.cpp
#endif
#ifdef __linux__
void modal_redraw_note_pane(void* cx);          // ui/modal.cpp: slot changes redraw the chat bar
bool modal_redraw_pane();
bool modal_redraw_rail();                       // the server list
void modal_redraw_front();
void modal_redraw_front_from_event();
void click_actions_note_chat_bar(const uint8_t* cx, uint64_t channel);   // ui/click_actions.cpp
#endif
namespace {

// The pane's channel: Option<ChannelId> at the start of ChatPaneView, the tag byte at +0 (1 = Some)
// and the id at +8 (pane_send reads both, docs/composer-submit-research.md). Checked on Windows
// 2.0.101321 and 2.0.101652 and Linux 2.0.101686. On Windows and macOS the pane is read only when
// its composer handle carries the composer's RichTextState TypeId, as read_draft_raw checks, so a
// build whose ChatPaneView layout moved is caught before a stray value is taken for the channel.
// Linux has no entity_read_rich_text yet, so there, while the TypeId is unknown, the tag byte must
// be 0 or 1: any other value means the layout moved, and the read stays off for the session.
// Either way a value that is not a plausible snowflake is ignored.
// The pane may be built before the listener is set (Phoenix draws before the JS runtime starts, and
// does not rebuild an idle pane): the last value is kept and reported when the listener is set.
std::atomic<void (*)(uint64_t, bool)> g_channel_listener{nullptr};
std::atomic<uint64_t> g_pane_channel{0};   // of the pane in use; written on the UI thread only
ChatPanes g_panes;                         // under g_draft_mu
std::atomic<bool> g_channel_again{false};   // ui_inject_channel_again

bool g_pane_layout_bad = false;   // UI thread only

// The pane's Option<ChannelId> as read (ok false: not read, or a fault). A function of its own so
// that nothing read_channel uses afterwards is written inside the guard (core/seh.h).
struct PaneChannel { bool ok; uint8_t tag; uint64_t id; };
PaneChannel pane_channel(const uint8_t* pane) {
    SEH_TRY {
#ifdef __linux__
        if (g_composer_type && memcmp(pane + g_pane_composer + kHandleTypeId, g_composer_type, 16) != 0) return {};
#else
        if (!g_composer_type || memcmp(pane + g_pane_composer + kHandleTypeId, g_composer_type, 16) != 0) return {};
#endif
        uint8_t tag = pane[0];
        return {true, tag, tag == 1 ? *(const uint64_t*)(pane + 8) : 0};
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return {}; }
}

// Returns the channel, 0 when it is not known.
uint64_t read_channel(const uint8_t* pane) {
    if (g_pane_layout_bad) return 0;
    PaneChannel pc = pane_channel(pane);
    if (!pc.ok) return 0;
    uint8_t tag = pc.tag;
    uint64_t id = pc.id;
    if (tag > 1) {
        g_pane_layout_bad = true;
        vp_log("ui: the chat pane's channel tag is %u, not 0 or 1: its layout moved, the open channel comes from traffic only", tag);
        return 0;
    }
    if (!plausible_snowflake(id)) return 0;
    return id;
}

// The pane in use has this channel. again: it says so although it did already. pointed: somebody only points at it.
void tell_channel(uint64_t id, bool again, bool pointed = false) {
    if (id == g_pane_channel.load(std::memory_order_relaxed) && !again) return;
    static bool logged = false;
    if (!logged) { logged = true; vp_log("ui: the chat pane's channel is read (Selected stores follow it)"); }
    g_pane_channel.store(id);
    if (auto fn = g_channel_listener.load()) fn(id, pointed);
}

// A pane with this channel is drawn: its place among the panes, and whether it is the one in use.
struct PaneDraw { int slot; uint16_t opened; bool in_use; };
PaneDraw note_pane(const void* pane, uint64_t channel, const std::string* text) {
    ChatPanes::Draw d;
    uint16_t opened;
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        if (g_channel_again.exchange(false)) g_panes.title_changed();
        d = g_panes.draw(pane, channel, text, GetTickCount64());
        opened = g_panes.panes[d.slot].opened;
        click_actions_two_chats(g_panes.several());
    }
    if (d.report || d.typed) g_chat_unsure = false;
    if (d.ask) native_page_request_redraw();
    if (d.report) tell_channel(channel, true);
    return {d.slot, opened, d.in_use};
}

// Somebody points at the pane in this place, or clicks in it. False: another one is there by now.
bool use_pane(int place, uint16_t opened, bool click) {
    uint64_t channel;
    std::string text;
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        if (!g_panes.is(place, opened)) return false;
        if (!g_panes.use(place, click)) return true;
        channel = g_panes.panes[place].channel;
        text = g_panes.panes[place].text;
    }
    tell_channel(channel, true, !click);
    if (g_entity_read) note_draft(std::move(text));
    return true;
}

template <int K>
void* chat_hook(void* sret, void* a1, void* a2, void* a3, uint64_t s0) {
    if (K == 0) {
        t_chat_placed = false;
        const uint64_t channel = read_channel((const uint8_t*)a1);
        write_pending(a1, s0, channel);
        write_pending_replace(a1, s0, channel);
        std::string text;
        const bool known = read_box(a1, s0, &text);
        t_chat_pass.place = -1;
        t_chat_pass.channel = 0;
        bool in_use = true;
        if (channel) {
            const PaneDraw d = note_pane(a1, channel, known ? &text : nullptr);
            t_chat_pass.place = d.slot;
            t_chat_pass.opened = d.opened;
            t_chat_pass.channel = channel;
            in_use = d.in_use;
        }
        if (known && in_use) note_draft(std::move(text));
#ifdef __linux__
        if (s0) {   // a3 is the Window, s0 the pane's Context
            modal_redraw_note_pane((void*)s0);
            click_actions_note_chat_bar((const uint8_t*)s0, channel);
        }
#endif
        if (s0 && a3) modal_capture(a3, *(void**)s0);   // a3: the Window
    }

    void* r = g_chat_orig[K](sret, a1, a2, a3, s0);
    bool some = sret && *(void**)sret != nullptr;
    if (some && !t_chat_placed) {
        t_chat_placed = true;
        const InChatPane in(t_chat_pass.place, t_chat_pass.opened);
        chat_decorate(sret, t_chat_pass.channel);
    }
    return r;
}
template <int... I> constexpr void* chat_hooks_of(int i, Seq<I...>) {
    void* table[] = {(void*)&chat_hook<I>...};
    return table[i];
}
void* chat_hook_for(int i) { return chat_hooks_of(i, typename MakeSeq<kChatKindCount>::type{}); }

}  // namespace

#ifdef __linux__
// The settings footer on Linux: the "settings-footer" slot goes inside Discord's build line element
// ("settings-footer-version", Click to copy version), under its text and above the links, where
// Vencord's info rows are. Each line is drawn with Phoenix's own Text in the build line's
// typography variant and colour (so it follows the theme), and is added to the text the element
// copies. Two of the footer's own pieces are changed (phxpatch _lx_footer_text finds them):
//   - the call that puts the build line's row into the element (footer_version_child_call) goes to
//     footer_child, which hands it a column of that row and Cinder's lines instead;
//   - footer_copy_text (called by the footer alone) is hooked: it reads the version info whose
//     field footer_copy_field is the text the element copies (its pieces joined with " "), and
//     Cinder's lines are appended to that String first, the same way.
void* cinder_near_slot(void* origin);                                   // platform/linux/minhook.cpp
bool cinder_write_code(uint8_t* p, const uint8_t* src, size_t n);
namespace {
using ChildFn = void* (*)(void* out, void* parent, void* child);
using TextNewFn = void (*)(void* out, uint32_t variant, void* string, const void* loc);
using TextAnyFn = void (*)(void* out, void* text, const void* loc);
using CopyTextFn = void* (*)(void* out, void* info);
struct RString { size_t cap; char* ptr; size_t len; };   // Rust's String on this build
ChildFn g_foot_child = nullptr;
TextNewFn g_text_new = nullptr;
TextAnyFn g_text_any = nullptr;
CopyTextFn g_copy_text_orig = nullptr;
uint32_t g_text_variant = 0, g_text_colour = 0;
size_t g_text_colour_off = 0, g_text_bytes = 0, g_copy_field = 0;
const void* g_text_loc = nullptr;
constexpr size_t kTextMax = 0x400;

// The slot's text, one line per box: the text runs of a box joined, its child boxes after it.
void footer_lines(const nlohmann::json& n, std::vector<std::string>& out, int depth) {
    auto c = n.find("c");
    if (depth > 8 || c == n.end() || !c->is_array()) return;
    std::string line;
    for (const auto& k : *c) {
        if (!k.is_object()) continue;
        if (k.value("t", std::string()) == "text") { line += k.value("s", std::string()); continue; }
        if (!line.empty()) { out.push_back(line); line.clear(); }
        footer_lines(k, out, depth + 1);
    }
    if (!line.empty()) out.push_back(line);
}
std::vector<std::string> footer_slot_lines() {
    std::vector<std::string> lines;
    if (g_failed || !native_page_ready()) return lines;
    auto node = slot("settings-footer");
    if (node && node->is_object()) footer_lines(*node, lines, 0);
    lines.erase(std::remove(lines.begin(), lines.end(), std::string()), lines.end());
    return lines;
}

// One line as Phoenix's Text, appended to a Div. Text::new takes the String (and frees it: the
// Linux build allocates with malloc), into_any moves the Text.
bool footer_line(void* div, const char* s, size_t n) {
    char* p = (char*)native_alloc(1, n);
    if (!p) return false;
    memcpy(p, s, n);
    RString str{n, p, n};
    alignas(16) uint8_t text[kTextMax];
    alignas(16) uint8_t any[0x40];
    g_text_new(text, g_text_variant, &str, g_text_loc);
    memcpy(text + g_text_colour_off, &g_text_colour, 4);
    g_text_any(any, text, g_text_loc);
    return native_div_append(div, any);
}

bool footer_rows_guarded(void* row, const std::vector<std::string>& lines) {
    SEH_TRY {
        if (!native_div_wrap_column(row)) return false;
        for (const std::string& l : lines)
            if (!footer_line(row, l.data(), l.size())) return false;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void* footer_child(void* out, void* parent, void* row) {
    std::vector<std::string> lines = footer_slot_lines();
    if (!lines.empty() && !footer_rows_guarded(row, lines)) {
        g_failed = true;   // the row may be half built: Phoenix's call still gets a Div
        vp_log("ui: building the settings footer rows faulted, plugin elements off");
    }
    return g_foot_child(out, parent, row);
}

// "stable 694497 (881f4ee) Host 0.0.120 x64 ..." + " Cinder <hash>" per line, in Phoenix's allocator.
bool append_copy_guarded(RString* s, const std::string& add) {
    SEH_TRY {
        size_t n = s->len + add.size();
        char* p = (char*)native_alloc(1, n);
        if (!p) return false;
        if (s->len) memcpy(p, s->ptr, s->len);
        memcpy(p + s->len, add.data(), add.size());
        if (s->cap) free(s->ptr);
        *s = RString{n, p, n};
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}
void* copy_text_hook(void* out, void* info) {
    std::string add;
    for (const std::string& l : footer_slot_lines()) add += " " + l;
    if (!add.empty() && !append_copy_guarded((RString*)((uint8_t*)info + g_copy_field), add))
        vp_log("ui: adding Cinder's lines to the copied version failed");
    return g_copy_text_orig(out, info);
}

bool footer_inline_install(uint8_t* exe) {
    uint8_t* at = cinder_symbol_opt("footer_version_child_call");
    uint8_t* callee = cinder_symbol_opt("footer_version_child");
    uint8_t* copy = cinder_symbol_opt("footer_copy_text");
    g_text_new = (TextNewFn)cinder_symbol_opt("footer_text_new");
    g_text_any = (TextAnyFn)cinder_symbol_opt("footer_text_into_any");
    if (!at && !callee && !copy && !g_text_new && !g_text_any) {   // canary 2.0.102218: a footer made another way
        vp_log("ui: the settings footer has no line to add to on this build, Cinder's rows go under the footer");
        return false;
    }
    int64_t variant = cinder_field("footer_text_variant", kNoField), colour = cinder_field("footer_text_colour", kNoField);
    int64_t off = cinder_field("footer_text_colour_off", kNoField), bytes = cinder_field("footer_text_bytes", kNoField);
    int64_t loc = cinder_field("footer_text_loc", kNoField), row = cinder_field("footer_row_bytes", kNoField);
    int64_t copy_field = cinder_field("footer_copy_field", kNoField);
    if (!at || !callee || !g_text_new || !g_text_any || variant < 0 || variant > 0xffff || colour < 0 || colour > 0xff ||
        bytes <= 0 || (size_t)bytes > kTextMax || off <= 0 || off + 4 > bytes || loc <= 0 || row != (int64_t)native_div_bytes()) {
        vp_log("ui: the settings footer's text not found on this build, Cinder's rows go under the footer");
        return false;
    }
    // The call: `call rel32` or `call [rip + GOT slot]` (filled at load); its callee must be the one found.
    void* target = nullptr;
    size_t n = 0;
    if (at[0] == 0xe8) { target = at + 5 + *(const int32_t*)(at + 1); n = 5; }
    else if (at[0] == 0xff && at[1] == 0x15) { target = *(void* const*)(at + 6 + *(const int32_t*)(at + 2)); n = 6; }
    if (target != callee) {
        vp_log("ui: the settings footer's row call is not as found on this build, Cinder's rows go under the footer");
        return false;
    }
    uint8_t* thunk = (uint8_t*)cinder_near_slot(at);   // movabs rax, footer_child; jmp rax
    if (!thunk) return false;
    void* to = (void*)&footer_child;
    thunk[0] = 0x48; thunk[1] = 0xb8;
    memcpy(thunk + 2, &to, 8);
    thunk[10] = 0xff; thunk[11] = 0xe0;
    __builtin___clear_cache((char*)thunk, (char*)thunk + 12);
    g_foot_child = (ChildFn)target;
    g_text_variant = (uint32_t)variant;
    g_text_colour = (uint32_t)colour;
    g_text_colour_off = (size_t)off;
    g_text_bytes = (size_t)bytes;
    g_text_loc = exe + loc;
    // call thunk (+ nop for the GOT form's sixth byte). The footer only runs while User Settings
    // is open, never this early, so the bytes are not executing while they change.
    int32_t rel = (int32_t)(thunk - (at + 5));
    uint8_t code[6] = {0xe8, 0, 0, 0, 0, 0x90};
    memcpy(code + 1, &rel, 4);
    if (!cinder_write_code(at, code, n)) {
        vp_log("ui: patching the settings footer's row call failed, Cinder's rows go under the footer");
        return false;
    }
    g_copy_field = (size_t)copy_field;
    MH_STATUS st = copy && copy_field >= 0 && copy_field <= 0x400 && copy_field % 8 == 0 ? MH_CreateHook(copy, (void*)&copy_text_hook, (void**)&g_copy_text_orig) : MH_ERROR_FUNCTION_NOT_FOUND;
    if (st == MH_OK) st = cinder_enable_hook(copy);
    vp_log("ui: settings footer rows inside the build line (call at +%#llx), copied with it: %s",
           (unsigned long long)(at - exe), MH_StatusToString(st));
    return true;
}
}  // namespace
#endif

// The account panel on 2.0.101989 is a frame region, not a site: its builder makes a column
// "user-panels-host" (absolutely placed at the bottom left, its height set by its children) and
// puts Discord's cards in it, the first through ui_child_any(out, &host, &card)
// (user_panels_child_call, phxpatch). That call goes to user_panels_child, which first adds the
// "accountpanel-above" slot to the host as its own card, where Discord puts its voice panel.
// Nothing is added while the slot is empty. plugins.Cinder.userPanelProbe (settings.json, off by
// default) adds a fixed 60 px tinted card, to check live whether the channel list makes room for it.
// On canary 2.0.102318 the host is a node and its call child(node, &card) -> node (user_panels_child_node_call):
// the slot goes in first there too (ui/node_slots.h). The probe and the right-click layer need a Div, so they are off.
#ifdef __linux__
void* cinder_near_slot(void* origin);   // platform/linux/minhook.cpp
bool cinder_write_code(uint8_t* p, const uint8_t* src, size_t n);
#else
extern "C" LPVOID AllocateBuffer(LPVOID pOrigin);   // MinHook's buffer.c: 64 bytes within 2 GB of pOrigin
#endif
namespace {
using CardChildFn = void* (*)(void* out, void* host, void* card);
CardChildFn g_cards_child = nullptr;
const nlohmann::json kPanelProbe = {{"st", {{"h", 60}, {"fullWidth", 1}, {"bg", 0xff00ff59u}, {"radius", 8}}}};
unsigned g_probe_gen = ~0u;
bool g_probe = false;

bool panel_probe() {   // UI thread only
    unsigned gen = cinder_settings_generation();
    if (gen != g_probe_gen) {
        g_probe = cinder_setting_bool("Cinder", "userPanelProbe", false);
        g_probe_gen = gen;
    }
    return g_probe;
}

bool panel_cards_guarded(void* host, const nlohmann::json* node, bool probe) {
    SEH_TRY {
        alignas(16) uint8_t any[0x40];
        if (probe && (!native_tree_build(kPanelProbe, any, &add_press) || !native_div_append(host, any))) return false;
        if (node && (!native_tree_build(*node, any, &add_press) || !native_div_append(host, any))) return false;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

// The panel's right-click menu (addElementContextMenu("account-panel")): a layer over the account row,
// the bottom of the card just added to `host`. The voice panel and activity cards above it are left out.
void panel_context(void* host) {   // UI thread only
    static const int site = [] {
        int i = 0;
        while (i < kSiteCount && strcmp(kSites[i].name, "account_panel") != 0) i++;
        return i;
    }();
    static bool failed = false;   // not retried every frame
    if (failed || g_failed || site == kSiteCount || !native_page_ready() || !slot("account-panel:context")) return;
    if (!click_actions_overlay_context(host, kSites[site].context_height, kElementIdBase + site, &on_element_press)) {
        failed = true;
        vp_log("ui: the account panel's right-click layer failed, its right-click menu is off");
        return;
    }
    static bool told = false;
    if (!told) {
        told = true;
        vp_log("ui: right-click layer over the account panel's row is in (%.0f px)", kSites[site].context_height);
    }
}

void* user_panels_child(void* out, void* host, void* card) {
    if (!g_failed && native_page_ready()) {
        auto node = slot("accountpanel-above");
        const nlohmann::json* n = node && node->is_object() ? node.get() : nullptr;
        bool probe = panel_probe();
        if ((n || probe) && !panel_cards_guarded(host, n, probe)) {
            g_failed = true;
            vp_log("ui: building slot accountpanel-above faulted, plugin elements off");
        }
    }
    void* r = g_cards_child(out, host, card);
    panel_context(out);
    return r;
}

// Points the `call rel32` at `at` at `to`, through a near thunk. `what` is the call, for the log.
// Run at startup, before Phoenix's first frame, and after `at` was checked to be such a call.
bool redirect_call(uint8_t* at, void* to, const char* what) {
#ifdef __linux__
    uint8_t* thunk = (uint8_t*)cinder_near_slot(at);
#else
    uint8_t* thunk = (uint8_t*)AllocateBuffer(at);
#endif
    if (!thunk) {
        vp_log("ui: no memory near %s", what);
        return false;
    }
    uint8_t code[12] = {0x48, 0xb8};   // movabs rax, to; jmp rax
    memcpy(code + 2, &to, 8);
    code[10] = 0xff; code[11] = 0xe0;
    int64_t rel = (int64_t)(thunk - (at + 5));
    if (rel != (int32_t)rel) {
        vp_log("ui: the thunk of %s is out of call range", what);
        return false;
    }
    int32_t rel32 = (int32_t)rel;
#ifdef __linux__
    memcpy(thunk, code, sizeof code);
    __builtin___clear_cache((char*)thunk, (char*)thunk + sizeof code);
    uint8_t call[5] = {0xe8};
    memcpy(call + 1, &rel32, 4);
    if (!cinder_write_code(at, call, 5)) {
        vp_log("ui: patching %s failed", what);
        return false;
    }
#else
    DWORD old;
    if (!VirtualProtect(thunk, sizeof code, PAGE_EXECUTE_READWRITE, &old)) {
        vp_log("ui: the thunk of %s can't be written (%lu)", what, GetLastError());
        return false;
    }
    memcpy(thunk, code, sizeof code);
    FlushInstructionCache(GetCurrentProcess(), thunk, sizeof code);
    if (!VirtualProtect(at + 1, 4, PAGE_EXECUTE_READWRITE, &old)) {
        vp_log("ui: %s can't be written (%lu)", what, GetLastError());
        return false;
    }
    *(volatile int32_t*)(at + 1) = rel32;
    VirtualProtect(at + 1, 4, old, &old);
    FlushInstructionCache(GetCurrentProcess(), at, 5);
#endif
    return true;
}

// Where a place is made of nodes: child(node, child) -> node, where the child is an element or another node. The slot
// goes into the node first. What can't be added leaves Phoenix's own child as it is.
using NodeChildFn = uint64_t(__fastcall*)(uint64_t node, void* child);
NodeChildFn g_cards_node = nullptr, g_list_node = nullptr;
NodeSlot g_cards_slot{"accountpanel-above", "account panel", nullptr, nullptr};
NodeSlot g_list_slot{"memberlist-above", "member list", nullptr, nullptr};

uint64_t with_slot(uint64_t node, NodeSlot& slot) {
    if (!node || slot.off.load(std::memory_order_relaxed) || g_failed || !native_page_ready()) return node;
    auto tree = node_slot_for(slot, 0);
    if (!tree || !tree->is_object()) return node;
    if (uint64_t with = node_slot_add(node, slot, 0, node_slot_version(tree))) return with;
    node_slot_fail(slot, "adding the element failed");
    return node;
}
uint64_t __fastcall user_panels_child_node(uint64_t host, void* card) { return g_cards_node(with_slot(host, g_cards_slot), card); }
uint64_t __fastcall member_list_child_node(uint64_t panel, void* list) { return g_list_node(with_slot(panel, g_list_slot), list); }

// Redirects the call of such a place, when it is a `call rel32` to child. False when the map doesn't have both.
bool node_place_install(uint8_t* exe, uint8_t* at, uint8_t* child, NodeChildFn* original, NodeChildFn hook, NodeSlot& slot) {
    if (!at || !child) return false;
    if (at[0] != 0xe8 || at + 5 + *(const int32_t*)(at + 1) != child) {
        vp_log("ui: the call at +%#llx is not the one in the map, no slot goes in there", (unsigned long long)(at - exe));
        return false;
    }
    if (!node_slots_ready(slot.what)) return false;
    *original = (NodeChildFn)child;
    if (!redirect_call(at, (void*)hook, slot.what)) {
        vp_log("ui: no slot goes in at +%#llx", (unsigned long long)(at - exe));
        return false;
    }
    vp_log("ui: a slot goes into the nodes at +%#llx", (unsigned long long)(at - exe));
    return true;
}

bool user_panels_install(uint8_t* exe) {
    if (node_place_install(exe, cinder_symbol_opt("user_panels_child_node_call"), cinder_symbol_opt("user_panels_child_node"),
                           &g_cards_node, &user_panels_child_node, g_cards_slot)) {
        vp_log("ui: accountpanel-above goes into nodes, the account panel has no right-click layer on this build");
        return true;
    }
    uint8_t* at = cinder_symbol_opt("user_panels_child_call");
    uint8_t* child = cinder_symbol_opt("ui_child_any");
    if (!at || !child) {
        vp_log("ui: %s not in the symbol map, accountpanel-above off on this build", at ? "ui_child_any" : "user_panels_child_call");
        return false;
    }
    if (at[0] != 0xe8 || at + 5 + *(const int32_t*)(at + 1) != child) {
        vp_log("ui: the account panel's card call at +%#llx is not a call to ui_child_any, accountpanel-above off",
               (unsigned long long)(at - exe));
        return false;
    }
    g_cards_child = (CardChildFn)child;
    if (!redirect_call(at, (void*)&user_panels_child, "the account panel's card call")) {
        vp_log("ui: accountpanel-above off");
        return false;
    }
    vp_log("ui: accountpanel-above goes into the account panel's cards (call at +%#llx)", (unsigned long long)(at - exe));
    return true;
}

// Above the member list: the panel (channel-members/src/list.rs, "member-list-aside") is a column that gets its
// heading for screen readers and then the list, through child(out, &panel, &list) (member_list_child_call, phxpatch).
// That call goes to member_list_child, which adds the slot "memberlist-above" to the panel first, where Vencord's
// MemberCount is. The list takes the room that is left.
using ListChildFn = void* (*)(void* out, void* panel, void* list);
ListChildFn g_list_child = nullptr;
bool g_member_list = false;

void* member_list_child(void* out, void* panel, void* list) {
    if (!g_failed && native_page_ready()) {
        auto node = slot("memberlist-above");
        if (node && node->is_object() && !panel_cards_guarded(panel, node.get(), false)) {
            g_failed = true;
            vp_log("ui: building slot memberlist-above faulted, plugin elements off");
        }
    }
    return g_list_child(out, panel, list);
}

bool member_list_install(uint8_t* exe) {
    if (node_place_install(exe, cinder_symbol_opt("member_list_child_node_call"), cinder_symbol_opt("member_list_child_node"),
                           &g_list_node, &member_list_child_node, g_list_slot)) return true;
    uint8_t* at = cinder_symbol_opt("member_list_child_call");
    uint8_t* child = cinder_symbol_opt("member_list_child");
    if (!at || !child) {
        vp_log("ui: the member list's call is not in the symbol map, memberlist-above off on this build");
        return false;
    }
    if (at[0] != 0xe8 || at + 5 + *(const int32_t*)(at + 1) != child) {
        vp_log("ui: the member list's call at +%#llx is not the one in the map, memberlist-above off", (unsigned long long)(at - exe));
        return false;
    }
    g_list_child = (ListChildFn)child;
    if (!redirect_call(at, (void*)&member_list_child, "the member list's call")) {
        vp_log("ui: memberlist-above off");
        return false;
    }
    return true;
}
}  // namespace

// A slot changed: draws again what shows it. A modal's slot and a plugin setting's component are in
// Cinder's own view; the chat bar's buttons are in the chat pane. The others are in Phoenix's views.
// from_event: on the UI thread, in a mouse event.
static void redraw_slot(const std::string& name, bool from_event) {
#ifdef __linux__
    if (name.starts_with("modal:")) { from_event ? modal_redraw_front_from_event() : modal_redraw_front(); return; }
#else
    (void)from_event;
    // Drawn in a Cinder modal, which a forced frame does not build again (a plugin's component
    // setting, openModal, a credit's window).
    // The queued refresh already requests a frame after invalidating the cached view.
    if ((name.starts_with("setting:") || name.starts_with("modal:") || name.starts_with("credit:")) && modal_refresh_soon()) return;
#endif
    if (name.starts_with("modal:") || name.starts_with("setting:") || name.starts_with("credit:")) { native_page_request_page_redraw(); return; }
#ifdef __linux__
    if (name.starts_with("chatbar-buttons") && modal_redraw_pane()) return;
    if (name == "serverlist-above" && modal_redraw_rail()) return;
#elif defined(_WIN32)
    if (name.starts_with("message-popover")) { modal_refresh_bar(); return; }
    // The server list has to render to make room for it (ui/rail_heights.cpp); a forced frame draws it as it was.
    // The member list's view keeps what it built until it is told.
    if ((name == "serverlist-above" || name == "memberlist-above") && modal_refresh_views()) return;
#endif
    native_page_request_redraw();
}

void ui_inject_set(const std::string& name, const std::string& json) {
    std::shared_ptr<const nlohmann::json> node;
    if (!json.empty()) {
        nlohmann::json j = nlohmann::json::parse(json, nullptr, false);
        if (j.is_object()) node = std::make_shared<const nlohmann::json>(std::move(j));
    }
    {
        std::lock_guard<std::mutex> lk(g_mu);
        bool had = g_slots.count(name) != 0;
        if (node) g_slots[name] = node; else g_slots.erase(name);
        g_hover_colors.set_slot(name, node.get());
        if (int bit = hook_slot_bit(name); bit >= 0) {
            if (node) g_hook_slots.fetch_or(1u << bit); else g_hook_slots.fetch_and(~(1u << bit));
        }
        if (name.rfind("message:", 0) == 0 && had != (node != nullptr)) g_message_slots += node ? 1 : -1;
        if (name.starts_with("chatbar-buttons:") && had != (node != nullptr)) g_bar_slots += node ? 1 : -1;
        if (name.rfind("dm-top:", 0) == 0 && had != (node != nullptr)) g_dm_slots += node ? 1 : -1;
        if (name == "message-top") g_message_top = node != nullptr;
    }
    redraw_slot(name);
}

void ui_inject_hover_end() {
    click_actions_hover_end();
    native_page_request_redraw();
}

void ui_inject_message(void* sret, uint64_t id) {
    if (!id) return;
    cinder_message_drawn(id);
    if (g_message_slots.load() <= 0) return;
    char name[40];
    snprintf(name, sizeof name, "message:%llu", (unsigned long long)id);
    decorate(sret, nullptr, name);
}

void ui_inject_dm(void* sret, uint64_t channel) {
    if (g_dm_slots.load() <= 0 || !channel) return;
    char name[40];
    snprintf(name, sizeof name, "dm-top:%llu", (unsigned long long)channel);
    decorate(sret, name, nullptr);
}

namespace {
float edge_sum(const nlohmann::json& st, const char* key) {   // top + bottom of a "p"/"m" box
    auto it = st.find(key);
    if (it == st.end() || !it->is_array() || it->size() != 4 || !(*it)[0].is_number() || !(*it)[2].is_number()) return 0;
    return (*it)[0].get<float>() + (*it)[2].get<float>();
}

// A tree's height when it is fixed: a node with "h" (plus its margins), or a column of such nodes
// (plus its padding, gaps and margins). -1 when it depends on layout.
float fixed_height(const nlohmann::json& n, int depth) {
    static const nlohmann::json kEmpty = nlohmann::json::object();
    if (!n.is_object() || depth > 8) return -1;
    auto sti = n.find("st");
    const nlohmann::json& st = sti != n.end() && sti->is_object() ? *sti : kEmpty;
    float margins = edge_sum(st, "m");
    if (auto h = st.find("h"); h != st.end() && h->is_number()) return h->get<float>() + margins;
    auto c = n.find("c");
    if (n.value("t", "") != "div" || n.value("dir", "") != "col" || c == n.end() || !c->is_array()) return -1;
    float sum = 0;
    for (const auto& k : *c) {
        float h = fixed_height(k, depth + 1);
        if (h < 0) return -1;
        sum += h;
    }
    auto gap = st.find("gap");   // null for a gap that was no number in JavaScript
    if (c->size() > 1 && gap != st.end() && gap->is_number()) sum += gap->get<float>() * (float)(c->size() - 1);
    return sum + edge_sum(st, "p") + margins;
}
}  // namespace

float ui_inject_dm_height(uint64_t channel) {
    if (g_dm_slots.load() <= 0 || !channel) return 0;
    char name[40];
    snprintf(name, sizeof name, "dm-top:%llu", (unsigned long long)channel);
    auto node = slot(name);
    return node ? fixed_height(*node, 0) : 0;
}

// Plugins have elements for above messages (ui/message_top.cpp).
bool ui_inject_message_top_wanted() { return g_message_top.load(std::memory_order_relaxed); }

void ui_inject_set_click_listener(void (*fn)(uint64_t, int)) { g_click = fn; }
int ui_inject_held_mods() {
    auto held = [](int vk) { return (GetKeyState(vk) & 0x8000) != 0; };
    return (held(VK_CONTROL) ? 1 : 0) | (held(VK_SHIFT) ? 2 : 0) | (held(VK_MENU) ? 4 : 0) | (held(VK_LWIN) || held(VK_RWIN) ? 8 : 0);
}

std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { return slot(name.c_str()); }
void ui_inject_add_press(uint8_t* div, uint64_t id) { add_press(div, id); }
void ui_inject_add_hover(uint8_t* div, uint64_t id) { click_actions_add_hover(div, pane_id(id), &on_element_hover); }
// Whether the element with this id is under the mouse, in the chat pane that is being built if there is one.
bool ui_inject_hovered(uint64_t id) { return click_actions_hovered(pane_id(id)); }

void ui_inject_set_draft_listener(void (*fn)(bool empty)) { g_draft_listener = fn; }
// The listener is told the channel the next time the pane is drawn, also when it is the one it was told last.
void ui_inject_channel_again() { g_channel_again.store(true); }
void ui_inject_set_channel_listener(void (*fn)(uint64_t, bool)) {
    g_channel_listener.store(fn);
    // Report the pane's channel until it stops changing: a change on the UI thread racing this can
    // reach the listener before the value read here, which would otherwise be reported last.
    for (uint64_t sent = 0; fn;) {
        uint64_t id = g_pane_channel.load();
        if (!id || id == sent) break;
        fn(id, false);
        sent = id;
    }
}

// The hook on the gift button starts each pass over the chat bar's buttons and has the pane at hand (chat_hook). Without it
// the others place the slot once at most, and the message box is neither read nor written.
static bool chat_pass_on() { return g_chat_hooked[0] && !cinder_hook_not_in(g_chat_hooked[0]); }

// Whether a site of kSites took its hook, or ("chatbar") the message box's buttons, or ("account_panel") its cards.
bool ui_inject_site_on(const char* name) {
    if (strcmp(name, "chatbar") == 0) return chat_pass_on();
    if (g_account_cards && strcmp(name, "account_panel") == 0) return true;
    if (strcmp(name, "member_list") == 0) return g_member_list;
    for (int i = 0; i < kSiteCount; i++)
        if (kSites[i].name && strcmp(kSites[i].name, name) == 0) return g_hooked[i];
    return false;
}
bool ui_inject_can_write_draft() { return g_set_text && g_update_entity && g_handle_clone && g_weak_drop && g_entity_read && chat_pass_on(); }

// The pane a text is for: the one with this channel open, of any the one in use. Under g_draft_mu; nullptr: none.
static const void* draft_pane(const std::string& expected_channel, uint64_t* channel) {
    int at = g_panes.used;
    if (!expected_channel.empty()) {
        const uint64_t want = strtoull(expected_channel.c_str(), nullptr, 10);
        at = std::to_string(want) == expected_channel ? g_panes.find(want) : -1;
    }
    if (at < 0) return nullptr;
    *channel = g_panes.panes[at].channel;
    return g_panes.panes[at].key;
}

bool ui_inject_append_draft(const std::string& text, const std::string& expected_channel) {
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        uint64_t channel;
        const void* pane = draft_pane(expected_channel, &channel);
        if (!pane) return false;
        g_pending.push_back({text, GetTickCount64(), channel, pane});
    }
    native_page_request_redraw();
    return true;
}

bool ui_inject_replace_draft(const std::string& expected, const std::string& text, const std::string& expected_channel) {
    {
        std::lock_guard<std::mutex> lk(g_draft_mu);
        uint64_t channel;
        const void* pane = draft_pane(expected_channel, &channel);
        if (!pane) return false;
        g_pending_replace.push_back({expected, text, GetTickCount64(), channel, pane});
    }
    native_page_request_redraw();
    return true;
}

// The plugin element site (kSites name, "typing", ...) Phoenix is building on this thread right
// now, or nullptr: lets a SmolStr filter act only inside one view (TypingTweaks' avatars).
const char* ui_inject_current_site() { return t_site; }

bool ui_inject_tip_host() {
    for (int i = 0; i < kSiteCount; i++)
        if (kSites[i].tip_host) return g_hooked[i];
    return false;
}

// What a text box holds right now, from its &Entity<RichTextState> (UI thread, the App at hand).
// ui_inject_draft is only as new as the last chat bar built, which can be older than the last
// letter. False: not readable, use that one.
bool ui_inject_box_text(const void* handle, void* app, std::string* out) {
    const char* p = nullptr;
    size_t n = 0;
    if (!g_entity_read || !handle || !app || !read_text_raw((const uint8_t*)handle, app, &p, &n)) return false;
    out->assign(n, '\0');
    return copy_guarded(out->data(), p, n);
}

// The same for the message box of a ChatPaneView (cx = its Context). False also when it isn't that view.
bool ui_inject_pane_text(const void* pane, uint64_t cx, std::string* out) {
    const char* p = nullptr;
    size_t n = 0;
    if (!g_entity_read || !pane || !cx || !read_draft_raw((void*)pane, cx, &p, &n)) return false;
    out->assign(n, '\0');
    return copy_guarded(out->data(), p, n);
}

bool ui_inject_chat_unsure() { return g_chat_unsure; }
std::string ui_inject_draft() {
    std::lock_guard<std::mutex> lk(g_draft_mu);
    return g_draft;
}
std::string ui_inject_draft_in(uint64_t channel) {
    std::lock_guard<std::mutex> lk(g_draft_mu);
    if (const int at = channel ? g_panes.find(channel) : -1; at >= 0 && at != g_panes.used) return g_panes.panes[at].text;
    return g_draft;
}

bool ui_inject_install(uint8_t* exe) {
    int on = 0;
    g_rail_items = cinder_field("rail_items", 0x348);
    int64_t composer = cinder_field("pane_composer", 0x1830);
    for (int i = 0; i < kSiteCount; i++) {
        const Site& s = kSites[i];
        if (!s.name) continue;
        if (strcmp(s.name, "settings_footer") == 0) g_footer_site = i;
        char sym[64];
        snprintf(sym, sizeof sym, "ui_site_%s", s.name);
        uint8_t* p = cinder_symbol_opt(sym);
        if (!p) { vp_log("ui: site %s not found on this build", s.name); continue; }
        if (s.only == &rail_home && g_rail_items < 0) { vp_log("ui: the server list's item offset is unknown on this build, site %s off", s.name); continue; }
        MH_STATUS st = MH_CreateHook(p, hook_for(i), (void**)&g_orig[i]);
        if (st == MH_OK) st = cinder_enable_hook(p);
        if (st == MH_OK && strcmp(s.name, "account_panel") == 0) {
            g_account_hooked = true;
            vp_log("ui: site account_panel at +%#llx", (unsigned long long)(p - exe));
        }
        if (st == MH_OK) { on++; g_hooked[i] = true; }
        else vp_log("ui: site %s hook: %s", s.name, MH_StatusToString(st));
    }
    int chat = 0;
    for (int i = 0; i < kChatKindCount; i++) {
        const ChatKind& k = kChatKinds[i];
        char sym[64];
        snprintf(sym, sizeof sym, "ui_site_chatbar_%s", k.name);
        uint8_t* p = cinder_symbol_opt(sym);
        if (!p) { vp_log("ui: chat bar %s button not found on this build", k.name); continue; }
        MH_STATUS st = MH_CreateHook(p, chat_hook_for(i), (void**)&g_chat_orig[i]);
        if (st == MH_OK) st = cinder_enable_hook(p);
        if (st == MH_OK) { chat++; g_chat_hooked[i] = p; }
        else vp_log("ui: chat bar %s hook: %s", k.name, MH_StatusToString(st));
    }
    if (chat) on++;
    {
        static const uint8_t head[16] = {0x56,0x57,0x48,0x83,0xec,0x48,0x48,0x8d,0x42,0x28,0x8b,0x11,0x44,0x8b,0x41,0x04};
        uint8_t* p = cinder_symbol_opt("entity_read_rich_text");
        // Entity::read(&handle, &App) starts the same on 2.0.101321 and 2.0.101652 (id from the
        // handle in rcx, entity map at App+0x28). A copy that starts otherwise takes other
        // arguments: calling it with ours read the wrong entity and panicked Phoenix.
        if (p && memcmp(p, head, 16) != 0) {
            vp_log("ui: entity_read_rich_text at +%#llx is not Entity::read(&handle, &App), DraftStore off", (unsigned long long)(p - exe));
            p = nullptr;
        }
        // its TypeId check: pcmpeqb xmm0, [rip+disp32] (66 0f 74 05 disp32), +0x39 on 2.0.101321
        for (int k = 0; p && k < 0x70 && !g_composer_type; k++)
            if (memcmp(p + k, "\x66\x0f\x74\x05", 4) == 0) g_composer_type = p + k + 8 + *(int32_t*)(p + k + 4);
        if (composer < 0) g_composer_type = nullptr;
        else g_pane_composer = (size_t)composer;
        const uint8_t* set_text = cinder_symbol_opt("rich_text_set_text");
        const int at = set_text ? state_text_at(set_text) : -1;
        const bool known = at >= 0 || state_text_known(cinder_build());
        g_state_text = at >= 0 ? (size_t)at : 0x30;
        if (!known) vp_log("ui: where the message box keeps its text is not known on this build");
        g_entity_read = g_composer_type && known ? (EntityReadFn)p : nullptr;   // (the pane's channel needs only the type)
        if (!g_entity_read) vp_log("ui: the message box can't be read on this build, DraftStore off");
    }
    {
        struct Fn { const char* sym; void** out; };
        Fn fns[] = {
            {"ui_update_entity", (void**)&g_update_entity},
            {"rich_text_set_text", (void**)&g_set_text},
            {"entity_handle_clone", (void**)&g_handle_clone},
            {"entity_weak_drop", (void**)&g_weak_drop},
        };
        for (Fn& f : fns) {
            uint8_t* p = cinder_symbol_opt(f.sym);
            *f.out = p;
            if (!p) vp_log("ui: %s not found on this build, insertTextIntoChatInputBox uses the clipboard", f.sym);
        }
    }
#ifdef __linux__
    if (native_page_ready()) g_footer_inline = footer_inline_install(exe);
#endif
    // Where the account panel is no site (2.0.101989), its cards take the slot instead.
    if (g_account_hooked)
        vp_log("ui: the account panel is a site on this build, accountpanel-above wraps it (its cards are left alone)");
    else if (!native_page_ready())
        vp_log("ui: no native page, accountpanel-above off");
    else
        g_account_cards = user_panels_install(exe);
    if (native_page_ready()) g_member_list = member_list_install(exe);
    vp_log("ui: %d plugin element sites (chat bar: %d of %d buttons)", on, chat, kChatKindCount);
    { extern bool message_top_install(uint8_t*); message_top_install(exe); }   // ui/message_top.cpp
    return on > 0;
}
