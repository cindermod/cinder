// core/platform.h on Linux when no thread can start (the user's limit is reached): who asked for a file gets an answer.
//   sh test/linux_no_thread_test.sh   (from runtime/; Linux)
#include "core/platform.h"
#include "platform/linux/os.h"
#include <cerrno>
#include <cstdio>
#include <pthread.h>

void vp_log(const char*, ...) {}
void cinder_exception_stopped(const void*) noexcept {}   // platform/linux/win32.cpp, which this test does without
// No dialog in a test: what the functions of os.cpp would do isn't reached.
std::string os_pick_file(const std::string&, std::string&) { return ""; }
extern "C" int pthread_create(pthread_t*, const pthread_attr_t*, void* (*)(void*), void*) noexcept { return EAGAIN; }

int main() {
    int answers = 0;
    std::string error;
    plat::pick_file("A file", [&](std::string name, std::string e, std::string bytes) {
        answers += name.empty() && bytes.empty();
        error = e;
    });
    const bool ok = answers == 1 && !error.empty();
    printf("%s\n", ok ? "all passed" : "FAIL nobody hears that no file was picked");
    return !ok;
}
