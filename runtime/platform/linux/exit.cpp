// Quitting: Cinder's globals are never destroyed. exit() ends no thread, it runs what atexit() and the
// destructors of globals registered, while Cinder's own threads (JS, settings, health) go on with those
// globals until the process is gone. Windows has ended them by then. So the two functions a library
// registers with are replaced inside this one (hidden: nobody else calls these).
#include <cstdlib>

// What the compiler calls for the destructor of every global and static. Nothing is registered: the
// process ends, and its memory with it.
extern "C" __attribute__((visibility("hidden"))) int __cxa_atexit(void (*)(void*), void*, void*) { return 0; }

// libc's atexit() is linked into each library and calls the one above. Whoever asks for work at exit by
// name gets it: core/settings.cpp writes the last changes there.
extern "C" __attribute__((visibility("hidden"))) int atexit(void (*fn)()) {
    return on_exit([](int, void* f) { reinterpret_cast<void (*)()>(f)(); }, reinterpret_cast<void*>(fn));
}
