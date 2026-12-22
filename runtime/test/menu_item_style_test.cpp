// core/menu_item_style.h: the icon and danger offsets of a menu item, from the items a menu has.
// Run from runtime/: sh test/menu_item_style_test.sh
#include "core/menu_item_style.h"

#include <cstdio>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

constexpr size_t kSize = 0x210, kFrom = 0xe0, kIcon = 0x1f8, kVariant = 0x20e;
enum { kReply = 22, kForward = 24, kPencil = 492, kLink = 382, kTrash = 648, kFlag = 301 };

struct Item {
    uint8_t b[kSize] = {};
    Item(uint16_t icon, uint8_t variant = 0) {
        for (size_t o = kIcon + 2; o < kIcon + 8; o++) b[o] = 0xff;
        put(kIcon, icon);
        b[kVariant] = variant;
    }
    Item& put(size_t o, uint16_t v) { memcpy(b + o, &v, 2); return *this; }
};
static void see(MenuStyleLearner& l, const char* id, int icon, const Item& it) { l.see(id, icon, it.b, kFrom, kSize); }

int main() {
    {   // your own message, and no delete or report ever: the menu that showed reply arrows
        MenuStyleLearner l;
        see(l, "edit", kPencil, Item(kPencil));
        check(!l.icon(), "one item does not prove the icon");
        see(l, "edit", kPencil, Item(kPencil));
        check(!l.icon(), "nor does the same item twice");
        see(l, "reply", kReply, Item(kReply));
        check(l.icon() == kIcon, "edit and reply prove the icon");
        check(!l.variant(), "no red item yet, no variant");
        see(l, "delete", kTrash, Item(kTrash, 2));
        check(l.variant() == kVariant, "delete gives the variant");
    }
    {   // a channel you cannot write in has no reply; the red item may come first
        MenuStyleLearner l;
        see(l, "report", kFlag, Item(kFlag, 2));
        see(l, "copy-link", kLink, Item(kLink));
        check(l.icon() == kIcon && l.variant() == kVariant, "report and copy-link prove both");
    }
    {   // a name that is not the item's icon on this build, or unknown, proves nothing and harms nothing
        MenuStyleLearner l;
        see(l, "copy-link", 7, Item(kLink));
        see(l, "pin", -1, Item(499));
        see(l, "reply", kReply, Item(kReply));
        check(!l.icon(), "a wrong name is no proof");
        see(l, "forward", kForward, Item(kForward));
        check(l.icon() == kIcon, "two right ones are");
    }
    {   // the same values at another offset too: wait for an item that tells them apart
        MenuStyleLearner l;
        see(l, "reply", kReply, Item(kReply).put(0x140, kReply));
        see(l, "forward", kForward, Item(kForward).put(0x140, kForward));
        check(!l.icon(), "a tie decides nothing");
        see(l, "edit", kPencil, Item(kPencil));
        check(l.icon() == kIcon, "the third item breaks it");
    }
    {   // the variant is 0 in every plain item seen, not just in one
        MenuStyleLearner l;
        Item plain(kReply), other(kForward), red(kTrash, 2);
        red.b[kIcon + 0x15] = 2;
        other.b[kIcon + 0x15] = 1;
        see(l, "reply", kReply, plain);
        see(l, "forward", kForward, other);
        see(l, "delete", kTrash, red);
        check(l.variant() == kVariant, "a byte that varies among plain items is not the variant");
    }
    {   // the icon by item size, only on an item that shows none there
        uint8_t fresh[0x220] = {};
        check(!menu_fresh_has_no_icon(fresh, menu_icon_by_size(0x220)), "zeroes are not \"no icon\"");
        fresh[0x1f8] = fresh[0x1f9] = 0xff;
        check(menu_fresh_has_no_icon(fresh, menu_icon_by_size(0x220)), "0xffff is");
        check(!menu_fresh_has_no_icon(fresh, menu_icon_by_size(0x218)), "an unread size gives no offset");
        check(menu_icon_by_size(0x210) == 0x1e8, "the baseline's");
    }
    check(menu_stock_icon("reply") && !menu_stock_icon("vc-view-message-raw"), "stock ids only");
    printf("menu_item_style_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
