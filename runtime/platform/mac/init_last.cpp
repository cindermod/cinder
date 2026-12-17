// The last of libcinder.dylib's initialisers: build.sh links this file after every other object,
// and dyld runs a dylib's initialisers in link order, so when this constructor runs every global
// of the runtime has been constructed. Only then may Cinder's own thread start (main_mac.cpp's
// constructor runs first and only prepares it). Keep this file free of other globals.
extern "C" void cinder_mac_start_main();   // platform/mac/main_mac.cpp

__attribute__((constructor)) static void cinder_init_last() { cinder_mac_start_main(); }
