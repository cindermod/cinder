// When Discord quits, libcinder.so's globals stay as they are. exit() would run the destructors of all of them while
// Cinder's own threads go on (Windows ends those first): a thread that then used a string or a list which was being freed
// broke the heap, and Discord ended with a crash instead of just ending.
//
// The compiler registers every such destructor with __cxa_atexit. In this library it finds the one below, which is
// hidden from everybody else, and forgets them. What the library asks for by name, atexit(), still runs: core/settings.cpp
// writes a last change there. test/linux_exit_test.sh
#include <cstdlib>

extern "C" int __cxa_atexit(void (*)(void*), void*, void*) noexcept { return 0; }

// libc's own atexit() is linked into each library and would come out at the function above.
extern "C" int atexit(void (*f)()) noexcept {
    return on_exit([](int, void* f) { ((void (*)())f)(); }, (void*)f);
}
