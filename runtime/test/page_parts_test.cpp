// What a missing function or field switches off (ui/page_parts.h). Run from runtime/:
// sh test/page_parts_test.sh  or  test\page_parts_test.cmd
#include <cstdio>
#include "ui/page_parts.h"
#include "ui/option_number.h"
#include "ui/option_state.h"

static int fails = 0;
static void check(const char* name, PagePart want) {
    bool ok = page_part(name) == want;
    fails += !ok;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}

static void check_numbers() {
    int checks = 0;
    auto expect = [&](const std::string& input, std::optional<double> want,
                      std::optional<double> lower = {}, std::optional<double> upper = {}) {
        auto check_field = [&](const auto& text) {
            double value = 1234;
            ++checks;
            if (read_option_number(text, lower, upper, value) != want.has_value() || value != want.value_or(1234)) {
                ++fails;
                printf("FAIL number %s (%zu byte characters)\n", input.c_str(), sizeof(text[0]));
            }
        };
        check_field(input);
        check_field(std::wstring(input.begin(), input.end()));
    };
    for (const char* s : {"", " ", " \t ", "\n", ".", "-", "+", "-.", "1e-", "+-3", "--3",
                          "0x1p3", "2..2", "1,2.4", "1 3", "3%", "4\n", "nan", "INF", "1e500",
                          "1e-500", "  -3.2more"}) expect(s, {});
    expect(std::string("4\0x", 3), {});
    expect("  .5\t", .5);
    expect(" +01,2500 ", 1.25);
    expect("-3.5", -3.5);
    expect("0e12", 0);
    expect("2.", 2);
    expect("+1.25e-2", .0125);
    expect("-1", {}, 0);
    expect("0", 0, 0);
    expect("1.5", 1.5, 0);
    expect("100", 100, 0, 100);
    expect("36.98", 36.98, 0, 100);
    expect("36,98", 36.98, 0, 100);
    expect("0", 0, 0, 100);
    expect("-0.01", {}, 0, 100);
    expect("0.1", .1, .1, 10);
    expect("0.09", {}, .1, 10);
    expect("100.01", {}, 0, 100);
    expect("2", {}, {}, 1);
    expect("1", 1, 1, 1);
    expect("0", {}, 1, 0);
    auto hint = [&](const std::string& want, std::optional<double> lower, std::optional<double> upper) {
        ++checks;
        if (const std::string got = option_number_hint(lower, upper); got != want) { ++fails; printf("FAIL hint: %s, not %s\n", got.c_str(), want.c_str()); }
    };
    hint("Enter a number", {}, {});
    hint("Enter a number of 0 or more", 0, {});
    hint("Enter a number of 2.5 or less", {}, 2.5);
    hint("Enter a number between 0.1 and 100", .1, 100);
    hint("Enter a number between -20 and 1000000", -20, 1000000);
    printf("%d number checks\n", checks);
}

static void check_option_states() {
    using namespace option_states;
    int checks = 0;
    auto expect = [&](bool ok, const char* what) {
        if (!ok) { printf("FAIL %s\n", what); fails++; }
        checks++;
    };
    const auto start = generation();
    expect(!update("One", {}, {}) && generation() == start, "no initial redraw");
    expect(editable("One", "width"), "default control is available");
    expect(update("One", {"mask", "size"}, {"width", "title"}), "first restriction");
    const auto snap = read("One");
    expect(!snap.editable("mask") && !snap.editable("width") && snap.editable("other"), "measured controls");
    expect(!editable("One", "mask") && !editable("One", "title") && editable("One", "other"), "queued input");
    expect(editable("Two", "mask") && editable("Two", "width"), "keys stay with their plugin");
    expect(!update("One", {"size", "mask", "mask"}, {"title", "width"}), "order and repetitions do not change a page");
    expect(generation() == start + 1, "one redraw");
    expect(update("One", {}, {"size"}), "show a disabled control");
    const auto newer = read("One");
    expect(newer.hidden.empty() && newer.disabled.count("size") && !editable("One", "size"), "visible does not mean editable");
    expect(editable("One", "width") && !snap.editable("width"), "old measurement remains a snapshot");
    expect(update("One", {}, {}) && editable("One", "size"), "file with no rules");
    expect(read("One").disabled.empty() && !update("One", {}, {}), "no repeated redraw");
    expect(generation() == start + 3, "all changes reached the window");
    OpenPages pages;
    expect(pages.open(7) && pages.inline_open(7), "new inline page");
    expect(pages.open(8) && pages.show_modal(8) && !pages.inline_open(8), "another page uses a modal");
    expect(pages.take_refresh(7) && !pages.take_refresh(7), "refresh number fields once");
    expect(!pages.open(7) && !pages.take_refresh(7), "redraw keeps an open page");
    expect(!pages.close(7) && !pages.inline_open(7), "removing an inline page needs no modal close");
    expect(!pages.take_refresh(7) && !pages.show_modal(7), "a late request cannot reopen the removed slot");
    expect(pages.close(8) && !pages.take_refresh(8), "only the removed modal needs a close request");
    expect(!pages.close(8) && !pages.dismiss_modal(8), "no repeated close");
    expect(pages.open(8) && pages.inline_open(8), "reusing a slot starts closed until clicked");
    expect(!pages.dismiss_modal(8) && pages.inline_open(8), "an old modal cannot close a new inline page");
    expect(pages.show_modal(8) && pages.dismiss_modal(8) && !pages.inline_open(8), "modal dismissal closes its page");
    expect(pages.open(8) && pages.take_refresh(8), "explicitly reopening refreshes the new page");
    printf("%d option state checks\n", checks);
}

int main() {
    check_option_states();
    check_numbers();
    for (const char* n : {"select_new", "select_label", "select_option_new", "ui_select_option_new_str", "select_options",
                          "select_value", "select_into_any", "ui_select_size", "ui_select_slot", "ui_select_option_size"})
        check(n, PagePart::kDropdowns);
    for (const char* n : {"switch_new", "switch_label", "switch_description", "switch_row", "button_new", "child_button",
                          "ui_switch_size", "ui_switch_inner", "ui_switch_slot", "ui_button_size", "ui_button_slot"})
        check(n, PagePart::kWidgets);
    for (const char* n : {"div", "child_div", "child_any", "div_into_any", "alloc_or_oom", "ui_style_box", "selected", ""})
        check(n, PagePart::kPages);

    auto expect = [](const char* label, bool ok) {
        printf("%s %s\n", ok ? "PASS" : "FAIL", label);
        fails += !ok;
    };
    using Tab = CinderTab;
    constexpr CinderTabLayout two{true, true, false}, three{true, false, false}, mac{false, false, false};
    constexpr CinderTabLayout two_dev{true, true, true}, three_dev{true, false, true}, mac_dev{false, false, true};
    CinderTabs tabs;
    expect("no navigation before the page opens", !tabs.select(Tab::Themes, two));
    expect("two slots need the tab row", two.show_tabs(0) && !two.show_tabs(1));
    expect("three slots already have direct tabs", !three.show_tabs(0) && !three.show_tabs(1) && !three.show_tabs(2));
    expect("developer tools add the row only to Cinder", three_dev.show_tabs(0) &&
           !three_dev.show_tabs(1) && !three_dev.show_tabs(2));
    expect("mac has no theme entry", !mac.show_tabs(0) && !mac.visible(Tab::Themes));
    expect("ignore an unsupported fallback", !CinderTabLayout{false, true, false}.show_tabs(0));
    expect("General by default", tabs.page(0, two) == Tab::General);
    expect("development hidden until enabled", !tabs.select(Tab::Development, two));
    expect("themes in Cinder", tabs.select(Tab::Themes, two) && tabs.page(0, two) == Tab::Themes);
    expect("themes independent of dev", tabs.page(0, two_dev) == Tab::Themes);
    expect("dev available immediately", tabs.select(Tab::Development, two_dev) && tabs.page(0, two_dev) == Tab::Development);
    expect("settings import switches dev off", tabs.page(0, two) == Tab::General);
    expect("stale click cannot reopen dev", !tabs.select(Tab::Development, two));
    expect("plugin tab", tabs.select(Tab::Plugins, two_dev) && tabs.page(0, two_dev) == Tab::Plugins);
    expect("direct themes shortcut", tabs.page(2, three_dev) == Tab::Themes);
    expect("old click outside Cinder", !tabs.select(Tab::Development, three_dev));
    expect("direct plugins shortcut", tabs.page(1, three) == Tab::Plugins);
    expect("no extra row by default", tabs.page(0, three) == Tab::General && !tabs.select(Tab::Plugins, three));
    expect("third slot with dev enabled", tabs.select(Tab::Themes, three_dev) && tabs.page(0, three_dev) == Tab::Themes);
    expect("hiding the row resets its selection", tabs.page(0, three) == Tab::General &&
           tabs.page(0, three_dev) == Tab::General);
    expect("unsupported host ignores theme shortcut", tabs.page(2, mac) == Tab::General);
    expect("mac with development", mac_dev.show_tabs(0) && tabs.page(0, mac_dev) == Tab::General &&
           tabs.select(Tab::Development, mac_dev) && tabs.page(0, mac_dev) == Tab::Development);
    expect("no themes where unsupported", !tabs.select(Tab::Themes, mac_dev));
    expect("mac returns to General", tabs.page(0, mac) == Tab::General);
    expect("unknown tab", !tabs.select(static_cast<Tab>(99), two_dev));

    printf("%d failed\n", fails);
    return fails != 0;
}
