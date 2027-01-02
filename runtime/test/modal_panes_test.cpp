// ui/modal.cpp: a change in the chat bars draws every chat pane that is open again, and nothing opens in a window that was
// closed. Linux only. Run: runtime/test/modal_panes_test.sh
#include <algorithm>
#include "test/modal_phoenix.h"

void modal_redraw_note_pane(void* cx);
bool modal_redraw_pane();

static bool told(const Entity& e) { return std::count(g_told.begin(), g_told.end(), e.id()) == 1; }

int main() {
    const Entity workspace = start();
    check("no chat was drawn yet: nothing to ask for", !modal_redraw_pane());

    Context channel{kApp, entity_new()}, thread{kApp, entity_new()};
    for (Context* pane : {&channel, &thread, &channel, &thread}) modal_redraw_note_pane(pane);
    check("a thread beside its channel: the buttons changed", modal_redraw_pane());
    frame();
    check("... both panes are drawn again", told(channel.view) && told(thread.view));
    frame();
    check("... once", !told(channel.view) && !told(thread.view));

    entity_drop(thread.view);
    modal_redraw_pane();
    frame();
    check("the thread was closed: the channel alone", told(channel.view) && !told(thread.view));
    entity_drop(channel.view);
    Context next{kApp, entity_new()};
    modal_redraw_note_pane(&next);
    modal_redraw_pane();
    frame();
    check("another channel: its pane alone", told(next.view) && !told(channel.view));

    modal_request_open("a");
    frame();
    check("a window opens", g_windows.count("cinder:a") == 1);
    phoenix_closes("cinder:a");
    const Entity popout = entity_new();
    phoenix_uses(popout);
    phoenix_uses(workspace);
    modal_request_open("b");
    frame();
    check("... and after Phoenix used another of its windows, too", g_windows.count("cinder:b") == 1);

    entity_drop(workspace);   // closed to the tray, and opened again
    phoenix_uses(entity_new());
    modal_request_open("c");
    frame();
    check("Discord's window is new and was not drawn yet: nothing opens in the old one", g_windows.count("cinder:c") == 0);
    static int another;
    modal_capture(&another, kApp);
    Sleep(150);   // it looks again every 100 ms
    frame();
    check("... but in the new one, once it is drawn", g_windows.count("cinder:c") == 1);
    return g_bad != 0;
}
