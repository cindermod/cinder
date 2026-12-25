// Fault guard on macOS (no SEH). Phoenix catches crashes with its own signal handlers and task
// exception ports; neither may see a fault in Cinder's REST calls, and a fault there must not take
// Discord down. So:
//   - The guarded thread (Cinder's REST worker) gets a thread-level Mach exception port. For a
//     hardware fault the kernel asks the thread's port first, then the task's, and raises a BSD
//     signal only if no port handled it.
//   - Our handler thread receives the exception. If the thread is inside mac_guarded(), it moves
//     the thread to a landing function that longjmps back into mac_guarded(), and replies
//     KERN_SUCCESS. Otherwise it replies KERN_FAILURE, so the fault goes on to Phoenix's handlers
//     and crashes as it would without Cinder (a Cinder bug outside a guarded call stays visible).
//   - Rust panics unwind instead of faulting: mac_guarded() catches them with catch (...).
// The handler thread does not allocate or log (the faulting thread may hold the malloc lock).
#include "platform/mac/guard_mac.h"
#include "core/platform.h"
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <mach/ndr.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <atomic>
#include <cstdint>
#include <mutex>

#include "core/log.h"

namespace {
struct Frame { jmp_buf jb; };

struct Slot {
    std::atomic<mach_port_t> thread{MACH_PORT_NULL};
    std::atomic<Frame*> frame{nullptr};
};
Slot g_slots[4];
mach_port_t g_port = MACH_PORT_NULL;
std::once_flag g_once;
std::atomic<int> g_last_exc{0};
std::atomic<uint64_t> g_last_pc{0}, g_last_addr{0};

// mach_exception_raise (EXCEPTION_DEFAULT | MACH_EXCEPTION_CODES), as MIG lays it out.
#pragma pack(push, 4)
struct ExcRequest {
    mach_msg_header_t head;
    mach_msg_body_t body;
    mach_msg_port_descriptor_t thread;
    mach_msg_port_descriptor_t task;
    NDR_record_t ndr;
    exception_type_t exception;
    mach_msg_type_number_t code_count;
    int64_t code[2];
};
struct ExcReply {
    mach_msg_header_t head;
    NDR_record_t ndr;
    kern_return_t ret;
};
#pragma pack(pop)
constexpr mach_msg_id_t kRaise = 2405;

extern "C" __attribute__((noreturn, used, noinline)) void cinder_guard_landing(Frame* f) { _longjmp(f->jb, 1); }

Slot* slot_of(mach_port_t thread) {
    for (Slot& s : g_slots)
        if (s.thread.load() == thread) return &s;
    return nullptr;
}

kern_return_t recover(mach_port_t thread, const ExcRequest* req) {
    Slot* s = slot_of(thread);
    Frame* f = s ? s->frame.load() : nullptr;
    if (!f) return KERN_FAILURE;
    arm_thread_state64_t st;
    mach_msg_type_number_t n = ARM_THREAD_STATE64_COUNT;
    if (thread_get_state(thread, ARM_THREAD_STATE64, (thread_state_t)&st, &n) != KERN_SUCCESS) return KERN_FAILURE;
    g_last_exc = req->exception;
    g_last_pc = (uint64_t)arm_thread_state64_get_pc(st);
    g_last_addr = req->code_count > 1 ? (uint64_t)req->code[1] : 0;
    // Run the landing function below the faulting frame (red zone left alone), 16-byte aligned.
    uint64_t sp = ((uint64_t)arm_thread_state64_get_sp(st) - 1024) & ~(uint64_t)15;
    arm_thread_state64_set_sp(st, sp);
    arm_thread_state64_set_fp(st, 0);
    arm_thread_state64_set_lr_fptr(st, nullptr);
    arm_thread_state64_set_pc_fptr(st, (void*)&cinder_guard_landing);
    st.__x[0] = (uint64_t)f;
    if (thread_set_state(thread, ARM_THREAD_STATE64, (thread_state_t)&st, ARM_THREAD_STATE64_COUNT) != KERN_SUCCESS)
        return KERN_FAILURE;
    s->frame = nullptr;   // one recovery per mac_guarded(); a second fault on the way out crashes
    return KERN_SUCCESS;
}

void handler_loop() {
    alignas(16) uint8_t buf[1024];
    for (;;) {
        auto* req = (ExcRequest*)buf;
        if (mach_msg(&req->head, MACH_RCV_MSG, 0, sizeof buf, g_port, MACH_MSG_TIMEOUT_NONE, MACH_PORT_NULL) != MACH_MSG_SUCCESS)
            continue;
        kern_return_t ret = KERN_FAILURE;
        if (req->head.msgh_id == kRaise && (req->head.msgh_bits & MACH_MSGH_BITS_COMPLEX) && req->body.msgh_descriptor_count == 2) {
            ret = recover(req->thread.name, req);
            mach_port_deallocate(mach_task_self(), req->thread.name);
            mach_port_deallocate(mach_task_self(), req->task.name);
        }
        if (ret != KERN_SUCCESS) cinder_log_flush();   // a crash: the log's last lines (no allocation, no lock waited for)
        ExcReply rep{};
        rep.head.msgh_bits = MACH_MSGH_BITS(MACH_MSGH_BITS_REMOTE(req->head.msgh_bits), 0);
        rep.head.msgh_remote_port = req->head.msgh_remote_port;
        rep.head.msgh_local_port = MACH_PORT_NULL;
        rep.head.msgh_id = req->head.msgh_id + 100;
        rep.head.msgh_size = sizeof rep;
        rep.ndr = NDR_record;
        rep.ret = ret;
        mach_msg(&rep.head, MACH_SEND_MSG, sizeof rep, 0, MACH_PORT_NULL, MACH_MSG_TIMEOUT_NONE, MACH_PORT_NULL);
    }
}

bool start_handler() {
    mach_port_t task = mach_task_self();
    if (mach_port_allocate(task, MACH_PORT_RIGHT_RECEIVE, &g_port) != KERN_SUCCESS) return false;
    if (mach_port_insert_right(task, g_port, g_port, MACH_MSG_TYPE_MAKE_SEND) != KERN_SUCCESS) return false;
    plat::start_thread(512 << 10, [] {
        pthread_setname_np("cinder-guard");
        handler_loop();
    });
    return true;
}
}  // namespace

bool mac_guard_thread() {
    static bool started = false;
    std::call_once(g_once, [] { started = start_handler(); });
    if (!started) return false;
    mach_port_t self = mach_thread_self();   // a reference the slot keeps: it names this thread for good
    Slot* free_slot = slot_of(MACH_PORT_NULL);
    exception_mask_t mask = EXC_MASK_BAD_ACCESS | EXC_MASK_BAD_INSTRUCTION | EXC_MASK_ARITHMETIC | EXC_MASK_BREAKPOINT;
    if (slot_of(self) || !free_slot ||
        thread_set_exception_ports(self, mask, g_port, EXCEPTION_DEFAULT | MACH_EXCEPTION_CODES, THREAD_STATE_NONE) != KERN_SUCCESS) {
        bool ok = slot_of(self) != nullptr;
        mach_port_deallocate(mach_task_self(), self);
        return ok;
    }
    free_slot->thread = self;
    return true;
}

bool mac_guarded(void (*fn)(void*), void* ctx) {
    mach_port_t self = mach_thread_self();
    Slot* s = slot_of(self);
    mach_port_deallocate(mach_task_self(), self);   // the slot holds its own reference
    if (!s) {   // not a guarded thread: Rust panics only
        try { fn(ctx); } catch (...) { return false; }
        return true;
    }
    Frame f;
    Frame* volatile prev = s->frame.load();
    if (_setjmp(f.jb)) {
        s->frame = prev;
        return false;
    }
    s->frame = &f;
    bool ok = true;
    try { fn(ctx); } catch (...) { ok = false; }
    s->frame = prev;
    return ok;
}

void mac_guard_last_fault(int* exc, unsigned long long* pc, unsigned long long* addr) {
    *exc = g_last_exc;
    *pc = g_last_pc;
    *addr = g_last_addr;
}

bool mac_safe_read(void* dst, const void* src, size_t n) {
    if (!n) return true;
    if (!src) return false;
    mach_vm_size_t got = 0;
    return mach_vm_read_overwrite(mach_task_self(), (mach_vm_address_t)src, n, (mach_vm_address_t)dst, &got) == KERN_SUCCESS &&
           got == n;
}

void mac_guard_log_handlers() {
    exception_mask_t masks[EXC_TYPES_COUNT];
    mach_port_t ports[EXC_TYPES_COUNT];
    exception_behavior_t behaviors[EXC_TYPES_COUNT];
    thread_state_flavor_t flavors[EXC_TYPES_COUNT];
    mach_msg_type_number_t count = EXC_TYPES_COUNT;
    if (task_get_exception_ports(mach_task_self(), EXC_MASK_ALL, masks, &count, ports, behaviors, flavors) == KERN_SUCCESS) {
        for (mach_msg_type_number_t i = 0; i < count; i++) {
            if (ports[i] == MACH_PORT_NULL) continue;
            vp_log("guard: task exception port: mask %#x behavior %#x", masks[i], behaviors[i]);
            mach_port_deallocate(mach_task_self(), ports[i]);
        }
    }
    const struct { int sig; const char* name; } sigs[] = {{SIGSEGV, "SEGV"}, {SIGBUS, "BUS"}, {SIGILL, "ILL"}, {SIGTRAP, "TRAP"}, {SIGABRT, "ABRT"}};
    for (auto& s : sigs) {
        struct sigaction sa{};
        if (sigaction(s.sig, nullptr, &sa) != 0) continue;
        bool custom = sa.sa_handler != SIG_DFL && sa.sa_handler != SIG_IGN;
        vp_log("guard: SIG%s handler %s%s", s.name, custom ? "installed" : "default", (sa.sa_flags & SA_ONSTACK) ? " (alt stack)" : "");
    }
}
