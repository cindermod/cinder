#pragma once
// Fault-guarded blocks, written once for both platforms:
//     SEH_TRY { ...touch Phoenix's memory... } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { ...fallback... }
// Windows: structured exception handling (__try/__except). Linux: a SIGSEGV/SIGBUS/SIGILL/SIGFPE
// inside the block jumps to the fallback (platform/linux/include/windows.h, CinderFaultGuard);
// the filter expression is evaluated there, so `*code = GetExceptionCode(), ...` still records
// what happened. On both, no destructors run for the frames a fault leaves, so a guarded block
// holds no objects with destructors.
//
// A C++ exception or a Rust panic of Phoenix's ends the block too, on both. That one does run the
// destructors on its way, Phoenix's and Cinder's, so locks are let go and Phoenix's counters are
// right again; it costs nothing until it happens. On Linux the panic is ended with Phoenix's own
// function for that (cinder_panic_cleanup), and pthread_exit passes through (abi::__forced_unwind).
// But a panic on Phoenix's main thread never gets here: its panic hook runs before the unwinding,
// opens Discord's crash window and ends the program (exit code 101), as without Cinder. The guard
// stops panics on other threads, and a block's preconditions still have to rule panics out.
// No guarded call from inside a catch block: there libstdc++ ends the program (std::terminate) when
// a second exception that isn't a C++ one arrives. Leave the catch first, as SEH_EXCEPT does.
//
// Locals across the guard: on Linux the fault jumps back with siglongjmp, after which a local of
// the guarding function that was changed inside the block holds an indeterminate value (C11
// 7.13.2.1; gcc's -Wclobbered). So nothing changed inside the block is read after a fault:
//   - declare what the block computes inside it, and return or store the result from inside it:
//         SEH_TRY { u64 n = 0; for (...) n += p[i]; *out = n; return true; }
//         SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
//   - or put the guard in a small function of its own that returns its result (gcc never inlines a
//     function that calls setjmp), and assign that in the caller: `int n = line_draws(...)`.
// Not `volatile` on a loop's locals: it keeps them out of registers, a cost on hot paths. The
// helper's parameters must be PODs or pointers (MSVC: no __try where objects need unwinding).
// build.sh compiles everything with -Werror=clobbered, so gcc refuses such a local. test/seh_test.sh
// checks the guard with real faults.
//
// MSVC also refuses __try in a function that has any object it must destroy (C2712: locals,
// by-value parameters, temporaries); put the guarded code in a small helper of its own. Linux can't
// see that, so tools/seh_lint.mjs builds with CINDER_SEH_LINT (__try here too) and checks it.
#include <windows.h>
#if defined(__linux__)
#include <cxxabi.h>
#endif
#if defined(_WIN32) || defined(CINDER_SEH_LINT)
#define SEH_TRY __try
#define SEH_EXCEPT(...) __except (__VA_ARGS__)
#else
// if (no fault yet) try { block } catch { note it; goto the fallback } else the fallback: if (...) { fallback }
// The goto leaves the catch first: a fault in the fallback must not find an exception still being handled.
#define SEH_TRY if (CinderFaultGuard cinder_guard_; sigsetjmp(cinder_guard_.env, 0) == 0) try
#define SEH_EXCEPT(...) CINDER_SEH_EXCEPT_(__COUNTER__, __VA_ARGS__)
#define CINDER_SEH_EXCEPT_(n, ...) CINDER_SEH_EXCEPT_2_(n, __VA_ARGS__)
#define CINDER_SEH_EXCEPT_2_(n, ...) \
    catch (abi::__forced_unwind&) { throw; } \
    catch (...) { cinder_guard_.caught(); goto cinder_except_##n; } \
    else cinder_except_##n: if (cinder_guard_.stopped(); ((void)(__VA_ARGS__)), true)
#endif
