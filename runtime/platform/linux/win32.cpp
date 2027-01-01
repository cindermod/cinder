// Linux implementations behind platform/linux/include/windows.h.
#include <windows.h>
#include "core/no_throw.h"
#include <cxxabi.h>
#include <unwind.h>
#include <dirent.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <fnmatch.h>
#include <link.h>
#include <pthread.h>
#include <signal.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
#include <cerrno>
#include <condition_variable>
#include <mutex>
#include <shared_mutex>
#include <thread>
#include <typeinfo>

// ---------------------------------------------------------------- faults (core/seh.h)
static thread_local CinderFaultGuard* t_guard = nullptr;
static thread_local DWORD t_fault_code = 0;
DWORD GetExceptionCode() { return t_fault_code; }

CinderFaultGuard::CinderFaultGuard() : prev(t_guard) { t_guard = this; }
CinderFaultGuard::~CinderFaultGuard() { t_guard = prev; }

int cinder_guard_depth() {
    int n = 0;
    for (CinderFaultGuard* g = t_guard; g; g = g->prev) n++;
    return n;
}
static std::atomic<void (*)(int)> g_on_stop{nullptr};
void cinder_guard_on_stop(void (*fn)(int)) { g_on_stop = fn; }

void CinderFaultGuard::caught() noexcept {
    t_guard = prev;   // as on_fault does: the fallback is not guarded by its own block
    t_fault_code = CINDER_EXCEPTION;
    cinder_exception_stopped(__builtin_return_address(0));
}
void CinderFaultGuard::stopped() noexcept {
    if (auto fn = g_on_stop.load(std::memory_order_relaxed)) fn(cinder_guard_depth() + 1);
}

// ---- ending somebody else's exception in a catch (...)
// The C++ ABI (itanium-cxx-abi, "Exception Handling") calls an exception's exception_cleanup when the last catch that
// handles it ends. Rust's ends the process: only Rust may end a panic. libstdc++ keeps a caught foreign exception in
// caughtExceptions, as if there were a __cxa_exception around it, so its header is found from there.
namespace {
struct CaughtException {   // __cxa_exception up to its last member (unwind-cxx.h)
    void *type, *destructor, *unexpected, *terminate, *next;
    int handlers, switch_value;
    const void *action, *lsda;
    void *catch_temp, *adjusted;
    _Unwind_Exception header;
};

struct Boxed { void* data; void* const* vtable; };   // Box<dyn Any + Send>; the vtable: drop, size, align, ...
using PanicCleanup = Boxed (*)(_Unwind_Exception*);
std::atomic<PanicCleanup> g_panic_cleanup{nullptr};
std::atomic<uintptr_t> g_image{0}, g_image_end{0};

bool in_image(const void* p) { return (uintptr_t)p >= g_image && (uintptr_t)p < g_image_end; }

// Rust's own end of a panic it caught: the thread no longer counts as panicking, and the message is freed.
void end_panic(_Unwind_Reason_Code, _Unwind_Exception* e) {
    Boxed message = g_panic_cleanup.load()(e);
    if (message.vtable[0]) ((void (*)(void*))message.vtable[0])(message.data);
    if (message.vtable[1]) free(message.data);   // Phoenix's allocator is libc's (core/symbols.cpp)
}
}  // namespace

void cinder_panic_cleanup(void* fn, const void* image, const void* image_end) {
    g_image = (uintptr_t)image; g_image_end = (uintptr_t)image_end;
    g_panic_cleanup = (PanicCleanup)fn;
}

// (weak: a test that links this file needs no log)
extern void vp_log(const char* fmt, ...) __attribute__((weak));

void cinder_exception_stopped(const void* where) noexcept {
    auto* caught = *(CaughtException**)abi::__cxa_get_globals();
    if (!caught) return;   // not in a catch
    _Unwind_Exception& e = caught->header;
    // (asked only for a C++ one: libstdc++ would read the type from in front of a foreign one)
    const std::type_info* type = e.exception_class >> 8 == 0x474e5543432b2b /* GNUCC++ */ ? abi::__cxa_current_exception_type() : nullptr;
    const bool rust = memcmp(&e.exception_class, "MOZ\0RUST", 8) == 0;
    bool freed = false;
    if (!type) {
        // A Rust exception carries the address of a static of the std that threw it. Phoenix's function takes only its own.
        freed = rust && g_panic_cleanup.load() && in_image((const void*)e.exception_cleanup) && in_image(((void**)(&e + 1))[0]);
        e.exception_cleanup = freed ? &end_panic : nullptr;   // nothing: its memory stays
    }
    static std::atomic<int> said{0};
    if (!vp_log || said.fetch_add(1) >= 20) return;
    Dl_info in{};
    const char* file = dladdr(where, &in) && in.dli_fname ? strrchr(in.dli_fname, '/') : nullptr;
    vp_log("guard: %s%s stopped at %s+%#llx, the rest goes on%s", rust ? "a panic of Discord's" : type ? "a C++ exception " : "an exception",
           type ? type->name() : "", file ? file + 1 : "?", (unsigned long long)((uintptr_t)where - (uintptr_t)in.dli_fbase),
           rust && !freed ? " (its memory stays)" : "");
}

// Handlers others install for the fault signals (Rust's stack-overflow handler, the crash
// reporter) are kept here and run when a fault is not inside a __try: sigaction() below is the
// one every library in the process calls, since the runtime is preloaded.
static const int kFaults[] = {SIGSEGV, SIGBUS, SIGILL, SIGFPE};
static struct sigaction g_chained[NSIG];
static bool g_chained_set[NSIG];
static std::atomic<bool> g_installed{false};
using sigaction_fn = int (*)(int, const struct sigaction*, struct sigaction*);
static sigaction_fn real_sigaction() {
    static sigaction_fn f = (sigaction_fn)dlsym(RTLD_NEXT, "sigaction");
    return f;
}
static bool is_fault(int sig) { for (int s : kFaults) if (s == sig) return true; return false; }
static bool is_ours(int sig) { return is_fault(sig) || sig == SIGABRT; }

void (*cinder_unguarded_fault)(int, const siginfo_t*, const void*) = nullptr;   // platform/linux/crash_trace.cpp

static void (*g_before_crash)() = nullptr;
static std::atomic_flag g_crashing = ATOMIC_FLAG_INIT;   // a fault in fn itself must not call it again
void cinder_before_crash(void (*fn)()) { g_before_crash = fn; }

std::atomic<bool> cinder_crashed{false};   // a quit is none any more (platform/linux/exit.cpp)

// Not a guard's: written to the log (after the lines that still waited for it), then to whoever handled it before.
static void pass_on(int sig, siginfo_t* info, void* ctx) {
    cinder_crashed = true;
    if (g_before_crash && !g_crashing.test_and_set()) {
        g_before_crash();
        g_crashing.clear();
    }
    if (auto* trace = __atomic_load_n(&cinder_unguarded_fault, __ATOMIC_ACQUIRE)) trace(sig, info, ctx);
    const struct sigaction& c = g_chained[sig];
    if (g_chained_set[sig] && (c.sa_flags & SA_SIGINFO) && c.sa_sigaction) { c.sa_sigaction(sig, info, ctx); return; }
    if (g_chained_set[sig] && c.sa_handler != SIG_DFL && c.sa_handler != SIG_IGN) { c.sa_handler(sig); return; }
    // Nobody else handles it: default action. Returning re-runs the faulting instruction, which
    // now kills the process the normal way (core dump, crash handler process sees it). There is none
    // to run again for one that was sent (si_code <= 0), an abort among them.
    struct sigaction d = {};
    d.sa_handler = SIG_DFL;
    real_sigaction()(sig, &d, nullptr);
    if (sig == SIGFPE || sig == SIGILL || info->si_code <= 0) raise(sig);
}

// A Rust panic that can't go on, std::terminate, glibc's word on a broken heap. Never a guard's: nothing goes on after it.
static void on_abort(int sig, siginfo_t* info, void* ctx) { pass_on(sig, info, ctx); }

static void on_fault(int sig, siginfo_t* info, void* ctx) {
    if (CinderFaultGuard* g = t_guard) {
        t_fault_code = sig == SIGSEGV || sig == SIGBUS ? EXCEPTION_ACCESS_VIOLATION : (DWORD)sig;
        t_guard = g->prev;   // the frames between here and the guard are left without unwinding
        siglongjmp(g->env, 1);
    }
    pass_on(sig, info, ctx);
}

void cinder_fault_handler_install() {
    if (g_installed.exchange(true)) return;
    for (int s : {SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT}) {
        struct sigaction a = {}, old = {};
        a.sa_sigaction = s == SIGABRT ? on_abort : on_fault;
        a.sa_flags = SA_SIGINFO | SA_NODEFER | SA_ONSTACK;
        sigemptyset(&a.sa_mask);
        if (real_sigaction()(s, &a, &old) == 0 && old.sa_handler != SIG_DFL) {
            g_chained[s] = old;
            g_chained_set[s] = true;
        }
    }
}

// Interposed: a library installing a fault handler after us is chained behind ours instead of
// replacing it. Asked for the current one, it sees its own (or the default), never ours.
extern "C" __attribute__((visibility("default"))) int sigaction(int sig, const struct sigaction* act, struct sigaction* old) {
    if (!g_installed || sig <= 0 || sig >= NSIG || !is_ours(sig)) return real_sigaction()(sig, act, old);
    if (old) {
        if (g_chained_set[sig]) *old = g_chained[sig];
        else { memset(old, 0, sizeof *old); old->sa_handler = SIG_DFL; }
    }
    if (act) {
        g_chained[sig] = *act;
        g_chained_set[sig] = act->sa_handler != SIG_DFL;
    }
    return 0;
}

extern "C" __attribute__((visibility("default"))) sighandler_t signal(int sig, sighandler_t h) {
    if (!g_installed || sig <= 0 || sig >= NSIG || !is_ours(sig)) {
        struct sigaction a = {}, old = {};
        a.sa_handler = h;
        sigemptyset(&a.sa_mask);
        a.sa_flags = SA_RESTART;
        if (real_sigaction()(sig, &a, &old) != 0) return SIG_ERR;
        return old.sa_handler;
    }
    sighandler_t prev = g_chained_set[sig] && !(g_chained[sig].sa_flags & SA_SIGINFO) ? g_chained[sig].sa_handler : SIG_DFL;
    struct sigaction a = {};
    a.sa_handler = h;
    g_chained[sig] = a;
    g_chained_set[sig] = h != SIG_DFL;
    return prev;
}

// ---------------------------------------------------------------- locks
static std::shared_mutex* srw(SRWLOCK* l) {
    void* cur = __atomic_load_n(&l->impl, __ATOMIC_ACQUIRE);
    if (cur) return (std::shared_mutex*)cur;
    auto* m = new std::shared_mutex;
    void* expected = nullptr;
    if (!__atomic_compare_exchange_n(&l->impl, &expected, (void*)m, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE)) {
        delete m;
        return (std::shared_mutex*)expected;
    }
    return m;
}
void AcquireSRWLockShared(SRWLOCK* l) { srw(l)->lock_shared(); }
void ReleaseSRWLockShared(SRWLOCK* l) { srw(l)->unlock_shared(); }
void AcquireSRWLockExclusive(SRWLOCK* l) { srw(l)->lock(); }
void ReleaseSRWLockExclusive(SRWLOCK* l) { srw(l)->unlock(); }

// ---------------------------------------------------------------- handles
namespace {
enum Kind : uint32_t { kThread = 0x54485244, kEvent = 0x45564e54, kFile = 0x46494c45, kFind = 0x46494e44 };
struct Handle { Kind kind; };
struct Event : Handle {
    std::mutex mu; std::condition_variable cv; bool manual, set;
};
struct Thread : Handle {
    std::mutex mu; std::condition_variable cv; bool done = false; int refs = 2;
};
struct File : Handle { int fd; };
struct Find : Handle { DIR* dir; std::string dir_path, pattern; };
thread_local DWORD t_last_error = 0;

void thread_release(Thread* t) {
    bool last;
    { std::lock_guard<std::mutex> lk(t->mu); last = --t->refs == 0; }
    if (last) delete t;
}
}

HANDLE CreateThread(void*, size_t, LPTHREAD_START_ROUTINE fn, LPVOID arg, DWORD, DWORD* id) {
    auto* t = new Thread;
    t->kind = kThread;
    try {
        std::thread([t, fn, arg] {
            cinder_no_throw("thread", [&] { fn(arg); });
            { std::lock_guard<std::mutex> lk(t->mu); t->done = true; }
            t->cv.notify_all();
            thread_release(t);
        }).detach();
    } catch (...) {
        delete t;
        return nullptr;
    }
    if (id) *id = 0;
    return t;
}

HANDLE CreateEventW(void*, BOOL manual_reset, BOOL initial, LPCWSTR) {
    auto* e = new Event;
    e->kind = kEvent; e->manual = manual_reset; e->set = initial;
    return e;
}
BOOL SetEvent(HANDLE h) {
    auto* e = (Event*)h;
    { std::lock_guard<std::mutex> lk(e->mu); e->set = true; }
    e->cv.notify_all();
    return TRUE;
}
BOOL ResetEvent(HANDLE h) {
    auto* e = (Event*)h;
    std::lock_guard<std::mutex> lk(e->mu); e->set = false;
    return TRUE;
}
DWORD WaitForSingleObject(HANDLE h, DWORD ms) {
    auto* hd = (Handle*)h;
    auto wait = [ms](std::unique_lock<std::mutex>& lk, std::condition_variable& cv, auto pred) {
        if (ms == INFINITE) { cv.wait(lk, pred); return true; }
        return cv.wait_for(lk, std::chrono::milliseconds(ms), pred);
    };
    if (hd->kind == kEvent) {
        auto* e = (Event*)h;
        std::unique_lock<std::mutex> lk(e->mu);
        if (!wait(lk, e->cv, [e] { return e->set; })) return WAIT_TIMEOUT;
        if (!e->manual) e->set = false;
        return WAIT_OBJECT_0;
    }
    if (hd->kind == kThread) {
        auto* t = (Thread*)h;
        std::unique_lock<std::mutex> lk(t->mu);
        return wait(lk, t->cv, [t] { return t->done; }) ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
    }
    return WAIT_OBJECT_0;
}
BOOL CloseHandle(HANDLE h) {
    if (!h || h == INVALID_HANDLE_VALUE) return FALSE;
    auto* hd = (Handle*)h;
    switch (hd->kind) {
    case kThread: thread_release((Thread*)h); break;
    case kEvent: delete (Event*)h; break;
    case kFile: close(((File*)h)->fd); delete (File*)h; break;
    default: return FALSE;
    }
    return TRUE;
}

void Sleep(DWORD ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
ULONGLONG GetTickCount64() {
    timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
    return (ULONGLONG)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
DWORD GetCurrentThreadId() { return (DWORD)syscall(SYS_gettid); }
DWORD GetCurrentProcessId() { return (DWORD)getpid(); }
DWORD GetLastError() { return t_last_error; }

static void fill(SYSTEMTIME* st, const tm& t, long ms) {
    st->wYear = (WORD)(t.tm_year + 1900); st->wMonth = (WORD)(t.tm_mon + 1); st->wDayOfWeek = (WORD)t.tm_wday;
    st->wDay = (WORD)t.tm_mday; st->wHour = (WORD)t.tm_hour; st->wMinute = (WORD)t.tm_min;
    st->wSecond = (WORD)t.tm_sec; st->wMilliseconds = (WORD)ms;
}
void GetLocalTime(SYSTEMTIME* st) {
    timespec ts; clock_gettime(CLOCK_REALTIME, &ts);
    tm t; localtime_r(&ts.tv_sec, &t); fill(st, t, ts.tv_nsec / 1000000);
}
void GetSystemTime(SYSTEMTIME* st) {
    timespec ts; clock_gettime(CLOCK_REALTIME, &ts);
    tm t; gmtime_r(&ts.tv_sec, &t); fill(st, t, ts.tv_nsec / 1000000);
}
static FILETIME to_filetime(time_t sec, long nsec) {
    // 100 ns intervals since 1601-01-01
    uint64_t v = ((uint64_t)sec + 11644473600ull) * 10000000ull + (uint64_t)nsec / 100;
    return FILETIME{(DWORD)v, (DWORD)(v >> 32)};
}
static uint64_t ft64(const FILETIME* f) { return ((uint64_t)f->dwHighDateTime << 32) | f->dwLowDateTime; }
static FILETIME ft_of(uint64_t v) { return FILETIME{(DWORD)v, (DWORD)(v >> 32)}; }
LONG CompareFileTime(const FILETIME* a, const FILETIME* b) {
    uint64_t x = ft64(a), y = ft64(b);
    return x < y ? -1 : x > y ? 1 : 0;
}
BOOL FileTimeToLocalFileTime(const FILETIME* in, FILETIME* out) {
    time_t sec = (time_t)(ft64(in) / 10000000ull - 11644473600ull);
    tm t;
    localtime_r(&sec, &t);
    *out = ft_of(ft64(in) + (uint64_t)((int64_t)t.tm_gmtoff * 10000000ll));
    return TRUE;
}
BOOL FileTimeToSystemTime(const FILETIME* in, SYSTEMTIME* out) {
    uint64_t v = ft64(in);
    time_t sec = (time_t)(v / 10000000ull - 11644473600ull);
    tm t;
    gmtime_r(&sec, &t);
    fill(out, t, (long)((v / 10000ull) % 1000ull));
    return TRUE;
}
BOOL SystemTimeToFileTime(const SYSTEMTIME* in, FILETIME* out) {
    tm t = {};
    t.tm_year = in->wYear - 1900; t.tm_mon = in->wMonth - 1; t.tm_mday = in->wDay;
    t.tm_hour = in->wHour; t.tm_min = in->wMinute; t.tm_sec = in->wSecond;
    time_t sec = timegm(&t);
    *out = ft_of(((uint64_t)sec + 11644473600ull) * 10000000ull + (uint64_t)in->wMilliseconds * 10000ull);
    return TRUE;
}
void GetSystemTimeAsFileTime(FILETIME* ft) {
    timespec ts; clock_gettime(CLOCK_REALTIME, &ts);
    *ft = to_filetime(ts.tv_sec, ts.tv_nsec);
}

// ---------------------------------------------------------------- strings
std::string cinder_utf8(const std::wstring& w) {
    std::string out;
    out.reserve(w.size());
    for (wchar_t wc : w) {
        uint32_t c = (uint32_t)wc;
        if (c < 0x80) out += (char)c;
        else if (c < 0x800) { out += (char)(0xC0 | (c >> 6)); out += (char)(0x80 | (c & 0x3F)); }
        else if (c < 0x10000) { out += (char)(0xE0 | (c >> 12)); out += (char)(0x80 | ((c >> 6) & 0x3F)); out += (char)(0x80 | (c & 0x3F)); }
        else { out += (char)(0xF0 | (c >> 18)); out += (char)(0x80 | ((c >> 12) & 0x3F)); out += (char)(0x80 | ((c >> 6) & 0x3F)); out += (char)(0x80 | (c & 0x3F)); }
    }
    return out;
}
std::wstring cinder_wide(const std::string& s) {
    std::wstring out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size();) {
        uint8_t b = (uint8_t)s[i];
        uint32_t c; int n;
        if (b < 0x80) { c = b; n = 1; }
        else if ((b & 0xE0) == 0xC0) { c = b & 0x1F; n = 2; }
        else if ((b & 0xF0) == 0xE0) { c = b & 0x0F; n = 3; }
        else if ((b & 0xF8) == 0xF0) { c = b & 0x07; n = 4; }
        else { out += (wchar_t)0xFFFD; i++; continue; }
        if (i + n > s.size()) { out += (wchar_t)0xFFFD; break; }
        bool ok = true;
        for (int k = 1; k < n; k++) {
            uint8_t x = (uint8_t)s[i + k];
            if ((x & 0xC0) != 0x80) { ok = false; break; }
            c = (c << 6) | (x & 0x3F);
        }
        if (!ok) { out += (wchar_t)0xFFFD; i++; continue; }
        out += (wchar_t)c;
        i += n;
    }
    return out;
}
int MultiByteToWideChar(UINT, DWORD, const char* s, int n, wchar_t* out, int cap) {
    std::wstring w = cinder_wide(n < 0 ? std::string(s) + '\0' : std::string(s, (size_t)n));
    if (cap == 0) return (int)w.size();
    if ((int)w.size() > cap) return 0;
    memcpy(out, w.data(), w.size() * sizeof(wchar_t));
    return (int)w.size();
}
int WideCharToMultiByte(UINT, DWORD, const wchar_t* s, int n, char* out, int cap, const char*, BOOL*) {
    std::string u = cinder_utf8(n < 0 ? std::wstring(s) + L'\0' : std::wstring(s, (size_t)n));
    if (cap == 0) return (int)u.size();
    if ((int)u.size() > cap) return 0;
    memcpy(out, u.data(), u.size());
    return (int)u.size();
}

// ---------------------------------------------------------------- files
// Paths come with "\\" from code written for Windows ("dir + L\"\\\\settings.json\""): taken as "/".
static std::string upath(const wchar_t* p) {
    std::string s = cinder_utf8(p);
    for (char& c : s) if (c == '\\') c = '/';
    return s;
}
FILE* _wfopen(const wchar_t* path, const wchar_t* mode) { return fopen(upath(path).c_str(), cinder_utf8(mode).c_str()); }
FILE* _wfsopen(const wchar_t* path, const wchar_t* mode, int) {
    if (*mode != L'a') return _wfopen(path, mode);
    int fd = open(upath(path).c_str(), O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0600);
    if (fd < 0) return nullptr;
    struct stat st{};
    if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_uid == geteuid() &&
        st.st_nlink == 1 && fchmod(fd, 0600) == 0) {
        if (FILE* f = fdopen(fd, "a")) return f;
    }
    close(fd);
    return nullptr;
}
BOOL CreateDirectoryW(LPCWSTR path, void*) {
    if (mkdir(upath(path).c_str(), 0755) == 0) return TRUE;
    t_last_error = errno == EEXIST ? ERROR_ALREADY_EXISTS : (DWORD)errno;
    return FALSE;
}
BOOL DeleteFileW(LPCWSTR path) { return unlink(upath(path).c_str()) == 0; }
BOOL MoveFileExW(LPCWSTR from, LPCWSTR to, DWORD) { return rename(upath(from).c_str(), upath(to).c_str()) == 0; }

static void stat_times(const struct stat& st, FILETIME& c, FILETIME& a, FILETIME& m) {
    c = to_filetime(st.st_ctim.tv_sec, st.st_ctim.tv_nsec);
    a = to_filetime(st.st_atim.tv_sec, st.st_atim.tv_nsec);
    m = to_filetime(st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
}
BOOL GetFileAttributesExW(LPCWSTR path, GET_FILEEX_INFO_LEVELS, void* out) {
    struct stat st;
    if (stat(upath(path).c_str(), &st) != 0) { t_last_error = ERROR_FILE_NOT_FOUND; return FALSE; }
    auto* d = (WIN32_FILE_ATTRIBUTE_DATA*)out;
    d->dwFileAttributes = S_ISDIR(st.st_mode) ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
    stat_times(st, d->ftCreationTime, d->ftLastAccessTime, d->ftLastWriteTime);
    d->nFileSizeHigh = (DWORD)((uint64_t)st.st_size >> 32); d->nFileSizeLow = (DWORD)st.st_size;
    return TRUE;
}

static bool find_fill(Find* f, WIN32_FIND_DATAW* out) {
    while (dirent* e = readdir(f->dir)) {
        if (fnmatch(f->pattern.c_str(), e->d_name, 0) != 0) continue;
        struct stat st = {};
        stat((f->dir_path + "/" + e->d_name).c_str(), &st);
        memset(out, 0, sizeof *out);
        out->dwFileAttributes = S_ISDIR(st.st_mode) ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
        stat_times(st, out->ftCreationTime, out->ftLastAccessTime, out->ftLastWriteTime);
        out->nFileSizeHigh = (DWORD)((uint64_t)st.st_size >> 32); out->nFileSizeLow = (DWORD)st.st_size;
        std::wstring n = cinder_wide(e->d_name);
        wcsncpy(out->cFileName, n.c_str(), MAX_PATH - 1);
        return true;
    }
    return false;
}
HANDLE FindFirstFileW(LPCWSTR pattern, WIN32_FIND_DATAW* out) {
    std::string p = upath(pattern);
    size_t slash = p.find_last_of('/');
    auto* f = new Find;
    f->kind = kFind;
    f->dir_path = slash == std::string::npos ? "." : p.substr(0, slash);
    f->pattern = slash == std::string::npos ? p : p.substr(slash + 1);
    f->dir = opendir(f->dir_path.c_str());
    if (!f->dir || !find_fill(f, out)) {
        if (f->dir) closedir(f->dir);
        delete f;
        t_last_error = ERROR_FILE_NOT_FOUND;
        return INVALID_HANDLE_VALUE;
    }
    return f;
}
BOOL FindNextFileW(HANDLE h, WIN32_FIND_DATAW* out) { return find_fill((Find*)h, out); }
BOOL FindClose(HANDLE h) {
    if (!h || h == INVALID_HANDLE_VALUE) return FALSE;
    auto* f = (Find*)h;
    closedir(f->dir);
    delete f;
    return TRUE;
}

HANDLE CreateFileW(LPCWSTR path, DWORD access, DWORD, void*, DWORD disposition, DWORD flags, HANDLE) {
    int o = (access & GENERIC_WRITE) ? ((access & GENERIC_READ) ? O_RDWR : O_WRONLY) : O_RDONLY;
    if (disposition == CREATE_ALWAYS) o |= O_CREAT | O_TRUNC;
    else if (disposition == OPEN_ALWAYS) o |= O_CREAT;
    if (flags & FILE_FLAG_WRITE_THROUGH) o |= O_DSYNC;
    int fd = open(upath(path).c_str(), o | O_CLOEXEC, 0644);
    if (fd < 0) { t_last_error = errno == ENOENT ? ERROR_FILE_NOT_FOUND : (DWORD)errno; return INVALID_HANDLE_VALUE; }
    auto* f = new File;
    f->kind = kFile; f->fd = fd;
    return f;
}
BOOL ReadFile(HANDLE h, void* buf, DWORD n, DWORD* got, void*) {
    ssize_t r = read(((File*)h)->fd, buf, n);
    if (got) *got = r < 0 ? 0 : (DWORD)r;
    return r >= 0;
}
BOOL WriteFile(HANDLE h, const void* buf, DWORD n, DWORD* put, void*) {
    size_t done = 0;
    while (done < n) {
        ssize_t r = write(((File*)h)->fd, (const char*)buf + done, n - done);
        if (r < 0) { if (errno == EINTR) continue; break; }
        done += (size_t)r;
    }
    if (put) *put = (DWORD)done;
    return done == n;
}
BOOL GetFileSizeEx(HANDLE h, LARGE_INTEGER* out) {
    struct stat st;
    if (fstat(((File*)h)->fd, &st) != 0) return FALSE;
    out->QuadPart = st.st_size;
    return TRUE;
}
BOOL FlushFileBuffers(HANDLE h) { return fsync(((File*)h)->fd) == 0; }

// ---------------------------------------------------------------- memory
static int to_prot(DWORD p) {
    switch (p) {
    case PAGE_EXECUTE_READWRITE: return PROT_READ | PROT_WRITE | PROT_EXEC;
    case PAGE_EXECUTE_READ: return PROT_READ | PROT_EXEC;
    case PAGE_READWRITE: return PROT_READ | PROT_WRITE;
    case PAGE_READONLY: return PROT_READ;
    default: return PROT_NONE;
    }
}
static DWORD from_prot(int p) {
    if ((p & PROT_EXEC) && (p & PROT_WRITE)) return PAGE_EXECUTE_READWRITE;
    if (p & PROT_EXEC) return PAGE_EXECUTE_READ;
    if (p & PROT_WRITE) return PAGE_READWRITE;
    if (p & PROT_READ) return PAGE_READONLY;
    return PAGE_NOACCESS;
}
// Current protection of the page holding p, from /proc/self/maps; -1 if unmapped.
static int page_prot(uintptr_t p, uintptr_t* lo = nullptr, uintptr_t* hi = nullptr) {
    FILE* f = fopen("/proc/self/maps", "r");
    if (!f) return -1;
    char line[512];
    int prot = -1;
    while (fgets(line, sizeof line, f)) {
        unsigned long a, b; char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &a, &b, perms) != 3) continue;
        if (p >= a && p < b) {
            prot = (perms[0] == 'r' ? PROT_READ : 0) | (perms[1] == 'w' ? PROT_WRITE : 0) | (perms[2] == 'x' ? PROT_EXEC : 0);
            if (lo) *lo = a;
            if (hi) *hi = b;
            break;
        }
    }
    fclose(f);
    return prot;
}
BOOL VirtualProtect(void* p, size_t n, DWORD prot, DWORD* old) {
    uintptr_t page = (uintptr_t)sysconf(_SC_PAGESIZE);
    uintptr_t a = (uintptr_t)p & ~(page - 1), b = ((uintptr_t)p + n + page - 1) & ~(page - 1);
    int cur = page_prot((uintptr_t)p);
    if (old) *old = cur < 0 ? PAGE_NOACCESS : from_prot(cur);
    return mprotect((void*)a, b - a, to_prot(prot)) == 0;
}
void* VirtualAlloc(void* hint, size_t n, DWORD, DWORD prot) {
    void* p = mmap(hint, n, to_prot(prot), MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    return p == MAP_FAILED ? nullptr : p;
}
BOOL VirtualFree(void* p, size_t n, DWORD) { return munmap(p, n ? n : (size_t)sysconf(_SC_PAGESIZE)) == 0; }
size_t VirtualQuery(const void* p, MEMORY_BASIC_INFORMATION* out, size_t) {
    uintptr_t lo = 0, hi = 0;
    int prot = page_prot((uintptr_t)p, &lo, &hi);
    memset(out, 0, sizeof *out);
    if (prot < 0) { out->State = 0x10000; /* MEM_FREE */ out->Protect = PAGE_NOACCESS; return sizeof *out; }
    out->BaseAddress = out->AllocationBase = (void*)lo;
    out->RegionSize = hi - lo;
    out->State = MEM_COMMIT;
    out->Protect = out->AllocationProtect = from_prot(prot);
    return sizeof *out;
}
BOOL FlushInstructionCache(HANDLE, const void*, size_t) { return TRUE; }   // x86: coherent

// ---------------------------------------------------------------- the main executable
static uint8_t* g_exe_lo = nullptr;
static uint8_t* g_exe_hi = nullptr;
// Its readable PT_LOAD segments [lo, hi): the image is not one mapping, the gaps between segments
// are unmapped. Fixed size: find_exe runs from the constructor, before anything may allocate.
struct ExeSegment { uintptr_t lo, hi; };
static ExeSegment g_exe_segs[16];
static int g_exe_nsegs = 0;
static void find_exe() {
    if (g_exe_lo) return;
    dl_iterate_phdr([](dl_phdr_info* info, size_t, void*) -> int {
        // The first object is the main program (empty name).
        uintptr_t hi = 0;
        for (int i = 0; i < info->dlpi_phnum; i++) {
            const auto& ph = info->dlpi_phdr[i];
            if (ph.p_type != PT_LOAD) continue;
            uintptr_t a = info->dlpi_addr + ph.p_vaddr, b = a + ph.p_memsz;
            hi = std::max<uintptr_t>(hi, b);
            if ((ph.p_flags & PF_R) && ph.p_memsz && g_exe_nsegs < (int)(sizeof g_exe_segs / sizeof *g_exe_segs))
                g_exe_segs[g_exe_nsegs++] = {a, b};
        }
        g_exe_lo = (uint8_t*)info->dlpi_addr;
        g_exe_hi = (uint8_t*)hi;
        return 1;
    }, nullptr);
}
uint8_t* cinder_exe_lo() { find_exe(); return g_exe_lo; }
uint8_t* cinder_exe_hi() { find_exe(); return g_exe_hi; }
bool cinder_exe_readable(const void* p, size_t n) {
    find_exe();
    uintptr_t a = (uintptr_t)p;
    if (a + n < a) return false;
    for (int i = 0; i < g_exe_nsegs; i++)
        if (a >= g_exe_segs[i].lo && a + n <= g_exe_segs[i].hi) return true;
    return false;
}
