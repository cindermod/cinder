// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// XSOverlay's transport. Vencord sends notifications over XSOverlay's local WebSocket API (the
// browser's WebSocket) or, for older XSOverlay builds, by UDP to 127.0.0.1:42069 (its native.ts);
// Phoenix gives plugins neither, so this offers them to index.tsx:
//   sendToOverlay(data)       UDP: data with messageType = type, as Vencord's native.ts
//   wsConnect(port)           opens ws://127.0.0.1:<port>/?client=Cinder (Vencord's start())
//   wsSend(port, text)        a text frame; (re)connects first when needed
//   closeSocket()             closes both (Vencord's stop())
// Network work runs on a thread of its own, in order, so the JS thread never waits on a socket.
// Only 127.0.0.1. The WebSocket client is minimal: client frames masked as RFC 6455 wants, pings
// answered, anything else XSOverlay sends read and dropped. No Phoenix offsets: portable.
// Windows and Linux; elsewhere (macOS) nothing is registered and index.tsx sees no transport.
#if defined(_WIN32) || defined(__linux__)
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#pragma comment(lib, "ws2_32.lib")
using sock_t = SOCKET;
const sock_t kNoSock = INVALID_SOCKET;
#define close_sock closesocket
const int kSendFlags = 0;
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
using sock_t = int;
const sock_t kNoSock = -1;
#define close_sock close
const int kSendFlags = MSG_NOSIGNAL;   // a closed XSOverlay must not SIGPIPE Phoenix
#endif
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <functional>
#include <mutex>
#include <random>
#include <string>
#include <thread>
#include "json.hpp"
#include "core/plugins.h"

#include "core/log.h"
#include "core/log_clean.h"

namespace {

using json = nlohmann::json;

// ---- the network thread ---------------------------------------------------------------------
// The queue is never freed: the detached thread still waits on its condition variable at exit,
// and destroying it then hangs on Linux (see core/deferred.cpp).
struct Queue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<std::function<void()>> jobs;
    bool started = false;
};
Queue& q() {
    static Queue* s = new Queue;
    return *s;
}

void worker() {
#ifdef _WIN32
    WSADATA wsa;
    WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
    for (;;) {
        std::function<void()> job;
        {
            std::unique_lock<std::mutex> lk(q().mu);
            q().cv.wait(lk, [] { return !q().jobs.empty(); });
            job = std::move(q().jobs.front());
            q().jobs.pop_front();
        }
        try {
            job();
        } catch (const std::exception& e) {
            vp_log("XSOverlay: %s", cinder_error_kind(e).c_str());
        }
    }
}

void post(std::function<void()> job) {
    std::lock_guard<std::mutex> lk(q().mu);
    if (!q().started) {
        q().started = true;
        std::thread(worker).detach();
    }
    if (q().jobs.size() < 64) q().jobs.push_back(std::move(job));
    q().cv.notify_one();
}

sockaddr_in localhost(int port) {
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    return a;
}

void set_timeouts(sock_t s, int ms) {
#ifdef _WIN32
    DWORD t = (DWORD)ms;
#else
    timeval t{ms / 1000, (ms % 1000) * 1000};
#endif
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&t, sizeof t);
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char*)&t, sizeof t);
}

bool send_all(sock_t s, const std::string& data) {
    size_t off = 0;
    while (off < data.size()) {
        int n = (int)send(s, data.data() + off, (int)(data.size() - off), kSendFlags);
        if (n <= 0) return false;
        off += (size_t)n;
    }
    return true;
}

// Rate-limited logging: a closed XSOverlay would otherwise log on every message.
void log_fail(const char* what) {
    static unsigned long long last = 0;
    unsigned long long now = (unsigned long long)std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
    if (now - last < 60) return;
    last = now;
    vp_log("XSOverlay: %s (is XSOverlay running?)", what);
}

// ---- UDP ------------------------------------------------------------------------------------
sock_t g_udp = kNoSock;

void udp_send(const std::string& text) {
    if (g_udp == kNoSock) g_udp = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (g_udp == kNoSock) return log_fail("no UDP socket");
    sockaddr_in a = localhost(42069);
    if (sendto(g_udp, text.data(), (int)text.size(), 0, (const sockaddr*)&a, sizeof a) < 0) log_fail("UDP send failed");
}

// ---- WebSocket ------------------------------------------------------------------------------
sock_t g_ws = kNoSock;
int g_ws_port = 0;
std::string g_in;   // bytes read from the server, not yet a whole frame
std::mt19937 g_rng{std::random_device{}()};

void ws_close() {
    if (g_ws != kNoSock) close_sock(g_ws);
    g_ws = kNoSock;
    g_in.clear();
}

std::string base64(const uint8_t* p, size_t n) {
    static const char* k = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    for (size_t i = 0; i < n; i += 3) {
        uint32_t v = p[i] << 16 | (i + 1 < n ? p[i + 1] << 8 : 0) | (i + 2 < n ? p[i + 2] : 0);
        out += k[v >> 18 & 63];
        out += k[v >> 12 & 63];
        out += i + 1 < n ? k[v >> 6 & 63] : '=';
        out += i + 2 < n ? k[v & 63] : '=';
    }
    return out;
}

// A masked client frame (opcode 1 text, 9 ping, 10 pong, 8 close).
std::string frame(uint8_t opcode, const std::string& payload) {
    std::string f;
    f += (char)(0x80 | opcode);
    size_t n = payload.size();
    if (n < 126) {
        f += (char)(0x80 | n);
    } else if (n < 65536) {
        f += (char)(0x80 | 126);
        f += (char)(n >> 8);
        f += (char)(n & 0xff);
    } else {
        f += (char)(0x80 | 127);
        for (int i = 7; i >= 0; i--) f += (char)((uint64_t)n >> (8 * i) & 0xff);
    }
    uint8_t mask[4];
    for (auto& b : mask) b = (uint8_t)g_rng();
    f.append((const char*)mask, 4);
    for (size_t i = 0; i < n; i++) f += (char)(payload[i] ^ mask[i & 3]);
    return f;
}

bool ws_open(int port) {
    if (g_ws != kNoSock && g_ws_port == port) return true;
    ws_close();
    sock_t s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == kNoSock) return false;
    set_timeouts(s, 3000);   // Vencord gives the WebSocket 3 s to open
    sockaddr_in a = localhost(port);
    if (connect(s, (const sockaddr*)&a, sizeof a) != 0) {
        close_sock(s);
        log_fail("can't connect to its WebSocket");
        return false;
    }
    uint8_t key[16];
    for (auto& b : key) b = (uint8_t)g_rng();
    std::string req = "GET /?client=Cinder HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(port) +
                      "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + base64(key, 16) +
                      "\r\nSec-WebSocket-Version: 13\r\n\r\n";
    std::string resp;
    char buf[1024];
    bool ok = send_all(s, req);
    while (ok && resp.find("\r\n\r\n") == std::string::npos && resp.size() < 8192) {
        int n = (int)recv(s, buf, sizeof buf, 0);
        if (n <= 0) ok = false;
        else resp.append(buf, n);
    }
    if (!ok || resp.compare(0, 12, "HTTP/1.1 101") != 0) {
        close_sock(s);
        log_fail("its WebSocket refused the connection");
        return false;
    }
    g_ws = s;
    g_ws_port = port;
    g_in = resp.substr(resp.find("\r\n\r\n") + 4);   // frames sent right after the handshake
    vp_log("XSOverlay: connected to ws://127.0.0.1:%d", port);
    return true;
}

// Reads what the server sent without waiting: answers pings, notices a close. False when the
// connection is gone.
bool ws_drain() {
    char buf[4096];
    for (;;) {
#ifdef _WIN32
        fd_set rd;
        FD_ZERO(&rd);
        FD_SET(g_ws, &rd);
        timeval zero{0, 0};
        int r = select(0, &rd, nullptr, nullptr, &zero);
#else
        pollfd pfd{g_ws, POLLIN, 0};   // poll, not select: the socket's fd may be past FD_SETSIZE
        int r = poll(&pfd, 1, 0);
#endif
        if (r < 0) return false;
        if (r == 0) break;
        int n = (int)recv(g_ws, buf, sizeof buf, 0);
        if (n <= 0) return false;
        g_in.append(buf, n);
        if (g_in.size() > (1 << 20)) return false;
    }
    for (;;) {
        if (g_in.size() < 2) return true;
        const uint8_t* p = (const uint8_t*)g_in.data();
        uint8_t opcode = p[0] & 0x0f;
        bool masked = p[1] & 0x80;
        uint64_t len = p[1] & 0x7f;
        size_t head = 2;
        if (len == 126) {
            if (g_in.size() < 4) return true;
            len = (uint64_t)p[2] << 8 | p[3];
            head = 4;
        } else if (len == 127) {
            if (g_in.size() < 10) return true;
            len = 0;
            for (int i = 0; i < 8; i++) len = len << 8 | p[2 + i];
            head = 10;
        }
        if (masked) head += 4;
        if (g_in.size() < head + len) return true;
        std::string payload = g_in.substr(head, (size_t)len);
        if (masked)
            for (size_t i = 0; i < payload.size(); i++) payload[i] ^= p[head - 4 + (i & 3)];
        g_in.erase(0, head + (size_t)len);
        if (opcode == 8) return false;
        if (opcode == 9 && !send_all(g_ws, frame(10, payload))) return false;
    }
}

void ws_send(int port, const std::string& text) {
    for (int attempt = 0; attempt < 2; attempt++) {
        if (!ws_open(port)) return;
        if (ws_drain() && send_all(g_ws, frame(1, text))) return;
        ws_close();   // the connection went away (XSOverlay restarted): reconnect once
    }
    log_fail("WebSocket send failed");
}

// ---- helpers for index.tsx ------------------------------------------------------------------
int arg_port(const json& args, size_t i) {
    int p = args.size() > i && args[i].is_number() ? args[i].get<int>() : 42070;
    return p >= 1 && p <= 65535 ? p : 42070;
}

json send_to_overlay(const json& args) {
    if (args.empty() || !args[0].is_object()) return false;
    json data = args[0];
    data["messageType"] = data.value("type", json());
    std::string text = data.dump();
    post([text] { udp_send(text); });
    return true;
}

json ws_connect(const json& args) {
    int port = arg_port(args, 0);
    post([port] { ws_open(port); });
    return true;
}

json ws_send_helper(const json& args) {
    if (args.size() < 2 || !args[1].is_string()) return false;
    int port = arg_port(args, 0);
    std::string text = args[1].get<std::string>();
    post([port, text] { ws_send(port, text); });
    return true;
}

json close_socket(const json&) {
    post([] {
        if (g_ws != kNoSock) send_all(g_ws, frame(8, std::string("\x03\xe8", 2)));   // 1000, normal closure
        ws_close();
        if (g_udp != kNoSock) close_sock(g_udp);
        g_udp = kNoSock;
    });
    return nullptr;
}

static NativeHelper h_udp{"XSOverlay", "sendToOverlay", send_to_overlay, true};
static NativeHelper h_connect{"XSOverlay", "wsConnect", ws_connect, true};
static NativeHelper h_send{"XSOverlay", "wsSend", ws_send_helper, true};
static NativeHelper h_close{"XSOverlay", "closeSocket", close_socket, true};

}   // namespace

#endif   // _WIN32 || __linux__
