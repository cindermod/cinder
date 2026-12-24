// What kind of PC a Windows program is made for, from the start of its file. No file is read in here:
// installer/tests/pe_test.cpp has the cases.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace pe {

constexpr size_t kHead = 4096;   // enough of the file (install.ps1 Pe-Arch reads as much)

// data: the first size bytes. Only a clear yes counts: anything that isn't a whole header is no.
inline bool is_arm64(const uint8_t* data, size_t size) {
    if (size < 0x40 || data[0] != 'M' || data[1] != 'Z') return false;
    uint32_t at;
    memcpy(&at, data + 0x3c, 4);   // e_lfanew: any number can be in there
    if (at > size || size - at < 6 || memcmp(data + at, "PE\0\0", 4) != 0) return false;
    return data[at + 4] == 0x64 && data[at + 5] == 0xaa;   // IMAGE_FILE_MACHINE_ARM64
}

}  // namespace pe
