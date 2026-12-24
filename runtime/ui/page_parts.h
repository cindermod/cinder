// What is lost when a build lacks one of the functions or fields Cinder's own pages are made of
// (ui/native_page.cpp). A dropdown is one control among many: without it the page says so in its place.
// Pure logic, so test/page_parts_test.cpp can run it.
#pragma once
#include <string_view>

enum class PagePart {
    kDropdowns,   // only dropdowns: the pages show the current value instead
    kWidgets,     // switches and buttons: settings pages and plugin pop-ups; plugin elements go on
    kPages,       // everything Cinder draws
};

// name: a function ("ui_select_new") or field ("ui_select_size"), with or without "ui_".
constexpr PagePart page_part(std::string_view name) {
    constexpr std::string_view ui = "ui_";
    if (name.substr(0, ui.size()) == ui) name.remove_prefix(ui.size());
    auto starts = [&](std::string_view with) { return name.substr(0, with.size()) == with; };
    if (starts("select_")) return PagePart::kDropdowns;
    if (starts("switch_") || starts("button_") || name == "child_button") return PagePart::kWidgets;
    return PagePart::kPages;
}
