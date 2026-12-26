// Which callers of settings_page_visible get Cinder's "yes" (core/settings_visible.h). Run from
// runtime/: sh test/settings_visible_test.sh  or  test\settings_visible_test.cmd
//
// The call chains are the ones on Discord 2.0.101989, 2.0.102154 and 2.0.102170 for Windows
// (stand-in addresses here): the sidebar's page list, the settings gear's menu, opening Settings
// at a page.
#include <cstdio>
#include "core/settings_visible.h"

static int fails = 0;
static void check(const char* name, bool got, bool want) {
    bool ok = got == want;
    fails += !ok;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}

int main() {
    static const char sidebar = 0, page_vec = 0, page_vec_rest = 0, gear_menu = 0, gear_caller = 0, menu_list = 0,
                      menu_list_first = 0, menu_rows = 0, menu_type = 0, nav = 0, nav_caller = 0, route = 0;
    const void* sb = &sidebar;
    const void* list_first[] = {&page_vec, &sidebar};                  // its first page
    const void* list_rest[] = {&page_vec_rest, &page_vec, &sidebar};   // the others
    const void* direct[] = {&sidebar};
    const void* gear[] = {&gear_menu, &gear_caller};
    const void* menu[] = {&menu_list, &menu_list_first, &menu_rows, &menu_type};
    const void* menu_first[] = {&menu_list_first, &menu_rows, &menu_type};
    const void* open_at[] = {&nav, &nav_caller, &route};
    const void* unknown[] = {nullptr, nullptr, nullptr};
    const void* too_far[] = {&menu_rows, &menu_type, &nav, &sidebar};
    check("sidebar list, first page", sidebar_asks(list_first, 2, sb), true);
    check("sidebar list, other pages", sidebar_asks(list_rest, 3, sb), true);
    check("sidebar itself", sidebar_asks(direct, 1, sb), true);
    check("gear menu", sidebar_asks(gear, 2, sb), false);
    check("gear menu's category rows", sidebar_asks(menu, 4, sb), false);
    check("gear menu's first row", sidebar_asks(menu_first, 3, sb), false);
    check("opening Settings at a page", sidebar_asks(open_at, 3, sb), false);
    check("frames not known", sidebar_asks(unknown, 3, sb), false);
    check("sidebar further up than its list", sidebar_asks(too_far, 4, sb), false);
    check("no frames", sidebar_asks(direct, 0, sb), false);

    // Cinder's category on, a borrowed page, an account that doesn't see it (Discord says no):
    check("answer: sidebar", settings_visible_answer(true, true, true, false), true);
    check("answer: gear menu", settings_visible_answer(true, true, false, false), false);
    // An account that sees the staff pages: Discord's yes everywhere.
    check("answer: gear menu, staff", settings_visible_answer(true, true, false, true), true);
    check("answer: sidebar, staff", settings_visible_answer(true, true, true, true), true);
    // Not Cinder's: Discord's answer.
    check("answer: category off", settings_visible_answer(true, false, true, false), false);
    check("answer: another page", settings_visible_answer(false, true, true, false), false);
    check("answer: another page, yes", settings_visible_answer(false, true, false, true), true);

    // Whether a page has a view of its own (Linux): not while it is Cinder's.
    check("view answer: Cinder's page", settings_view_answer(true, true), false);
    check("view answer: another page", settings_view_answer(false, true), true);
    check("view answer: another page without one", settings_view_answer(false, false), false);
    // The entries under a page in the sidebar: none under Cinder's, Discord's own under the others.
    check("sub-entries: none under Cinder's page", settings_subnav_page(true, 24) == 0, true);
    check("sub-entries: Discord's under its own", settings_subnav_page(false, 24) == 24 && settings_subnav_page(false, 2) == 2, true);
    // The dispatcher's jump table: pages with page 1's case are drawn somewhere else.
    const uint8_t staff[] = {22, 23, 24}, shared[] = {1, 2, 3, 27, 29};
    int32_t stable[31], canary[31];
    for (int p = 0; p < 31; p++) stable[p] = canary[p] = 0x100 + p;
    for (int p : shared) stable[p] = canary[p] = 0x40;
    for (int p : staff) canary[p] = 0x40;
    check("borrowed pages: own cases (2.0.102170)", settings_pages_drawn(stable, staff, 3), true);
    check("borrowed pages: the empty case (Canary 2.0.102220)", settings_pages_drawn(canary, staff, 3), false);
    for (int p : staff) {
        stable[p] = 0x40;
        check("borrowed pages: one in the empty case", settings_pages_drawn(stable, staff, 3), false);
        stable[p] = 0x100 + p;
    }
    printf("%d failed\n", fails);
    return fails != 0;
}
