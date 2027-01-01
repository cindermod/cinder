// Which of Phoenix's windows says what is open, by its title: "#general | server - Discord", "@name - Discord",
// "Friends - Discord", or "Discord" for a page without a name. Other windows (a popped out call, the updater) have titles
// too. Apart from Windows, so test/page_title_test.cpp runs it. For core/page_title.cpp.
#pragma once
#include <string_view>

inline bool page_title_ours(std::wstring_view t) {
    constexpr std::wstring_view name = L"Discord", end = L" - Discord";
    return t == name || (t.size() > end.size() && t.substr(t.size() - end.size()) == end);
}

// The first window with such a title is the main one, until it is gone (alive: IsWindow).
struct PageWindow {
    void* main = nullptr;
    template <class Alive>
    bool take(void* window, std::wstring_view title, Alive alive) {
        if (!window || !page_title_ours(title)) return false;
        if (main != window && main && alive(main)) return false;
        main = window;
        return true;
    }
};
