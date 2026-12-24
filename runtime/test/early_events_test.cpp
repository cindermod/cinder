// core/early_events.h: gateway events from before the plugins are loaded are handed on once each, in order, whatever
// comes meanwhile, and take no more memory than they may. Run from runtime/: sh test/early_events_test.sh
#include <atomic>
#include <cstdio>
#include <memory>
#include <string>
#include <thread>
#include <vector>
#include "core/early_events.h"

static int fails = 0, total = 0;
static void ok(const char* name, bool pass) {
    total++;
    if (!pass) fails++;
    printf("%s %s\n", pass ? "PASS" : "FAIL", name);
}
static auto copy(std::string s) { return [s] { return std::make_shared<std::string>(s); }; }

int main() {
    std::vector<std::string> got;
    auto hand = [&](const std::string& type, EarlyEvents::Text text) { got.push_back(type + ":" + *text); };
    {
        EarlyEvents e;
        ok("not begun: the event goes on as usual", !e.keep("A", 1, copy("0")));
        e.begin();
        for (int i = 1; i <= 3; i++) ok("kept", e.keep("A", 1, copy(std::to_string(i))));
        ok("one that nobody may have is dealt with", e.keep("READY", 5, [] { return EarlyEvents::Text(); }));
        const EarlyEvents::Count n = e.open(hand);
        ok("handed on in order, once", got == std::vector<std::string>{"A:1", "A:2", "A:3"} && n.kept == 3 && n.bytes == 3 && !n.left_out);
        ok("from there on it goes on as usual", !e.keep("A", 1, copy("4")));
        got.clear();
        ok("nothing is handed on again", !e.open(hand).kept && got.empty());
    }
    {
        EarlyEvents e(10);
        e.begin();
        bool made = false;
        e.keep("A", 6, copy("123456"));
        ok("no room: dealt with, and not copied", e.keep("B", 5, [&] { made = true; return std::make_shared<std::string>("12345"); }) && !made);
        ok("a smaller one after it isn't kept either: no gap", e.keep("C", 1, copy("1")));
        const EarlyEvents::Count n = e.open(hand);
        ok("what there was room for, and how many not", got == std::vector<std::string>{"A:123456"} && n.kept == 1 && n.bytes == 6 && n.left_out == 2);
        got.clear();
    }
    {
        EarlyEvents e;
        e.begin();
        auto text = std::make_shared<std::string>("x");
        e.keep("A", 1, [&] { return text; });
        e.drop();
        ok("no plugins: freed, and later ones go on as usual", text.use_count() == 1 && !e.keep("A", 1, copy("2")));
        ok("nothing comes after that", !e.open(hand).kept && got.empty());
    }
    // The gateway's thread hands in numbers all the time, the start thread opens at some moment.
    bool in_order = true, some_kept = false, some_after = false;
    for (int round = 0; round < 200; round++) {
        EarlyEvents e;
        e.begin();
        std::vector<int> seen;   // written under e's lock until it is open, after that by the gateway's thread alone
        std::atomic<int> sent{0};
        std::thread gateway([&] {
            for (int i = 0; i < 2000; i++) {
                if (!e.keep("N", 4, copy(std::to_string(i)))) seen.push_back(i);
                sent = i + 1;
            }
        });
        while (sent < round * 5) std::this_thread::yield();
        const size_t kept = e.open([&](const std::string&, EarlyEvents::Text t) { seen.push_back(std::stoi(*t)); }).kept;
        gateway.join();
        some_kept = some_kept || kept > 0;
        some_after = some_after || kept < 2000;
        in_order = in_order && seen.size() == 2000;
        for (size_t i = 0; in_order && i < seen.size(); i++) in_order = seen[i] == (int)i;
    }
    ok("two threads: each once and in order", in_order && some_kept && some_after);
    printf("%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
