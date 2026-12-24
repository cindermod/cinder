#pragma once
// What Windows ARM64's send hook (gateway_arm64.cpp buffer_frame) does with one outgoing websocket frame, in the order
// the Mac's (platform/mac/gateway_mac.cpp) and x64's (core/gateway_out.cpp) do it: a close frame ends what was sent
// over that websocket, every command is told to the plugins as sent, the main gateway is told by what it sends
// (core/gateway_main.h: IDENTIFY and RESUME, late presences), and only the main gateway's commands and presences go
// through the plugins. Plain C++, so test/gateway_frame_test.cpp checks it on any machine.
//
// C has: closed(ws); sent(ws, op, text, len); bool replaceable() (the payload can be swapped: Bytes' STATIC_VTABLE
// known and the old payload's drop checked); presence_unchecked(op, why); identify_sent(text, len);
// std::string out(op, text, len) (the plugins' version, empty: unchanged).
#include "core/gateway_main.h"
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>

// "{"op":N," -> N, or -1. head: the frame's first bytes (at most 10 are read).
inline int gateway_frame_op(const uint8_t* head, size_t n) {
    if (n < 8 || memcmp(head, "{\"op\":", 6) != 0) return -1;
    int op = 0;
    size_t i = 6;
    for (; i < n && i < 10 && head[i] >= '0' && head[i] <= '9'; i++) op = op * 10 + (head[i] - '0');
    return (i > 6 && i < n && head[i] == ',') ? op : -1;
}

// head: min(len, 10) bytes of the payload (len at least 2). The text that replaces the payload, or empty.
// began: ws became the main gateway with this frame.
template <class C>
std::string gateway_frame_out(MainGateway& main, C& c, void* ws, const uint8_t* head, const uint8_t* text, size_t len,
                              int* op_out = nullptr, bool* began = nullptr) {
    const size_t head_len = len < 10 ? len : 10;
    if (op_out) *op_out = -1;
    if (gateway_close_code(head[0], len)) c.closed(ws);
    const int op = gateway_frame_op(head, head_len);
    if (op_out) *op_out = op;
    if (op < 0) return {};
    c.sent(ws, op, text, len);
    if (!main.sends(ws, op, text, len, began)) return {};
    if (!c.replaceable()) {
        if (op == 2 || op == 3) c.presence_unchecked(op, "a payload can't be replaced on this build");
        if (op == 2) c.identify_sent(text, len);   // left as it was
        return {};
    }
    std::string res = c.out(op, text, len);
    if (op == 2) {
        if (res.empty()) c.identify_sent(text, len);
        else c.identify_sent((const uint8_t*)res.data(), res.size());
    }
    return res;
}
