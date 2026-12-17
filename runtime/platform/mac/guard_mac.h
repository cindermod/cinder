#pragma once
// Fault guard for Cinder's calls into Phoenix on macOS, the counterpart of the Windows code's
// __try/__except (see guard_mac.cpp).
#include <cstddef>
#include <type_traits>

// Routes this thread's hardware faults (bad access, bad instruction, arithmetic, brk: Rust's
// abort) to Cinder's handler through a thread-level Mach exception port, which the kernel asks
// before the task-level ports and signal handlers Phoenix installs. Call once, on a Cinder thread.
bool mac_guard_thread();
// Runs fn(ctx). False if it faulted (on a thread set up with mac_guard_thread) or a Rust panic
// unwound into it. After a false return the callee's state (locks, allocations) is unknown: stop
// calling into that subsystem.
bool mac_guarded(void (*fn)(void*), void* ctx);
template <class F>
bool mac_guarded(F&& f) {
    using T = std::remove_reference_t<F>;
    return mac_guarded([](void* p) { (*(T*)p)(); }, (void*)&f);
}
// The last fault the guard recovered from, for the log: exception type, faulting pc and address.
void mac_guard_last_fault(int* exc, unsigned long long* pc, unsigned long long* addr);
// Copies n bytes that may be unmapped (mach_vm_read_overwrite): false instead of a crash. For
// reads of Phoenix's memory on Phoenix's own threads, where the guard cannot be armed.
bool mac_safe_read(void* dst, const void* src, size_t n);
// Logs who handles crashes in this process (task exception ports, signal handlers).
void mac_guard_log_handlers();
