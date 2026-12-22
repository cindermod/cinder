#pragma once
// Which of Discord's websockets is the main gateway (core/gateway_out.cpp, platform/mac/gateway_mac.cpp): plugins change
// what is sent there and nowhere else. Told by what is sent, as a websocket is only an address here, and each connection
// may get another one.
#include <atomic>
#include <cstddef>
#include <cstring>

class MainGateway {
public:
    // A command (op) on its way over websocket ctx: whether that is the main gateway. began: it became it with this command.
    bool sends(void* ctx, int op, const void* text, size_t len, bool* began = nullptr) {
        bool is = ctx == ctx_.load();
        if (!is && (starts(op) || is_presence(op, text, len))) { ctx_ = ctx; is = true; if (began) *began = true; }
        return is;
    }

private:
    // IDENTIFY, or RESUME: a lost connection taken up again over a new websocket. Voice websockets send neither.
    static bool starts(int op) { return op == 2 || op == 6; }
    // A presence says what plugins hide, so it is never passed by, whatever was missed before. Voice's op 3 is a heartbeat.
    static bool is_presence(int op, const void* text, size_t len) {
        static const char kKey[] = "\"activities\"";
        if (op != 3) return false;
        const char* p = (const char*)text;
        for (size_t i = 0; i + sizeof kKey - 1 <= len; i++)
            if (p[i] == '"' && !memcmp(p + i, kKey, sizeof kKey - 1)) return true;
        return false;
    }
    std::atomic<void*> ctx_{nullptr};
};
