#pragma once
// Plugin elements in Phoenix's UI at fixed slots (ui/ui_inject.cpp, js/cinder/ui.js).
#include <cstdint>
#include <string>

// Hooks the slot sites found on this build. Call after native_page_init.
bool ui_inject_install(uint8_t* exe);
// From the JS thread: a slot's description (JSON, see js/cinder/ui.js), "" to remove it.
void ui_inject_set(const std::string& slot, const std::string& json);
// Clicks on plugin elements: (click id, button 0 left / 2 right).
void ui_inject_set_click_listener(void (*fn)(uint64_t id, int button));
