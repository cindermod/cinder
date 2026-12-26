// The name a debugger, a profiler and `top -H` show for one of Cinder's own threads. Without it a thread on Linux
// has the name of the one that started it, which is Discord's. At most 15 bytes (Linux keeps no more).
#pragma once
#ifndef _WIN32
#include <pthread.h>
#endif

// For the calling thread. Windows: nothing is set.
inline void cinder_thread_name([[maybe_unused]] const char* name) {
#if defined(__APPLE__)
    pthread_setname_np(name);
#elif defined(__linux__)
    pthread_setname_np(pthread_self(), name);
#endif
}
