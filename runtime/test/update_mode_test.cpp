// The updates mode that the Updater page shows (update_mode in core/updater_native.cpp): "MODE chosen" or "MODE default" for
// the launcher.json in $CINDER_DATA_DIR. test/update_mode_test.sh compares it with the updater's own answer.
#include "../core/updater_native.cpp"
#include <cstdio>

int main() {
    bool chosen = false;
    std::string mode = update_mode(&chosen);
    std::printf("%s %s\n", mode.c_str(), chosen ? "chosen" : "default");
}
