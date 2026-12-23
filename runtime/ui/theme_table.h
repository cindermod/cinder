#pragma once
// Phoenix's live colour table behind a theme handle {tag, ptr}, and the check before Cinder writes
// anything near it. Shared by ui/themes.cpp and test/theme_table_test.cpp.
//
// What the tags mean and where the table lies is known from the builds that were compared, not from
// the map. On a build where Discord changed the handle, ptr can be anything, so nothing is written
// (not even the reference count) before the memory is known to be writable.
#include <windows.h>
#include <cstddef>
#include <cstdint>

namespace theme_table {

inline bool writable(const void* p, size_t n) {
    MEMORY_BASIC_INFORMATION mi;
    if (!VirtualQuery(p, &mi, sizeof mi) || mi.State != MEM_COMMIT) return false;
    DWORD w = PAGE_READWRITE | PAGE_WRITECOPY | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY;   // (Linux: see VirtualQuery in platform/linux)
    return (mi.Protect & w) && (const uint8_t*)p + n <= (const uint8_t*)mi.BaseAddress + mi.RegionSize;
}

// The table: tag 0 = the table itself, 1 = Arc<ThemeDef> (the table is table_off into it), 2 = Arc<Tokens>.
inline uint32_t* at(uint64_t tag, uint8_t* p, size_t table_off) {
    if (!p) return nullptr;
    if (tag == 0) return (uint32_t*)p;
    if (tag != 1 && tag != 2) return nullptr;
    return (uint32_t*)(p + (tag == 1 ? 0x10 + table_off : 0x10));
}

// Keeps the table alive (one more reference to the Arc it lies in), because Cinder writes to it later.
// False, with nothing changed, when it isn't an Arc or the count or the table isn't writable memory.
inline bool pin(uint64_t tag, uint8_t* p, size_t table_off, size_t table_bytes) {
    uint32_t* t = tag == 0 ? nullptr : at(tag, p, table_off);
    if (!t || (uintptr_t)p % 8 || !writable(p, 8) || !writable(t, table_bytes)) return false;
    InterlockedIncrement64((volatile LONG64*)p);
    return true;
}

}  // namespace theme_table
