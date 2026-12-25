// A file the user picked to be read whole: a plain file only (a pipe or a device could keep the reader waiting
// or never end), and none that is far too large for what it should hold.
#pragma once
#include <cstdint>
#include <filesystem>
#include <string>
#include "core/platform.h"

// Cinder's settings with every plugin's: some hundred KB.
constexpr uintmax_t kBackupFileMax = 32u << 20;

// "" when it is in out, else what is wrong with it, for the user.
inline std::string read_picked_file(const std::filesystem::path& path, uintmax_t max, std::string& out) {
    out.clear();
    std::error_code ec;
    const auto status = std::filesystem::status(path, ec);
    if (std::filesystem::exists(status) && !std::filesystem::is_regular_file(status)) return "That is not a plain file.";
    const uintmax_t size = std::filesystem::file_size(path, ec);
    if (ec) return "That file could not be read.";
    if (size > max) return "That file is larger than " + std::to_string(max >> 20) + " MB, so it is not a settings backup.";
    if (!plat::read_file(path, out)) return "That file could not be read.";
    return "";
}
