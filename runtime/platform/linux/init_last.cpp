// The last of libcinder.so's initialisers: build.sh links this file after every other object, and the loader runs them in
// link order, so when this constructor runs every global of the runtime has been constructed. Only then may Cinder's own
// thread start (core/vpcore.cpp's constructor only prepares it). Keep this file free of other globals.
// test/init_last_test.sh
void cinder_linux_start_main();   // core/vpcore.cpp

__attribute__((constructor)) static void cinder_init_last() { cinder_linux_start_main(); }
