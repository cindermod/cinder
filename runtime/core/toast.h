#pragma once
// Phoenix's own toasts (Vencord's Toasts.show). See core/toast.cpp.
#include <cstdint>
#include <string>

bool toast_install(uint8_t* exe);
bool toast_available();
// Queues a toast; shown by the UI thread on its next frame. kind: 0 message, 1 success, 2 failure.
// Safe from any thread.
void toast_show(const std::string& text, int kind);
// Whether a toast alone tells the user all of it. Phoenix cuts a toast after two lines of about 30 letters, and one of
// Cinder's windows (window_open) covers it: a failure that is said there looks like a button that does nothing.
inline bool toast_is_enough(const std::string& text, int kind, bool window_open) { return text.size() <= 56 && (kind != 2 || !window_open); }
