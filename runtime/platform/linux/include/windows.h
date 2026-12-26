#pragma once
// Linux stand-in for the part of <windows.h> the runtime uses. It is on the include path only
// in the Linux build (runtime/build.sh), so the shared sources keep their Win32 spelling:
//   - types and calling-convention macros (Phoenix's Linux build uses the SysV ABI, so
//     __fastcall/WINAPI are empty: a hook's parameter list maps to the same registers in order);
//   - fault guards (core/seh.h SEH_TRY/SEH_EXCEPT): a fault (SIGSEGV, SIGBUS, SIGILL, SIGFPE) inside a guarded block jumps to its
//     fallback block, like SEH. No C++ destructors run for the frames it leaves, as with SEH and
//     /EHsc, so guarded blocks stay free of objects with destructors (the same rule MSVC enforces);
//   - threads, events, interlocked ops, time, UTF-8/wide conversion, files, heap (libc malloc,
//     which Phoenix's Rust allocator also uses on Linux).
// Shell and COM APIs are not here: code using them is Windows-only (#ifdef _WIN32) and has a
// Linux counterpart in platform/linux/. Window-message calls compile and do nothing (see below).
#ifndef __linux__
#error "platform/linux/include is for the Linux build only"
#endif

#include <cstdarg>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cwchar>
#include <cwctype>
#include <csetjmp>
#include <strings.h>
#include <algorithm>
#include <atomic>
#include <string>

// ---------------------------------------------------------------- types
typedef int BOOL;
typedef unsigned char BYTE, UINT8, *LPBYTE, *PBYTE;
typedef signed char INT8;
typedef int16_t INT16;
typedef unsigned short WORD, UINT16;
typedef unsigned int UINT, DWORD, UINT32, *PUINT32, ULONG;
typedef int INT, INT32, LONG;
typedef int64_t LONGLONG, LONG64, INT64;
typedef uint64_t ULONGLONG, UINT64, DWORD64, ULONG64, SIZE_T;
typedef uintptr_t ULONG_PTR, UINT_PTR, DWORD_PTR;
typedef intptr_t LONG_PTR, INT_PTR;
typedef void VOID, *LPVOID, *PVOID, *HANDLE, *HMODULE, *HINSTANCE;
typedef const void* LPCVOID;
typedef wchar_t WCHAR;
typedef char CHAR;
typedef const char* LPCSTR;
typedef const wchar_t* LPCWSTR;
typedef wchar_t* LPWSTR;
typedef long HRESULT;

#define TRUE 1
#define FALSE 0
#define MAX_PATH 4096
#define INFINITE 0xFFFFFFFFu
#define WAIT_OBJECT_0 0u
#define WAIT_TIMEOUT 258u
#define INVALID_HANDLE_VALUE ((HANDLE)(intptr_t)-1)
#define CP_UTF8 65001
#define _TRUNCATE ((size_t)-1)
#define _SH_DENYNO 0x40
#define SUCCEEDED(hr) (((HRESULT)(hr)) >= 0)
#define FAILED(hr) (((HRESULT)(hr)) < 0)

#define WINAPI
#define CALLBACK
#define APIENTRY
#define __fastcall
#define __stdcall
#define __cdecl
#define __forceinline inline __attribute__((always_inline))
#define __declspec(x) __cinder_declspec_##x
#define __cinder_declspec_dllexport __attribute__((visibility("default")))
#define __cinder_declspec_noinline __attribute__((noinline))
#define __cinder_declspec_thread thread_local
#define __cinder_declspec_noreturn __attribute__((noreturn))

#ifndef _countof
#define _countof(a) (sizeof(a) / sizeof((a)[0]))
#endif
#ifndef ARRAYSIZE
#define ARRAYSIZE(a) _countof(a)
#endif

#define _ReturnAddress() __builtin_return_address(0)
#define _AddressOfReturnAddress() ((void*)((char*)__builtin_frame_address(0) + sizeof(void*)))
#define __debugbreak() __builtin_trap()

// ---------------------------------------------------------------- __try / __except
// A guard per __try, kept in a per-thread stack; the fault handler (platform/linux/win32.cpp)
// jumps to the innermost one. sigsetjmp does not save the signal mask (no syscall per __try): the
// handler is installed with SA_NODEFER, so nothing is left blocked after the jump.
struct CinderFaultGuard {
    sigjmp_buf env;
    CinderFaultGuard* prev;
    CinderFaultGuard();
    ~CinderFaultGuard();
    void caught() noexcept;    // in the catch (...) of core/seh.h: an exception or a panic ended the block
    void stopped() noexcept;   // the block ended early, by a fault or by one of those
};
// In a catch (...): makes the exception safe to end there. Rust ends the process when somebody else's catch frees
// one of its panics, so what frees it is changed first (platform/linux/win32.cpp). where: for the log.
void cinder_exception_stopped(const void* where) noexcept;
// Phoenix's own std::panicking::catch_unwind::cleanup (symbol rust_panic_cleanup) and where Phoenix's image lies: a
// panic of its code is then ended as Rust itself does. Without it the panic's memory stays, a few bytes each time.
void cinder_panic_cleanup(void* fn, const void* image, const void* image_end);
// How many guarded blocks this thread is in, and what to call when one ends early (depth: that one's, 1 for the
// outermost). core/js_lock.h gives back a lock taken inside it.
int cinder_guard_depth();
void cinder_guard_on_stop(void (*fn)(int depth));
// (core/seh.h spells the blocks SEH_TRY / SEH_EXCEPT: libstdc++ has its own __try macro.)
#define EXCEPTION_EXECUTE_HANDLER 1
#define EXCEPTION_CONTINUE_SEARCH 0
// What ended the last guarded block on this thread: EXCEPTION_ACCESS_VIOLATION, another signal's number, or
// CINDER_EXCEPTION for a C++ exception or a Rust panic (what Windows calls both).
DWORD GetExceptionCode();
#define EXCEPTION_ACCESS_VIOLATION 0xC0000005u
#define CINDER_EXCEPTION 0xE06D7363u
// Installs the fault handler (idempotent); done from the runtime's constructor.
void cinder_fault_handler_install();
// fn runs once a fault or abort() is about to end the process, in the signal handler: it may not allocate or lock.
void cinder_before_crash(void (*fn)());

// ---------------------------------------------------------------- interlocked
// Reads that use it run inside SEH_TRY, which is a fault guard on Linux (seh.h), so a bad
// pointer is caught there; this only has to say "readable".
inline BOOL IsBadReadPtr(const void*, size_t) { return 0; }
inline BOOL IsBadWritePtr(void*, size_t) { return 0; }
inline LONG InterlockedIncrement(volatile LONG* p) { return __atomic_add_fetch(p, 1, __ATOMIC_SEQ_CST); }
inline LONG InterlockedDecrement(volatile LONG* p) { return __atomic_sub_fetch(p, 1, __ATOMIC_SEQ_CST); }
inline unsigned InterlockedIncrement(volatile unsigned* p) { return __atomic_add_fetch(p, 1, __ATOMIC_SEQ_CST); }
inline LONG64 InterlockedIncrement64(volatile LONG64* p) { return __atomic_add_fetch(p, 1, __ATOMIC_SEQ_CST); }
inline LONG64 InterlockedDecrement64(volatile LONG64* p) { return __atomic_sub_fetch(p, 1, __ATOMIC_SEQ_CST); }
inline LONG InterlockedExchange(volatile LONG* p, LONG v) { return __atomic_exchange_n(p, v, __ATOMIC_SEQ_CST); }
inline LONG InterlockedExchangeAdd(volatile LONG* p, LONG v) { return __atomic_fetch_add(p, v, __ATOMIC_SEQ_CST); }
inline LONG InterlockedCompareExchange(volatile LONG* p, LONG x, LONG cmp) {
    __atomic_compare_exchange_n(p, &cmp, x, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); return cmp;
}
inline LONG64 InterlockedCompareExchange64(volatile LONG64* p, LONG64 x, LONG64 cmp) {
    __atomic_compare_exchange_n(p, &cmp, x, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); return cmp;
}
template <class T> inline T* InterlockedCompareExchangePointer(T* volatile* p, T* x, T* cmp) {
    __atomic_compare_exchange_n(p, &cmp, x, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); return cmp;
}

inline LONG64 _InterlockedIncrement64(volatile LONG64* p) { return InterlockedIncrement64(p); }
inline LONG64 _InterlockedDecrement64(volatile LONG64* p) { return InterlockedDecrement64(p); }
inline LONG64 _InterlockedExchangeAdd64(volatile LONG64* p, LONG64 v) { return __atomic_fetch_add(p, v, __ATOMIC_SEQ_CST); }
#define _strtoui64 strtoull
#define _strtoi64 strtoll

// ---------------------------------------------------------------- locks
struct SRWLOCK { void* impl; };
#define SRWLOCK_INIT {nullptr}
void AcquireSRWLockShared(SRWLOCK*);
void ReleaseSRWLockShared(SRWLOCK*);
void AcquireSRWLockExclusive(SRWLOCK*);
void ReleaseSRWLockExclusive(SRWLOCK*);
inline void InitializeSRWLock(SRWLOCK* l) { l->impl = nullptr; }

// ---------------------------------------------------------------- threads, events, time
typedef DWORD (*LPTHREAD_START_ROUTINE)(LPVOID);
// Starts a detached thread; the handle is only good for CloseHandle (and WaitForSingleObject).
HANDLE CreateThread(void* attrs, size_t stack, LPTHREAD_START_ROUTINE fn, LPVOID arg, DWORD flags, DWORD* id);
HANDLE CreateEventW(void* attrs, BOOL manual_reset, BOOL initial, LPCWSTR name);
BOOL SetEvent(HANDLE);
BOOL ResetEvent(HANDLE);
DWORD WaitForSingleObject(HANDLE, DWORD ms);
BOOL CloseHandle(HANDLE);
void Sleep(DWORD ms);
ULONGLONG GetTickCount64();
DWORD GetCurrentThreadId();
DWORD GetCurrentProcessId();
DWORD GetLastError();
#define ERROR_ALREADY_EXISTS 183
#define ERROR_FILE_NOT_FOUND 2

struct SYSTEMTIME { WORD wYear, wMonth, wDayOfWeek, wDay, wHour, wMinute, wSecond, wMilliseconds; };
struct FILETIME { DWORD dwLowDateTime, dwHighDateTime; };
union ULARGE_INTEGER { struct { DWORD LowPart; DWORD HighPart; }; ULONGLONG QuadPart; };
LONG CompareFileTime(const FILETIME* a, const FILETIME* b);
BOOL FileTimeToLocalFileTime(const FILETIME* in, FILETIME* out);
BOOL FileTimeToSystemTime(const FILETIME* in, SYSTEMTIME* out);
BOOL SystemTimeToFileTime(const SYSTEMTIME* in, FILETIME* out);
void GetLocalTime(SYSTEMTIME*);
void GetSystemTime(SYSTEMTIME*);
void GetSystemTimeAsFileTime(FILETIME*);

// ---------------------------------------------------------------- heap (libc, as Phoenix's allocator)
inline HANDLE GetProcessHeap() { return (HANDLE)1; }
#define HEAP_ZERO_MEMORY 0x8
inline void* HeapAlloc(HANDLE, DWORD flags, size_t n) { return (flags & HEAP_ZERO_MEMORY) ? calloc(1, n ? n : 1) : malloc(n ? n : 1); }
inline void* HeapReAlloc(HANDLE, DWORD, void* p, size_t n) { return realloc(p, n ? n : 1); }
inline BOOL HeapFree(HANDLE, DWORD, void* p) { free(p); return TRUE; }

// ---------------------------------------------------------------- strings
int MultiByteToWideChar(UINT cp, DWORD flags, const char* s, int n, wchar_t* out, int cap);
int WideCharToMultiByte(UINT cp, DWORD flags, const wchar_t* s, int n, char* out, int cap, const char*, BOOL*);
std::string cinder_utf8(const std::wstring& w);
std::wstring cinder_wide(const std::string& s);

inline int _stricmp(const char* a, const char* b) { return strcasecmp(a, b); }
inline int _strnicmp(const char* a, const char* b, size_t n) { return strncasecmp(a, b, n); }
inline int _wcsicmp(const wchar_t* a, const wchar_t* b) { return wcscasecmp(a, b); }
inline int _wcsnicmp(const wchar_t* a, const wchar_t* b, size_t n) { return wcsncasecmp(a, b, n); }
inline wchar_t* _wcsdup(const wchar_t* s) { return wcsdup(s); }
#define sscanf_s sscanf
template <size_t N, class... A> inline int sprintf_s(char (&buf)[N], const char* fmt, A... a) { return snprintf(buf, N, fmt, a...); }
template <class... A> inline int sprintf_s(char* buf, size_t n, const char* fmt, A... a) { return snprintf(buf, n, fmt, a...); }
inline int strcpy_s(char* d, size_t n, const char* s) { snprintf(d, n, "%s", s); return 0; }
template <size_t N> inline int strcpy_s(char (&d)[N], const char* s) { snprintf(d, N, "%s", s); return 0; }
template <size_t N> inline int wcsncpy_s(wchar_t (&d)[N], const wchar_t* s, size_t) { wcsncpy(d, s, N - 1); d[N - 1] = 0; return 0; }

// ---------------------------------------------------------------- files (paths are UTF-8 on disk)
FILE* _wfopen(const wchar_t* path, const wchar_t* mode);
FILE* _wfsopen(const wchar_t* path, const wchar_t* mode, int share);
BOOL CreateDirectoryW(LPCWSTR path, void*);
BOOL DeleteFileW(LPCWSTR path);
#define MOVEFILE_REPLACE_EXISTING 0x1
#define MOVEFILE_WRITE_THROUGH 0x8
BOOL MoveFileExW(LPCWSTR from, LPCWSTR to, DWORD flags);

enum GET_FILEEX_INFO_LEVELS { GetFileExInfoStandard };
struct WIN32_FILE_ATTRIBUTE_DATA {
    DWORD dwFileAttributes;
    FILETIME ftCreationTime, ftLastAccessTime, ftLastWriteTime;
    DWORD nFileSizeHigh, nFileSizeLow;
};
BOOL GetFileAttributesExW(LPCWSTR path, GET_FILEEX_INFO_LEVELS, void* out);
#define FILE_ATTRIBUTE_DIRECTORY 0x10
#define FILE_ATTRIBUTE_NORMAL 0x80

struct WIN32_FIND_DATAW {
    DWORD dwFileAttributes;
    FILETIME ftCreationTime, ftLastAccessTime, ftLastWriteTime;
    DWORD nFileSizeHigh, nFileSizeLow;
    wchar_t cFileName[MAX_PATH];
};
HANDLE FindFirstFileW(LPCWSTR pattern, WIN32_FIND_DATAW* out);   // "dir\\*" or "dir/*.ext"
BOOL FindNextFileW(HANDLE, WIN32_FIND_DATAW* out);
BOOL FindClose(HANDLE);

#define GENERIC_READ 0x80000000u
#define GENERIC_WRITE 0x40000000u
#define FILE_SHARE_READ 1
#define FILE_SHARE_WRITE 2
#define FILE_SHARE_DELETE 4
#define CREATE_ALWAYS 2
#define OPEN_EXISTING 3
#define OPEN_ALWAYS 4
#define FILE_FLAG_WRITE_THROUGH 0x80000000u
union LARGE_INTEGER { struct { DWORD LowPart; LONG HighPart; }; LONGLONG QuadPart; };
HANDLE CreateFileW(LPCWSTR path, DWORD access, DWORD share, void*, DWORD disposition, DWORD flags, HANDLE);
BOOL ReadFile(HANDLE, void* buf, DWORD n, DWORD* got, void*);
BOOL WriteFile(HANDLE, const void* buf, DWORD n, DWORD* put, void*);
BOOL GetFileSizeEx(HANDLE, LARGE_INTEGER*);
BOOL FlushFileBuffers(HANDLE);

// ---------------------------------------------------------------- memory
#define PAGE_EXECUTE_READWRITE 0x40
#define PAGE_READWRITE 0x04
#define PAGE_EXECUTE_READ 0x20
#define PAGE_READONLY 0x02
#define PAGE_NOACCESS 0x01
#define PAGE_WRITECOPY 0x08
#define PAGE_EXECUTE_WRITECOPY 0x80
#define MEM_COMMIT 0x1000
#define MEM_RESERVE 0x2000
#define MEM_RELEASE 0x8000
BOOL VirtualProtect(void* p, size_t n, DWORD prot, DWORD* old);
void* VirtualAlloc(void* hint, size_t n, DWORD type, DWORD prot);
BOOL VirtualFree(void* p, size_t n, DWORD type);
struct MEMORY_BASIC_INFORMATION {
    void* BaseAddress; void* AllocationBase; DWORD AllocationProtect;
    size_t RegionSize; DWORD State; DWORD Protect; DWORD Type;
};
size_t VirtualQuery(const void* p, MEMORY_BASIC_INFORMATION* out, size_t n);
inline HANDLE GetCurrentProcess() { return (HANDLE)-1; }
BOOL FlushInstructionCache(HANDLE, const void*, size_t);

// ---------------------------------------------------------------- windows and input: absent
// Phoenix draws through X11/Wayland on Linux, not Win32 windows; code written against window
// messages (redraw requests, message-only windows, key state) compiles here and finds nothing:
// every call fails or reports "not pressed".
typedef void* HWND;
typedef uintptr_t WPARAM;
typedef intptr_t LPARAM, LRESULT;
#define WM_APP 0x8000
#define WM_TIMER 0x0113
#define GWLP_USERDATA (-21)
inline BOOL PostMessageW(HWND, UINT, WPARAM, LPARAM) { return FALSE; }
inline UINT_PTR SetTimer(HWND, UINT_PTR, UINT, void*) { return 0; }
inline BOOL KillTimer(HWND, UINT_PTR) { return FALSE; }
inline DWORD GetWindowThreadProcessId(HWND, DWORD* pid) { if (pid) *pid = 0; return 0; }
inline LONG_PTR GetWindowLongPtrW(HWND, int) { return 0; }
#define VK_BACK 0x08
#define VK_SHIFT 0x10
#define VK_CONTROL 0x11
#define VK_MENU 0x12
#define VK_LWIN 0x5B
#define VK_RWIN 0x5C
// Held or not (the high bit), for Backspace and the modifier keys: platform/linux/keys.cpp.
short cinder_key_state(int vk);
inline short GetKeyState(int vk) { return cinder_key_state(vk); }
inline short GetAsyncKeyState(int vk) { return cinder_key_state(vk); }

// ---------------------------------------------------------------- the main executable
// Base address and mapped size of Phoenix's executable (the PIE the runtime was preloaded into).
uint8_t* cinder_exe_lo();
uint8_t* cinder_exe_hi();
// Whether [p, p + n) lies inside one readable segment of it (PT_LOAD: the gaps between segments are
// not mapped).
bool cinder_exe_readable(const void* p, size_t n);
