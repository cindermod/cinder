#pragma once
// Plugins and themes off for this one start, so that Discord opens although one of them crashes it and the user can turn
// that one off. Cinder itself and its settings pages work as usual; what is saved stays saved, and a change made now counts
// at the next start. Linux: the launcher asks for it with CINDER_SAFE_MODE (patcher/linux_crash.py, `cinder --safe`).
// On other systems it is always Off.
#include <atomic>

enum class SafeMode { Off, Asked, Crashed };   // Crashed: Discord closed right after its last starts

inline std::atomic<SafeMode> g_safe_mode{SafeMode::Off};
inline SafeMode cinder_safe_mode() { return g_safe_mode.load(std::memory_order_relaxed); }
inline bool cinder_safe_start() { return cinder_safe_mode() != SafeMode::Off; }

// Reads CINDER_SAFE_MODE and takes it out of the environment: a relaunch from inside Discord is an ordinary start.
// Before the first setting is asked for (platform/linux/safe_mode.cpp).
void cinder_safe_mode_begin();
