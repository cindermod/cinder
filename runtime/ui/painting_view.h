#pragma once
// Which of Phoenix's views paints right now. gpui keeps a stack of the views it is drawing in the Window
// (field window_view_stack); the last one is what App::notify (ui_app_notify) takes to have only that view
// painted again. A forced frame does not do that: it draws the cached views as they were.
#include <cstdint>

// UI thread, while Phoenix paints in `window` (gpui's Window). The view's entity id, lo | hi << 32, as
// ui/modal.cpp keeps them. 0: not known on this build, nothing is being drawn, or that isn't a Window.
uint64_t painting_view(const void* window);
