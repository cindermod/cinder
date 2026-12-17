#pragma once
// One Cinder background thread for work that must not run on Phoenix's threads (parsing frames
// Cinder only reads, file writes). Jobs run in order.
#include <functional>

void cinder_defer(std::function<void()> job);
// Returns once every job queued before the call has run (for a hook that needs their results).
void cinder_defer_drain();
