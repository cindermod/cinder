#pragma once
// Drawing over all of Discord's window at the end of each frame, and following the mouse in it (Linux,
// platform/linux/over_window.cpp). For what is on top of everything and takes no clicks: oneko's cat.
struct OverWindow {
    // UI thread, last in each frame of Discord's main window: draws with Window (own_picture_paint, core/inline_icons.h).
    // Its size is in logical pixels.
    void (*paint)(void* window, float width, float height);
    // UI thread, after each frame and each mouse or key event: where the mouse is, in logical pixels from the window's top
    // left corner. Often where it was.
    void (*mouse)(float x, float y);
    // UI thread, in the first frame without it: what it kept for drawing can go.
    void (*gone)();
};
// Puts the hooks in, once at start. They do nothing until over_window_set. False (logged): not on this build.
bool over_window_install();
// What is drawn from now on, null: nothing. Any thread; it has to stay there. One frame is asked for.
void over_window_set(const OverWindow* what);
// One more frame, for what paint draws. Any thread. A hidden window draws it when it is shown again.
void over_window_redraw();
