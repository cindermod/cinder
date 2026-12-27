// platform/linux/layout_keys.cpp: which keys are Backspace in a keymap and what its number row types, with the system's libxkbcommon and a keymap
// handed over in a file as a Wayland compositor does. Built and run by test/layout_keys_test.sh.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <sys/mman.h>
#include <unistd.h>

#include "platform/linux/layout_keys.h"

void vp_log(const char*, ...) {}

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// Two layouts: a plain one, and one where Caps Lock is a Backspace and the Backspace key Escape. Their 2 and 0 are
// those of a US and a Czech keyboard, their 3 is the same in both.
static const char kKeymap[] = R"(xkb_keymap {
xkb_keycodes "k" { minimum = 8; maximum = 255; <BKSP> = 22; <CAPS> = 66; <DELE> = 119; <AE02> = 11; <AE03> = 12; <AE10> = 19; };
xkb_types "t" { type "ONE_LEVEL" { modifiers = none; level_name[Level1] = "Any"; };
                type "TWO_LEVEL" { modifiers = Shift; map[Shift] = Level2; level_name[Level1] = "Base"; level_name[Level2] = "Shift"; }; };
xkb_compatibility "c" { };
xkb_symbols "s" {
  key <BKSP> { type = "ONE_LEVEL", symbols[Group1] = [ BackSpace ], symbols[Group2] = [ Escape ] };
  key <CAPS> { type = "ONE_LEVEL", symbols[Group1] = [ Caps_Lock ], symbols[Group2] = [ BackSpace ] };
  key <DELE> { type = "TWO_LEVEL", symbols[Group1] = [ Delete, BackSpace ] };
  key <AE02> { type = "TWO_LEVEL", symbols[Group1] = [ 2, at ], symbols[Group2] = [ ecaron, 2 ] };
  key <AE03> { type = "ONE_LEVEL", symbols[Group1] = [ 3 ] };
  key <AE10> { type = "TWO_LEVEL", symbols[Group1] = [ 0, parenright ], symbols[Group2] = [ eacute, 0 ] };
};
};)";

static void give(LayoutKeys& l, const char* text, uint32_t format = 1) {
    int fd = memfd_create("keymap", MFD_CLOEXEC);
    size_t n = strlen(text) + 1;
    CHECK(write(fd, text, n) == (ssize_t)n);
    l.keymap(format, fd, (uint32_t)n);
    CHECK(lseek(fd, 0, SEEK_CUR) == (off_t)n && close(fd) == 0);   // it is Phoenix's: still open, and where it was
}

int main() {
    if (!dlopen("libxkbcommon.so.0", RTLD_NOW)) { printf("SKIP: no libxkbcommon.so.0 here\n"); return 0; }
    LayoutKeys l;
    std::vector<uint32_t> keys = {7};
    CHECK(!l.backspace(keys) && keys == std::vector<uint32_t>{7});   // no keymap yet
    // The digit whose key types this, 100 more with Shift
    auto digit = [&](uint32_t cp) { bool shift = false; const int d = l.number_row(cp, &shift); return d ? d + (shift ? 100 : 0) : 0; };
    CHECK(digit('@') == 0);
    give(l, kKeymap);
    CHECK(digit('@') == '2' + 100 && digit('2') == '2' && digit(')') == '0' + 100 && digit('3') == '3' && digit('#') == 0 && digit(0) == 0);
    CHECK(l.backspace(keys) && keys == std::vector<uint32_t>{14});
    l.layout(1);
    CHECK(l.backspace(keys) && keys == std::vector<uint32_t>{58});
    CHECK(digit(0x11B) == '2' && digit('2') == '2' + 100 && digit(0xE9) == '0' && digit('3') == '3' && digit('@') == 0);
    l.layout(0);
    CHECK(l.backspace(keys) && keys == std::vector<uint32_t>{14});

    // Another keymap takes its place, also one that can't be read.
    give(l, "xkb_keymap { nonsense");
    CHECK(!l.backspace(keys));
    CHECK(!l.backspace(keys) && digit('@') == 0);
    give(l, kKeymap, 0);   // "no keymap"
    CHECK(!l.backspace(keys));
    l.keymap(1, -1, 100);
    CHECK(!l.backspace(keys));
    give(l, kKeymap);
    CHECK(l.backspace(keys) && keys == std::vector<uint32_t>{14});

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
