#pragma once
// What a crash leaves in cindercore.log on Linux (platform/linux/crash_trace.cpp). Windows: core/crashlog.cpp.
#include <signal.h>

// From here a fault that no guard of Cinder's expects (core/seh.h), or an abort, is written to fd: an open log, in
// append mode, that stays open.
void cinder_crash_trace_to(int fd);

// Set by it, called by the signal handler (platform/linux/win32.cpp) before it passes the signal on.
extern void (*cinder_unguarded_fault)(int sig, const siginfo_t* info, const void* context);
