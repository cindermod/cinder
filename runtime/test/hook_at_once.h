#pragma once
// For a test that links a hook installer with a stand-in MinHook: core/symbols.cpp's batch isn't
// there, so every hook goes in at once (MH_EnableHook) and a unit is only a marker. Include it in
// exactly one file of the test.
#include "core/hook_batch.h"

MH_STATUS cinder_enable_hook(void* target, const char*) { return MH_EnableHook(target); }
void cinder_hooks_unit_begin() {}
void cinder_hooks_unit_end() {}
void cinder_hooks_unit_fail() {}
void cinder_hooks_when_out(void*, void (*)()) {}
