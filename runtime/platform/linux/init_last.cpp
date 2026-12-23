// The last of libcinder.so's initialisers: build.sh links this file after every other object, and the
// loader runs a library's initialisers in link order, so when this constructor runs every global of
// the runtime has been constructed. Only then may Cinder prepare Phoenix and start its own thread,
// which uses them at once (as platform/mac/init_last.cpp). Keep this file free of other globals.
extern "C" void cinder_linux_init();   // core/vpcore.cpp

__attribute__((constructor)) static void cinder_init_last() { cinder_linux_init(); }
