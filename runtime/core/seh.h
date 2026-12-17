#pragma once
// Fault-guarded blocks, written once for both platforms:
//     SEH_TRY { ...touch Phoenix's memory... } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { ...fallback... }
// Windows: structured exception handling (__try/__except). Linux: a SIGSEGV/SIGBUS/SIGILL/SIGFPE
// inside the block jumps to the fallback (platform/linux/include/windows.h, CinderFaultGuard);
// the filter expression is evaluated there, so `*code = GetExceptionCode(), ...` still records
// what happened. On both, no destructors run for the frames a fault leaves, so a guarded block
// holds no objects with destructors.
#include <windows.h>
#ifdef _WIN32
#define SEH_TRY __try
#define SEH_EXCEPT(...) __except (__VA_ARGS__)
#else
#define SEH_TRY if (CinderFaultGuard cinder_guard_; sigsetjmp(cinder_guard_.env, 0) == 0)
#define SEH_EXCEPT(...) else if (((void)(__VA_ARGS__)), true)
#endif
