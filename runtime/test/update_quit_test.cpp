// Starts the real runtime with the plugin that test/update_quit_test.sh made. The plugin ends this program with the
// updater's restart, which is 0. 3: no JavaScript, 4: the restart hangs, 5: it was refused.
// Run: sh test/update_quit_test.sh (Linux, after the runtime build)
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <thread>
#include <unistd.h>
#include "core/js.h"
#include "core/settings.h"

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1];
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(dir / "userplugins")) { std::printf("JavaScript didn't start\n"); std::fflush(stdout); _exit(3); }
    std::thread([] { std::this_thread::sleep_for(std::chrono::seconds(12)); _exit(4); }).detach();
    cinder_js_start();
    std::printf("the restart was refused\n");
    std::fflush(stdout);
    _exit(5);
}
