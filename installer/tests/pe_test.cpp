// Which Discord CinderInstaller.exe knows as the ARM version (installer\pe.h). Made-up headers: no file is read or written.
//   installer\tests\pe_test.cmd
#include "../pe.h"
#include <cstdio>
#include <vector>

int fails = 0;
void check(const char* name, bool got, bool want) {
    printf("%s: %s\n", got == want ? "PASS" : "FAIL", name);
    fails += got != want;
}

// The start of a program: size bytes, its PE header at `at` as far as there is room for it.
std::vector<uint8_t> program(uint16_t machine, uint32_t at = 0x80, size_t size = 4096) {
    std::vector<uint8_t> b(size);
    auto put = [&](size_t to, const void* from, size_t n) {
        for (size_t i = 0; i < n; i++)
            if (to + i < size) b[to + i] = ((const uint8_t*)from)[i];
    };
    put(0, "MZ", 2);
    put(0x3c, &at, 4);
    put(at, "PE\0\0", 4);
    put((size_t)at + 4, &machine, 2);
    return b;
}
// In memory of exactly that size, so that a look past its end is one past an allocation.
bool arm(std::vector<uint8_t> b) {
    b.shrink_to_fit();
    return pe::is_arm64(b.data(), b.size());
}

int main() {
    check("ARM64", arm(program(0xaa64)), true);
    check("x64", arm(program(0x8664)), false);
    check("x86", arm(program(0x014c)), false);
    check("a number one off", arm(program(0xaa65)), false);
    check("nothing", arm({}), false);
    for (size_t size : {1, 2, 0x10, 0x3c, 0x3f}) check("shorter than the first header", arm(program(0xaa64, 0, size)), false);
    check("the first header goes on behind what was read", pe::is_arm64(program(0xaa64, 4).data(), 0x3f), false);
    check("ends right after the machine", arm(program(0xaa64, 0x80, 0x86)), true);
    check("ends in the middle of the machine", arm(program(0xaa64, 0x80, 0x85)), false);
    check("ends before the second header", arm(program(0xaa64, 0x80, 0x80)), false);
    for (uint32_t at : {4096u, 4097u, 0x7fffffffu, 0x80000000u, 0xfffffffau, 0xffffffffu})
        check("the second header is somewhere behind what was read", arm(program(0xaa64, at)), false);
    std::vector<uint8_t> b = program(0xaa64);
    b[0] = 'X';
    check("not a program", arm(b), false);
    b = program(0xaa64);
    b[0x80] = 'N';
    check("another kind of second header", arm(b), false);
    printf("%d failed\n", fails);
    return fails;
}
