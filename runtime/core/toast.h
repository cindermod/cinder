#pragma once
// Phoenix's own toasts (Vencord's Toasts.show). See core/toast.cpp.
#include <cstdint>
#include <string>

bool toast_install(uint8_t* exe);
bool toast_available();
// Queues a toast; shown by the UI thread on its next frame. kind: 0 message, 1 success, 2 failure.
// Safe from any thread.
void toast_show(const std::string& text, int kind);
