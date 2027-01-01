#pragma once
// Discord's "No Access" page on Linux: the user's choice, and the one answer that Cinder changes for it. The same three
// bytes as on Windows, where the patcher changes them in its copy of Discord (patcher/phxpatch.py patch_app_access). Here
// core/vpcore.cpp writes them in memory, before Discord's main() runs; Discord's file stays as it is.
//
// The place (symbol app_access_answer, scanner/src/finders/gate.rs) is the `sete al` at the end of the short function
// that asks "does this user have access?". It then answers yes. Its first checks stay (nobody is signed in yet), and so
// does what evaluates the experiments, so what Discord logs about them stays true.
#include "json.hpp"

#include <cstdint>
#include <cstring>
#include <string>

namespace app_access {

inline constexpr uint8_t kAsks[3] = {0x0f, 0x94, 0xc0};   // sete al
inline constexpr uint8_t kYes[3] = {0xb0, 0x01, 0x90};    // mov al, 1; nop

enum class Choice { open, leave, unknown };

// launcher.json's "app_access", the key Windows has: open unless the user said no. A file or a value that can't be read may
// have been a no, so Discord's page stays then. text: null when there is no file.
inline Choice choice(const std::string* text) {
    if (!text) return Choice::open;
    const nlohmann::json cfg = nlohmann::json::parse(*text, nullptr, false, true);
    if (!cfg.is_object()) return Choice::unknown;
    const auto it = cfg.find("app_access");
    if (it == cfg.end()) return Choice::open;
    if (!it->is_boolean()) return Choice::unknown;
    return it->get<bool>() ? Choice::open : Choice::leave;
}

// Whether at is the answer as Discord wrote it.
inline bool asks(const uint8_t* at) { return std::memcmp(at, kAsks, sizeof kAsks) == 0; }

}  // namespace app_access
