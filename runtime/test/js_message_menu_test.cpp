// core/js_message_menu.h: when the JS plugins are asked again for an open message menu, and what is read of their answer.
// Linux: sh test/js_message_menu_test.sh. Windows: cl /std:c++20 /EHsc /I. /Ithird_party\json test\js_message_menu_test.cpp
#include "core/js_message_menu.h"
#include <cstdio>

static int g_failed = 0;
static void check(bool ok, const char* what) {
    printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) g_failed++;
}

int main() {
    JsMenuCache cache;
    uint64_t runs = 100, now = 50000;   // how often JS ran, the clock
    unsigned settings = 1;
    int asked = 0;
    std::string message = R"({"id":"5","content":"hi"})", got;
    auto menu = [&]() -> const std::vector<JsMenuPlugin>& {
        return cache.get(message, runs, settings, now, [&](const std::string& m, uint64_t& r) {
            asked++;
            got = m;
            r = ++runs;   // this call is one more run
            return std::string(R"([{"plugin":"Alice's","hide":["delete",7],"add":[{"id":"a","label":"A","danger":true,"after":"reply"},"no item"]},)"
                               R"({"plugin":"Nothing","hide":[],"add":[]},{"hide":["pin"]},{"plugin":"Odd","hide":"pin","add":{"id":"x"}},5])");
        });
    };
    const auto& first = menu();
    check(asked == 1 && got == message, "asked for a menu that opens");
    check(first.size() == 1 && first[0].plugin == "Alice's" && first[0].hide == std::vector<std::string>{"delete"} && first[0].add.size() == 1 &&
              first[0].add[0].id == "a" && first[0].add[0].danger && first[0].add[0].after == "reply", "values of the wrong type are left out");
    for (int i = 0; i < 7; i++) { now += 250; menu(); }
    check(asked == 1, "open for 1.75 s and nothing happened: not asked again");
    runs++;
    menu();
    check(asked == 2, "JS ran: asked again");
    menu();
    check(asked == 2, "once");
    settings++;
    menu();
    check(asked == 3, "a setting changed: asked again");
    message = R"({"id":"5","content":"edited"})";
    menu();
    check(asked == 4 && got == message, "the message changed: asked again");
    now += JsMenuCache::kMaxAge;
    menu();
    check(asked == 5, "an old answer is asked for again");
    JsMenuCache broken;
    const auto twins = js_menu_plugins(R"([{"plugin":"A","add":[{"id":"c-1","shown":"same"},{"id":"c-2","shown":"same"}]},{"plugin":"B","add":[{"id":"same"},{"id":"c-3","shown":"a-name-of-23-letters-abc"}]}])");
    check(twins.size() == 2 && twins[0].add[0].shown == "same" && twins[0].add[1].shown == "~2same" && twins[1].add[0].shown == "~3same" &&
          twins[0].add[1].id == "c-2" && twins[1].add[0].id == "same", "entries with the same id: each has its own for Discord, and its click's stays");
    check(broken.get("{}", 1, 1, 0, [](const std::string&, uint64_t&) { return std::string("not JSON"); }).empty() &&
              broken.get("{}", 1, 1, 1, [](const std::string&, uint64_t&) -> std::string { throw 1; }).empty(), "no answer: no items, and not asked again at once");
    printf(g_failed ? "%d failed\n" : "js_message_menu_test: ok\n", g_failed);
    return g_failed != 0;
}
