#pragma once
#include <cstddef>
#include <string>

// Phoenix's SmolStr::new(out, ptr, len) (0xaefc9a9 on 2.0.101321, ~6400 callers) makes most of the
// short strings its UI shows. A plugin that wants to change one text adds a filter: the first filter
// that returns true replaces the text for that call. Filters run for every call on every thread, so
// they must be cheap: test a thread_local "armed" flag before anything else.
using SmolStrFilter = bool (*)(const char* ptr, size_t len, std::string& replacement);

// Adds a filter, installing the hook on first use. False if SmolStr::new is not found on this build.
bool cinder_smolstr_filter(SmolStrFilter filter);

// Builds a SmolStr in `out` (24 bytes) from UTF-8 text with Phoenix's own SmolStr::new (inline up to
// 23 bytes, else a shared Arc<str>), bypassing the filters. False if SmolStr::new is not found.
bool cinder_smolstr_make(void* out, const char* ptr, size_t len);
// Whether cinder_smolstr_make can work on this build.
bool cinder_smolstr_can_make();
// Releases a SmolStr made by Phoenix (a no-op unless it holds an Arc<str>).
void cinder_smolstr_drop(void* s);
