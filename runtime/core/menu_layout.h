// Where Phoenix's menu items keep their parts, by size. The sizes up to 2.0.102220 are known here; for any
// other the patcher says each offset (fields menu_item_*, menu_record_* and menu_chain_*, on Linux since
// 2.0.102221), and a size without them is none Cinder can use. core/context_menu.cpp and
// ui/nav_menus.cpp use it; no Phoenix or Windows types, so test/menu_layout_test.cpp runs anywhere.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

// An item of the message, user, channel, group DM, role, profile and search menus. 0 = not known.
struct MenuItemLayout {
    size_t size = 0, label = 0, id = 0, disabled = 0;
    // Only from the fields: on the older builds core/context_menu.cpp learns these from stock items.
    size_t icon = 0, icon_2 = 0, danger = 0;
    bool from_fields = false;
    explicit operator bool() const { return label != 0; }
};

// A record of the server menu (and of the emoji menu, on Windows since 2.0.101989).
struct MenuRecordLayout {
    size_t size = 0, label = 0, id = 0, disabled = 0;
    size_t icon = 0;     // where the emoji menu made of records stores it, 0 if not known
    size_t icon_2 = 0;   // since 2.0.102221: a second one
    size_t danger = 0;   // 2 is red, as in an item; 0 if not known
    explicit operator bool() const { return label != 0; }
};

// An item of the emoji menu's older kind: its boxed element, and the menu value it is added to.
struct MenuChainLayout {
    size_t size = 0, slot = 0, menu = 0;
    size_t icon_2 = 0;   // since 2.0.102221: {icon, none, 0}, beside the icon menu_chain_icon sets
    explicit operator bool() const { return slot != 0; }
};

constexpr size_t kMenuItemMax = 0x800;      // the largest item or record Cinder has room for
constexpr size_t kMenuChainMax = 0x200;     // the same for the emoji menu's items and its menu value
constexpr size_t kMenuSlotSize = 0x38;      // the emoji menu item's element, as set_click hands it on

// `field(name)` is the map's field, or a negative number where it has none.
template <class Field>
MenuItemLayout menu_item_layout(size_t size, Field&& field) {
    switch (size) {
    case 0x210: return {size, 0xb0, 0xc8, 0x1f2};   // 2.0.101321
    case 0x218: return {size, 0xb0, 0xc8, 0x1fb};   // 2.0.101652
    case 0x220: return {size, 0xb0, 0xc8, 0x203};   // 2.0.101989: the template's tail moved 8 bytes on
    }
    // A part must lie in the item, behind its click (+0x10 and +0x18).
    auto at = [&](const char* name, size_t bytes) -> size_t {
        const int64_t v = field(name);
        return v >= 0x20 && size <= kMenuItemMax && (uint64_t)v + bytes <= size ? (size_t)v : 0;
    };
    MenuItemLayout l{size, at("menu_item_label", 24), at("menu_item_id", 24), at("menu_item_disabled", 1),
                     at("menu_item_icon", 2), at("menu_item_icon_2", 2), at("menu_item_danger", 1), true};
    // Only the second icon may be missing (a build with one).
    const bool all = l.label && l.id && l.disabled && l.icon && l.danger && l.label % 8 == 0 && l.id % 8 == 0 &&
                     (l.icon_2 || field("menu_item_icon_2") < 0);
    return all ? l : MenuItemLayout{};
}

template <class Field>
MenuRecordLayout menu_record_layout(size_t size, Field&& field) {
    switch (size) {
    case 0x488: return {size, 0x1b8, 0x1a0, 0x476};
    case 0x498: return {size, 0x1b8, 0x1a0, 0x486};
    case 0x4b0: return {size, 0x1b8, 0x1a0, 0x49e, 0x496, 0, 0x4aa};   // 2.0.101989: `mov word ptr [rdx + 0x496], icon`, `mov byte ptr [rdx + 0x4aa], 2`
    }
    auto at = [&](const char* name, size_t bytes) -> size_t {
        const int64_t v = field(name);
        return v >= 8 && size <= kMenuItemMax && (uint64_t)v + bytes <= size ? (size_t)v : 0;
    };
    MenuRecordLayout l{size, at("menu_record_label", 24), at("menu_record_id", 24), at("menu_record_disabled", 1),
                       at("menu_record_icon", 2), at("menu_record_icon_2", 2), at("menu_record_danger", 1)};
    // The icons and the red may be missing, but not wrong.
    const bool rest = (l.icon || field("menu_record_icon") < 0) && (l.icon_2 || field("menu_record_icon_2") < 0) &&
                       (l.danger || field("menu_record_danger") < 0);
    return l.label && l.id && l.disabled && rest && l.label % 8 == 0 && l.id % 8 == 0 ? l : MenuRecordLayout{};
}

// `size` and `slot` as the runtime reads them from Phoenix's code; the fields must say the same.
template <class Field>
MenuChainLayout menu_chain_layout(size_t size, size_t slot, Field&& field) {
    if ((size == 0xe0 && slot == 0x30) || (size == 0xe8 && slot == 0x38)) return {size, slot, 0xb0};
    const int64_t menu = field("menu_chain_menu"), icon = field("menu_chain_icon_2");
    if (field("menu_chain_item") != (int64_t)size || field("menu_chain_slot") != (int64_t)slot || slot < 0x30 ||
        slot + kMenuSlotSize > size || size > kMenuChainMax || menu < 0x18 || menu > (int64_t)kMenuChainMax || menu % 8 ||
        icon < (int64_t)(slot + kMenuSlotSize) || icon + 6 > (int64_t)size)
        return {};
    return {size, slot, (size_t)menu, (size_t)icon};
}

// Whether a fresh item is what the fields say one is: no icon, not disabled, plain. Always true for the
// layouts known by size, where core/context_menu.cpp checks each part itself.
inline bool menu_fresh_item_fits(const uint8_t* item, const MenuItemLayout& l) {
    if (!l.from_fields) return true;
    auto none = [&](size_t at) { uint16_t v; memcpy(&v, item + at, 2); return v == 0xffff; };
    return none(l.icon) && (!l.icon_2 || none(l.icon_2)) && !item[l.disabled] && !item[l.danger];
}
