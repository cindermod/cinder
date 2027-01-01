// The version of the Phoenix that Cinder runs in ("2.0.102170"), for the line under Discord's own in User Settings
// (plugins/settings): Discord shows the regular app's numbers there, and a bug report needs Phoenix's. Pure logic, so
// test/phoenix_version_test.cpp can run it.
#pragma once
#include <string>
#include <string_view>

// Three numbers with dots between them, as Discord names its builds; "" for anything else.
inline std::string phoenix_version_number(std::string_view s) {
    int dots = 0;
    bool digit = false;
    if (s.size() > 32) return "";
    for (char c : s) {
        if (c >= '0' && c <= '9') { digit = true; continue; }
        if (c != '.' || !digit) return "";
        dots++;
        digit = false;
    }
    return dots == 2 && digit ? std::string(s) : "";
}

// build: the symbol map's name for this Discord (core/symbols.h cinder_build): "phoenix-<version>" on Windows,
// "mac-<version>" on macOS. On Linux it is "linux-<part of the program's sha256>", which says no version: there
// program, the path of the running program, has it when it lies in one of Discord's own folders,
// phoenix-<version>/bin/ (platform/linux/phoenix_folder.h looks at the folder). "" when neither says it: then nothing is shown.
inline std::string phoenix_version(std::string_view build, std::string_view program) {
    for (std::string_view before : {std::string_view("phoenix-"), std::string_view("mac-")})
        if (build.substr(0, before.size()) == before)
            if (std::string v = phoenix_version_number(build.substr(before.size())); !v.empty()) return v;
    size_t end = program.rfind('/');   // the program's own name isn't a folder
    while (end != std::string_view::npos && end > 0) {
        const size_t slash = program.rfind('/', end - 1), from = slash == std::string_view::npos ? 0 : slash + 1;
        const std::string_view folder = program.substr(from, end - from);
        if (folder.substr(0, 8) == "phoenix-")
            if (std::string v = phoenix_version_number(folder.substr(8)); !v.empty()) return v;
        end = slash;
    }
    return "";
}

// For a Discord that Cinder downloaded on Linux, whose folder has any name. install/install.sh and patcher/linux_discord.py
// put two files in it: .cinder-phoenix (marker), with the version in its first line, and .cinder-phoenix-files (files), with a
// line "<checksum> <size> ./bin/discord-phoenix" for each file of that download. program is where the running program
// lies in the folder ("bin/discord-phoenix"), size its size. "" unless it is one of those files: somebody can have put
// another Discord in the folder. A line that was cut off, by a full disk for example, has no end and doesn't count.
inline std::string phoenix_marked_version(std::string_view marker, std::string_view files, std::string_view program, unsigned long long size) {
    const size_t end = marker.find('\n');
    if (end == std::string_view::npos || program.empty()) return "";
    if (files.find(" " + std::to_string(size) + " ./" + std::string(program) + "\n") == std::string_view::npos) return "";
    return phoenix_version_number(marker.substr(0, end));
}
