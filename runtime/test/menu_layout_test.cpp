// core/menu_layout.h: where a menu item keeps its parts, by its size or from the map's fields.
// Run from runtime/: sh test/menu_layout_test.sh
#include "core/menu_layout.h"

#include <cstdio>
#include <map>
#include <string>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

struct Map : std::map<std::string, int64_t> {
    using std::map<std::string, int64_t>::map;
    int64_t operator()(const char* name) const { auto f = find(name); return f == end() ? -1 : f->second; }
    Map with(const char* name, int64_t v) const { Map m = *this; m[name] = v; return m; }
    Map without(const char* name) const { Map m = *this; m.erase(name); return m; }
};
// 2.0.102247's fields.
static const Map kNew{
    {"menu_item_label", 0xf8}, {"menu_item_id", 0x110}, {"menu_item_icon", 0x240}, {"menu_item_icon_2", 0x246},
    {"menu_item_disabled", 0x251}, {"menu_item_danger", 0x25c},
    {"menu_record_label", 0x200}, {"menu_record_id", 0x1e8}, {"menu_record_disabled", 0x4ec},
    {"menu_record_icon", 0x4de}, {"menu_record_icon_2", 0x4e2}, {"menu_record_danger", 0x4f9},
    {"menu_chain_item", 0x130}, {"menu_chain_slot", 0xd8}, {"menu_chain_menu", 0xb8}, {"menu_chain_icon_2", 0x128}};
static const Map kNone;

static void items() {
    MenuItemLayout l = menu_item_layout(0x220, kNone);
    check(l && l.label == 0xb0 && l.id == 0xc8 && l.disabled == 0x203 && !l.icon && !l.from_fields, "an item size known here needs no field");
    check(menu_item_layout(0x210, kNew).disabled == 0x1f2 && menu_item_layout(0x218, kNew).disabled == 0x1fb, "and no field changes it");
    check(!menu_item_layout(0x270, kNone), "another size without fields is none to use");
    l = menu_item_layout(0x270, kNew);
    check(l && l.from_fields && l.label == 0xf8 && l.id == 0x110 && l.icon == 0x240 && l.icon_2 == 0x246 && l.disabled == 0x251 && l.danger == 0x25c,
          "with the fields every part is known");
    for (const char* f : {"menu_item_label", "menu_item_id", "menu_item_icon", "menu_item_disabled", "menu_item_danger"})
        check(!menu_item_layout(0x270, kNew.without(f)), "one missing part and the items are not used");
    l = menu_item_layout(0x270, kNew.without("menu_item_icon_2"));
    check(l && !l.icon_2, "but a build may have one icon");
    check(!menu_item_layout(0x270, kNew.with("menu_item_icon_2", 0x26f)), "a second icon outside of the item is no icon");
    check(!menu_item_layout(0x270, kNew.with("menu_item_id", 0x260)), "an id that would not fit is none");
    check(!menu_item_layout(0x270, kNew.with("menu_item_label", 0x18)), "no part lies over the click");
    check(!menu_item_layout(0x270, kNew.with("menu_item_label", 0xf9)), "texts are aligned");
    check(!menu_item_layout(0x900, kNew), "an item larger than Cinder's buffer is not used");

    uint8_t fresh[0x270] = {};
    l = menu_item_layout(0x270, kNew);
    check(!menu_fresh_item_fits(fresh, l), "zeroes are not \"no icon\"");
    memset(fresh + 0x240, 0xff, 8);
    check(menu_fresh_item_fits(fresh, l), "a fresh item has no icon, is not disabled and plain");
    fresh[0x251] = 1;
    check(!menu_fresh_item_fits(fresh, l), "a fresh item is not disabled");
    fresh[0x251] = 0; fresh[0x25c] = 2;
    check(!menu_fresh_item_fits(fresh, l), "nor red");
    check(menu_fresh_item_fits(fresh, menu_item_layout(0x220, kNone)), "a known size is not looked at here");
}

static void records() {
    MenuRecordLayout l = menu_record_layout(0x4b0, kNew);
    check(l && l.label == 0x1b8 && l.id == 0x1a0 && l.disabled == 0x49e && l.icon == 0x496 && l.danger == 0x4aa, "a record size known here");
    check(menu_record_layout(0x488, kNone).disabled == 0x476 && menu_record_layout(0x498, kNone).disabled == 0x486 && !menu_record_layout(0x498, kNone).icon,
          "the two before it");
    l = menu_record_layout(0x500, kNew);
    check(l && l.label == 0x200 && l.id == 0x1e8 && l.disabled == 0x4ec && l.icon == 0x4de && l.icon_2 == 0x4e2 && l.danger == 0x4f9, "a record from the fields");
    check(!menu_record_layout(0x500, kNone) && !menu_record_layout(0x500, kNew.without("menu_record_disabled")), "a record needs all three");
    check(!menu_record_layout(0x500, kNew.with("menu_record_disabled", 0x500)), "the flag lies in the record");
    check(!menu_record_layout(0x500, kNew.with("menu_record_label", 0)), "the label is not over the tag");
    l = menu_record_layout(0x500, kNew.without("menu_record_icon").without("menu_record_icon_2"));
    check(l && !l.icon && !l.icon_2, "a record can do without icons");
    l = menu_record_layout(0x500, kNew.without("menu_record_danger"));
    check(l && !l.danger, "or without the red");
    check(!menu_record_layout(0x500, kNew.with("menu_record_danger", 0x500)), "which lies in the record");
    check(!menu_record_layout(0x500, kNew.with("menu_record_icon", 0x4ff)) && !menu_record_layout(0x500, kNew.with("menu_record_icon_2", 4)),
          "but an icon lies in the record");
}

static void chains() {
    MenuChainLayout l = menu_chain_layout(0xe8, 0x38, kNone);
    check(l && l.size == 0xe8 && l.menu == 0xb0 && !l.icon_2, "an emoji menu item known here");
    check(menu_chain_layout(0xe0, 0x30, kNew).menu == 0xb0, "and the one before it");
    check(!menu_chain_layout(0xe0, 0x38, kNone) && !menu_chain_layout(0x130, 0xd8, kNone), "no other pair without fields");
    l = menu_chain_layout(0x130, 0xd8, kNew);
    check(l && l.slot == 0xd8 && l.menu == 0xb8 && l.icon_2 == 0x128, "an emoji menu item from the fields");
    check(!menu_chain_layout(0x138, 0xd8, kNew) && !menu_chain_layout(0x130, 0xd0, kNew), "the fields must say what the code says");
    for (const char* f : {"menu_chain_item", "menu_chain_slot", "menu_chain_menu", "menu_chain_icon_2"})
        check(!menu_chain_layout(0x130, 0xd8, kNew.without(f)), "all four fields are needed");
    check(!menu_chain_layout(0x130, 0xd8, kNew.with("menu_chain_menu", 0x208)), "a menu value larger than Cinder's buffer");
    check(!menu_chain_layout(0x130, 0xd8, kNew.with("menu_chain_icon_2", 0x100)), "the second icon is not in the element");
    check(!menu_chain_layout(0x130, 0xd8, kNew.with("menu_chain_icon_2", 0x12c)), "nor behind the item");
    check(!menu_chain_layout(0x130, 0x100, kNew.with("menu_chain_slot", 0x100)), "the element lies in the item");
}

int main() {
    items();
    records();
    chains();
    printf("menu_layout_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
