// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NoUnblockToJump's answer to Phoenix's jump rejection check (native.cpp hooks it), on its own so
// test/nounblocktojump_check_test.cpp can run it on a made-up answer.
#pragma once
#include <cstdint>
#include <cstring>

namespace nutj {

// The reason enum's "no rejection" (its niche tag, first qword). Blocked is ...01, Ignored ...02, the
// likely-spammer reason the dataful variant; phxpatch.sym_jump_rejection_for_message checks the
// function still writes exactly these.
constexpr uint64_t kAllowed = 0x8000000000000000ull;

// On: allowed in out's first qword and nothing else written, as Phoenix's own allowed path does,
// without asking Phoenix's check (it would build the author's name, which nothing would free).
// Off: Phoenix's check, its answer unchanged.
template <class Orig>
void* answer(bool on, void* out, void* store, void* message, Orig&& orig) {
    if (!on) return orig(out, store, message);
    std::memcpy(out, &kAllowed, sizeof kAllowed);
    return out;
}

}  // namespace nutj
