#pragma once
// Which of Discord's websockets is the main gateway (core/gateway_out.cpp, platform/mac/gateway_mac.cpp): plugins change
// what is sent there. Told by what is sent, as a websocket is only an address here, each connection may get another one,
// and a voice websocket can get the address of a closed one.
#include <atomic>
#include <cstddef>
#include <cstring>

// The payload of a close frame starts with its code, 1000 to 4999: no command does. (A close without a code is empty.)
inline bool gateway_close_code(unsigned char first, size_t len) { return len >= 2 && len <= 125 && first >= 3 && first <= 0x13; }

class MainGateway {
public:
    // A command (op) on its way over websocket ctx: whether plugins may change it. Those are the main gateway's, and any
    // presence, which only a main gateway sends: a late one of a connection that was given up says as much about you as
    // any other. It doesn't make that connection the main one again. began: ctx became the main gateway with this command.
    bool sends(void* ctx, int op, const void* text, size_t len, bool* began = nullptr) {
        if ((op == 2 || op == 6) && has(text, len, "\"token\"")) {   // IDENTIFY, RESUME: a connection begins
            if (ctx_.exchange(ctx) != ctx && began) *began = true;
            return true;
        }
        if (op == 0 || op == 7) {   // how a voice websocket begins (the main gateway only gets these)
            void* was = ctx;
            ctx_.compare_exchange_strong(was, nullptr);
            return false;
        }
        return ctx == ctx_.load() || (op == 3 && has(text, len, "\"activities\""));   // (voice's op 3 is a heartbeat)
    }

private:
    static bool has(const void* text, size_t len, const char* key) {
        const char* p = (const char*)text;
        const size_t n = strlen(key);
        for (size_t i = 0; i + n <= len; i++)
            if (p[i] == key[0] && !memcmp(p + i, key, n)) return true;
        return false;
    }
    std::atomic<void*> ctx_{nullptr};
};
