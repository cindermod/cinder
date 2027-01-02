// ui/modal.cpp: when Cinder hears that Phoenix closed a window (a click beside it, Escape), at the latest at the next click.
// Linux only. Run: runtime/test/modal_look_test.sh
#include "test/modal_phoenix.h"

void modal_look();
void modal_set_closed_listener(void (*fn)(const std::string& key));

static std::vector<std::string> g_heard;

int main() {
    using V = std::vector<std::string>;
    start();
    modal_set_closed_listener([](const std::string& key) { g_heard.push_back(key); });
    modal_look();
    modal_request_open("a");
    modal_request_open("b");
    frame();
    check("two windows are open", g_windows.size() == 2);
    modal_look();
    check("a click in one: both are still there", g_heard.empty());
    phoenix_closes("cinder:a");
    frame();
    check("Phoenix closed one: the next frames don't look at once", g_heard.empty());
    modal_look();
    check("a click does", g_heard == V{"a"} && g_page_heard == V{"a"});
    modal_look();
    check("... once", g_heard.size() == 1);
    modal_request_open("a");
    frame();
    check("it opens again at once", g_windows.size() == 2);
    phoenix_closes("cinder:a");
    phoenix_closes("cinder:b");
    modal_look();
    check("both are closed", g_heard.size() == 3);
    return g_bad != 0;
}
