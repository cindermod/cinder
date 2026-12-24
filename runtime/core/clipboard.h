#pragma once
// Text on the clipboard through Phoenix (Linux). See core/clipboard.cpp.
#include <string>

bool clipboard_install();
// Copies `text` on the UI thread's next frame. False: not possible here, the caller tries something else. Any thread.
bool clipboard_copy(const std::string& text);
