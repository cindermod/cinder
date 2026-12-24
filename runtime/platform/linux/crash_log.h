#pragma once
// A crash of Phoenix leaves a trace in cindercore.log (platform/linux/crash_log.cpp; core/crashlog.cpp on Windows).
#include <signal.h>

// fd: the open log. Before Phoenix's main().
void cinder_crash_log_install(int fd);

// Called by the fault handler (platform/linux/win32.cpp) for a crash that no guard catches, before the
// handler of whoever else wants it. Only async-signal-safe work.
extern void (*cinder_on_crash)(int sig, const siginfo_t* info, const void* context);
