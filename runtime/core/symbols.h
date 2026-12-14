#pragma once
// Symbols from vp-symbols.json (written by the patcher's locators for this exact Discord build).
#include <cstdint>

// Address of a symbol whose first bytes still match this build, nullptr otherwise (logged).
uint8_t* cinder_symbol(const char* name);
uint8_t* cinder_symbol_opt(const char* name);   // no log when absent
// MinHook detour on a verified symbol. Logs the outcome; false if missing or not installed.
bool cinder_hook(const char* name, void* detour, void** orig);
