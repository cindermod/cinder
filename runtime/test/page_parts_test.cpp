// What a missing function or field switches off (ui/page_parts.h). Run from runtime/:
// sh test/page_parts_test.sh  or  test\page_parts_test.cmd
#include <cstdio>
#include "ui/page_parts.h"

static int fails = 0;
static void check(const char* name, PagePart want) {
    bool ok = page_part(name) == want;
    fails += !ok;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}

int main() {
    for (const char* n : {"select_new", "select_label", "select_option_new", "ui_select_option_new_str", "select_options",
                          "select_value", "select_into_any", "ui_select_size", "ui_select_slot", "ui_select_option_size"})
        check(n, PagePart::kDropdowns);
    for (const char* n : {"switch_new", "switch_label", "switch_description", "switch_row", "button_new", "child_button",
                          "ui_switch_size", "ui_switch_inner", "ui_switch_slot", "ui_button_size", "ui_button_slot"})
        check(n, PagePart::kWidgets);
    for (const char* n : {"div", "child_div", "child_any", "div_into_any", "alloc_or_oom", "ui_style_box", "selected", ""})
        check(n, PagePart::kPages);
    printf("%d failed\n", fails);
    return fails != 0;
}
