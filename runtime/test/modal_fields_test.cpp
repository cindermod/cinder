// ui/modal.cpp: a letter typed in any of Cinder's text fields has the view around it drawn again, however many fields there are.
// Linux only. Run: runtime/test/modal_fields_test.sh
#include <algorithm>
#include "test/modal_phoenix.h"

void modal_redraw_watch_field(const void* entity);

int main() {
    start();
    modal_request_open("a");
    frame();
    frame();
    const uint64_t window = g_windows["cinder:a"].id();
    std::vector<Entity> fields;
    for (int i = 0; i < 200; i++) modal_redraw_watch_field(&fields.emplace_back(entity_new()));
    const auto typed = [&](const Entity& e) {   // Phoenix tells the field, and its next frame tells the window's view
        g_notify_hook(kApp, e.gen, e.index);
        frame();
        return std::count(g_told.begin(), g_told.end(), window) == 1;
    };
    check("the first field", typed(fields[0]));
    check("the 64th and the 65th", typed(fields[63]) && typed(fields[64]));
    check("the 200th", typed(fields[199]));
    check("something else of Phoenix's: nothing", !typed(entity_new()));
    return g_bad != 0;
}
