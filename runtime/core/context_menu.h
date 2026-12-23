#pragma once
// Message context menu patches (Vencord: addContextMenuPatch("message", (children, { message }) => ...)).
//
// Phoenix builds the right-click menu of a message from a list of built-in item kinds. A patch
// runs for the message being right-clicked and can hide built-in items by id and append its own
// items. Built-in ids: add-reaction reactions reply forward thread copy-text pin guild-official-set
// guild-official-unset publish bookmark reminder apps resend mark-unread configure copy-link
// share-link tts end-poll-early view-interaction-info remove-emoji-reactions remove-reactions delete
// report staff-test-message-report report-to-mod copy-id.
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

struct MenuItem {
    std::string id;      // unique per menu, at most 23 bytes (Vencord: the item's id prop)
    std::string label;
    std::string icon;    // Phoenix icon name ("Eye", "EyeSlash", "Clock", "Trash", ...); "" keeps a stock icon
    bool danger = false; // red like "Report Message" (Vencord: color="danger")
    bool disabled = false; // greyed out by Phoenix's own flag (as its "Mark As Read" with nothing
                           // unread); the action never runs (Vencord: disabled)
    std::function<void(uint64_t message_id)> action;   // runs on the UI thread
    std::string after;   // the stock item it follows in the plugin's menu tree ("copy-text" for an
                         // item spliced after it); "" or an item not in the main group: at its end
};

struct MessageMenu {
    uint64_t message_id = 0;
    std::vector<std::string> hide;   // built-in item ids to remove
    std::vector<MenuItem> add;       // appended after the built-in items
    bool busy = false;               // a patch had no answer yet: asked again when the menu is next built
};

using MessageMenuPatch = std::function<void(MessageMenu&)>;

// The patch only runs while the plugin is enabled. Registering again with the same plugin and
// source replaces the earlier patch (start() runs on every re-enable); a plugin's JS side and its
// native.cpp register under different sources, so both run.
void context_menu_add_message_patch(const char* plugin, MessageMenuPatch patch, const char* source = "native");
// The JS plugins' patches, all of them in one (core/js.cpp): it asks only those that are on.
void context_menu_set_js_patch(MessageMenuPatch patch);

// Hooks the message menu builder (message_menu_item, or message_menu_entry_item on 2.0.101989) and
// message_menu_next or message_menu_collect. Returns false (menus stay stock) when this build's
// symbols are missing; item layout is checked against the first built menu and patches turn off
// if it does not match.
bool context_menu_install();
// The items enabled plugins add to the message menu of `message_id` (no hiding): used for menus
// that show a message elsewhere, such as a search result's (FullSearchContext).
std::vector<MenuItem> context_menu_message_items(uint64_t message_id);

// Phoenix icon enum value for a name, -1 if unknown.
int phoenix_icon(const std::string& icon);

// Turns a freshly built stock item (Phoenix's 0x210-byte menu item, with an Rc<dyn Fn> click closure
// at +0x10) into `item`: label, id (at most 23 bytes, inline), icon, danger, disabled, and a click
// that runs item.action(0) instead of the stock closure (nothing for a disabled item). Used by
// ui/nav_menus.cpp, whose callers checked the item layout.
void context_menu_convert_item(uint8_t* out, const MenuItem& item);
// Whether the menu item layout is known on this build (checked, or learned from built items).
bool context_menu_layout_known();
// ui/nav_menus.cpp's item size on this build (0x210 on 2.0.101321, 0x218 on 2.0.101652): where the
// items keep Phoenix's disabled flag.
void context_menu_note_item_size(size_t size);
// Label and id offsets proven on an item nav_menus.cpp made itself, and that item (`size` bytes,
// nothing set on it yet), which tells the icon's offset (see context_menu.cpp).
bool context_menu_adopt_layout(size_t label, size_t id, const uint8_t* fresh, size_t size);
// Inside a menu item's action: the three arguments Phoenix passed to the click closure, so the
// action can call Phoenix functions that need them. False outside a click.
bool context_menu_click_args(void* args[3]);

// Native plugins' items for the user, channel, group DM and server menus (ui/nav_menus.cpp), by
// Vencord navId: "user-context" (a = user, b = guild or 0), "channel-context" / "gdm-context"
// (a = channel), "guild-context" (a = guild). Additions only; item.action gets 0. The patch only
// runs while the plugin is enabled.
using NavMenuPatch = std::function<void(const std::string& nav, uint64_t a, uint64_t b, std::vector<MenuItem>& add)>;
void context_menu_add_nav_patch(const char* plugin, NavMenuPatch patch);
