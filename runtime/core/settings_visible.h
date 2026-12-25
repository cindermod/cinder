// Which answer Discord's settings_page_visible gets for the pages Cinder borrows
// (core/settings_entry.cpp). Pure logic, so test/settings_visible_test.cpp can run it.
//
// Cinder's category needs a "yes" only where Settings' sidebar lists a category's pages. Every
// other caller gets Discord's own answer, so what Discord shows elsewhere stays as it is (the
// settings gear's right-click menu lists the same categories, and without the real answer it
// would show the borrowed category's own entries). Accounts that see those pages anyway get a
// "yes" from Discord itself everywhere.
#pragma once
#include <cstdint>

// How many of Discord's frames above the hook may lie between it and the sidebar. On the Windows
// builds checked (2.0.101989, 2.0.102154, 2.0.102170) the sidebar's page list asks through
// settings_page_vec and its helpers: at most two frames between.
constexpr int kSidebarDepth = 3;

// The page to ask Discord's settings_page_subnav for: that function gives a page's entries of its own in the sidebar, which
// newer builds list under the page ("Overrides" and "Logging" under Developer Options). A page that is Cinder's
// has none: for page 0 Discord's function answers "no entries" before it reads anything (the scan checks that).
constexpr uint8_t settings_subnav_page(bool cinders, uint8_t page) { return cinders ? 0 : page; }

// fns: the functions holding the return addresses above the hook, the nearest first (nullptr
// where one is not known). True when the sidebar is one of the first kSidebarDepth.
constexpr bool sidebar_asks(const void* const* fns, int n, const void* sidebar) {
    for (int i = 0; i < n && i < kSidebarDepth; i++)
        if (fns[i] && fns[i] == sidebar) return true;
    return false;
}

// Whether Discord's body dispatcher draws every borrowed page itself: each has a case of its own in its jump table.
// Page 1's case draws nothing, because Discord draws that page somewhere else. On Canary 2.0.102220 the staff pages
// share that case: Cinder's hook is never asked for them, and its rows would open Discord's internal pages.
constexpr bool settings_pages_drawn(const int32_t* jump, const uint8_t* pages, int n) {
    for (int i = 0; i < n; i++)
        if (jump[pages[i]] == jump[1]) return false;
    return true;
}

// borrowed: the page is one Cinder borrows; cinder_on: the category is Cinder's; for_sidebar:
// asked by the sidebar's page list (sidebar_asks); real: Discord's own answer.
constexpr bool settings_visible_answer(bool borrowed, bool cinder_on, bool for_sidebar, bool real) {
    return borrowed && cinder_on && for_sidebar ? true : real;
}

// Linux: Discord asks whether a page has a view of its own, and calls the dispatcher, where Cinder draws, only if not.
// The answer to it. cinders: the page is Cinder's now; real: Discord's own answer.
constexpr bool settings_view_answer(bool cinders, bool real) { return !cinders && real; }
