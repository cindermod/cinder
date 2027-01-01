#pragma once
// Runs a program in the background and waits for it: the compiler for user plugins with C++ (core/user_native.cpp). It
// has no window, little priority, and ends, with everything it started, when it takes too long or too much memory, or when
// Discord is gone.
#include <filesystem>
#include <string>
#include <utility>
#include <vector>

struct RunTool {
    std::filesystem::path program;
    std::vector<std::string> args;                             // Linux, macOS: as they are. Windows: joined with spaces, so no spaces or quotes in one
    std::filesystem::path folder;                              // where it runs
    std::vector<std::pair<std::string, std::string>> env;      // set (UTF-8), or taken out when empty
    int seconds = 180;
    size_t memory_mb = 3000;                                   // for all of its processes together (Linux, macOS: for each)
    size_t output = 1 << 20;                                   // what it says beyond that is dropped
};
struct RanTool {
    int code = -1;           // -1: it didn't start, or was ended
    bool started = false, too_long = false;
    std::string output;      // both of its streams
};
RanTool run_tool(const RunTool& t);
