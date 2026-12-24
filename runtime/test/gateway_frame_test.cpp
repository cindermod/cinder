// platform/win_arm64/gateway_frame.h: what Windows ARM64's send hook does with one outgoing frame, with the cases of
// test/gateway_main_test.cpp (the Mac's and x64's main gateway) and the calls x64 and the Mac make around it.
// Linux: sh test/gateway_frame_test.sh. Windows: test\gateway_frame_test.cmd
#include "platform/win_arm64/gateway_frame.h"
#include <cstdio>
#include <string>
#include <vector>

static int bad = 0;
static void check(const char* name, bool ok) { printf("%s  %s\n", ok ? "ok  " : "FAIL", name); bad += !ok; }

struct Calls {
    bool can_replace = true;
    std::string answer;   // what the plugins hand back (empty: unchanged)
    std::vector<std::string> log;
    void closed(void* ws) { log.push_back("closed " + name(ws)); }
    void sent(void* ws, int op, const uint8_t*, size_t) { log.push_back("sent " + name(ws) + " " + std::to_string(op)); }
    bool replaceable() { return can_replace; }
    void presence_unchecked(int op, const char*) { log.push_back("unchecked " + std::to_string(op)); }
    void identify_sent(const uint8_t* t, size_t n) { log.push_back("identify_sent " + std::string((const char*)t, n)); }
    std::string out(int op, const uint8_t*, size_t) { log.push_back("out " + std::to_string(op)); return answer; }
    static std::string name(void* ws);
    bool has(const std::string& line) const {
        for (const std::string& l : log) if (l == line) return true;
        return false;
    }
};
static int ws[4];   // websockets, by address
static void *A = &ws[0], *B = &ws[1], *V = &ws[2], *C = &ws[3];
std::string Calls::name(void* w) { return w == A ? "A" : w == B ? "B" : w == V ? "V" : "C"; }

int main() {
    const std::string identify = R"({"op":2,"d":{"token":"t","capabilities":1}})", resume = R"({"op":6,"d":{"token":"t","session_id":"s","seq":5}})",
                      presence = R"({"op":3,"d":{"status":"online","since":0,"activities":[],"afk":false}})", beat = R"({"op":3,"d":{"t":1,"seq_ack":2}})",
                      join = R"({"op":4,"d":{"guild_id":"1","channel_id":"2"}})", voice = R"({"op":0,"d":{"server_id":"1","token":"v"}})",
                      voiceResume = R"({"op":7,"d":{"server_id":"1","token":"v"}})", other = R"({"op":5,"d":{}})";
    MainGateway g;
    Calls c;
    // The frame's bytes, as the hook hands them: its first min(len, 10) bytes and the whole text.
    auto send = [&](void* w, const std::string& text, bool* began = nullptr, int* op = nullptr) {
        c.log.clear();
        return gateway_frame_out(g, c, w, (const uint8_t*)text.data(), (const uint8_t*)text.data(), text.size(), op, began);
    };
    auto changed = [&](void* w, const std::string& text, bool* began = nullptr) {
        c.answer = "x";
        const bool yes = send(w, text, began) == "x";
        c.answer.clear();
        return yes;
    };

    // a) which websocket is the main gateway, as core/gateway_main.h says
    check("nothing before the login", !changed(A, join) && !changed(V, voice));
    bool began = false;
    check("IDENTIFY begins it", changed(A, identify, &began) && began);
    check("its commands and presences", changed(A, join) && changed(A, presence));
    check("a voice websocket isn't it", !changed(V, voice) && !changed(V, beat) && !changed(V, other) && !changed(V, voiceResume) && changed(A, join));
    began = false;
    check("a lost connection: RESUME over another websocket begins it", changed(B, resume, &began) && began && changed(B, join));
    began = false;
    check("a late presence of the old one is changed as well", changed(A, presence, &began));
    check("but doesn't make it the main one again", !began && !changed(A, join) && changed(B, join) && changed(B, presence));
    began = false;
    check("RESUME over a websocket at the same address", changed(B, resume, &began) && !began && changed(B, join));
    check("a voice websocket at the main one's address: not from its first command on", !changed(B, voice) && !changed(B, beat) && !changed(B, join));
    check("the same when it resumes", changed(A, resume) && !changed(A, voiceResume) && !changed(A, beat) && !changed(A, other));
    check("a presence is changed also when no main one is known", changed(C, presence) && !changed(C, join));
    check("an op 2 or 6 without a token begins nothing", !changed(C, R"({"op":2,"d":{}})") && !changed(C, R"({"op":6,"d":17})") && !changed(C, join));
    check("a new session, another account: IDENTIFY over another one", changed(C, identify) && changed(C, join) && !changed(A, join));

    // b) the plugins' whole outgoing path (identify_full and all), not only their send handlers
    send(C, join);
    check("the plugins are asked through gateway_out", c.has("out 4"));
    c.answer = R"({"op":2,"d":{"token":"t","capabilities":3}})";
    send(C, identify);
    check("IDENTIFY: what went out is the rewritten one", c.has("identify_sent " + c.answer) && !c.has("identify_sent " + identify));
    c.answer.clear();
    send(C, identify);
    check("IDENTIFY left as it was: that one", c.has("identify_sent " + identify));

    // c) every command is told as sent, on any websocket; a close frame ends that websocket's
    send(V, beat);
    check("a voice websocket's command is told as sent too", c.has("sent V 3") && !c.has("out 3"));
    send(C, join);
    check("so is the main one's", c.has("sent C 4"));
    const std::string close1000 = std::string("\x03\xe8", 2), close4000 = std::string("\x0f\xa0") + "going away";
    int op = 0;
    check("a close frame of 2 bytes: closed, nothing else", send(C, close1000, nullptr, &op).empty() && c.log.size() == 1 && c.has("closed C") && op == -1);
    check("a close frame with a reason", send(B, close4000).empty() && c.has("closed B") && c.log.size() == 1);
    check("a command is no close frame", (send(C, join), !c.has("closed C")));
    check("a short frame that is no command: nothing", send(C, std::string("ok")).empty() && c.log.empty());

    // d) a payload that can't be replaced: the plugins aren't asked, and they're told
    c.can_replace = false;
    c.answer = "x";
    check("IDENTIFY: unchecked, and it went out as it was",
          send(C, identify).empty() && c.has("unchecked 2") && c.has("identify_sent " + identify) && !c.has("out 2"));
    check("a presence: unchecked", send(C, presence).empty() && c.has("unchecked 3") && !c.has("out 3"));
    check("another command: nothing to tell", send(C, join).empty() && !c.has("unchecked 4") && !c.has("out 4"));
    check("not the main gateway's: nothing to tell either", send(V, voice).empty() && c.log.size() == 1 && c.has("sent V 0"));
    c.can_replace = true;
    c.answer.clear();

    // the replaced payload: kept in a SentFrames (core/sent_frames.h), the old one dropped once, the Bytes made static
    {
        SentFrames sent;
        static int vtable;
        const std::string old = R"({"op":3,"d":{}})";
        uint64_t frame[4] = {0x1111, (uint64_t)old.data(), old.size(), 0x2222};
        std::vector<std::string> drops;
        auto drop = [&](void* data, const uint8_t* ptr, size_t len) {
            drops.push_back(std::to_string((uint64_t)data) + " " + std::string((const char*)ptr, len));
        };
        gateway_frame_replace(sent, frame, &vtable, drop, (const uint8_t*)old.data(), old.size(), std::string("new one"));
        check("the old payload is dropped once, with its own data word", drops.size() == 1 && drops[0] == std::to_string(0x2222) + " " + old);
        check("the Bytes is a static one over the kept text",
              frame[0] == (uint64_t)&vtable && std::string((const char*)frame[1], frame[2]) == "new one" && frame[3] == 0);
        const uint64_t first = frame[1];
        for (size_t k = 1; k < SentFrames::kKept; k++) {
            uint64_t f[4] = {0, (uint64_t)old.data(), old.size(), 0};
            gateway_frame_replace(sent, f, &vtable, drop, (const uint8_t*)old.data(), old.size(), "frame " + std::to_string(k));
        }
        check("it stays where it is while newer ones come, up to SentFrames' count",
              (uint64_t)first == frame[1] && std::string((const char*)first, 7) == "new one" && drops.size() == SentFrames::kKept);
    }

    // the two send paths: with hooks on one unit, both or neither, and sending on only with both in
    {
        struct Unit {
            std::vector<std::string> log;
            void begin() { log.push_back("begin"); }
            void end() { log.push_back("end"); }
            void fail() { log.push_back("fail"); }
        };
        auto paths = [](bool pass, Unit& u, int a, int b) {
            return gateway_send_paths(pass, u, [&](int i) { return i == 0 ? a : b; });
        };
        Unit u;
        SendPaths p = paths(false, u, 1, 1);
        check("hooks on: both in one unit", u.log == std::vector<std::string>{"begin", "end"} && p.count() == 2 && gateway_send_on(false, true, p));
        u.log.clear();
        p = paths(false, u, 1, -1);
        check("one path's function missing: the unit fails, sending stays off",
              u.log == std::vector<std::string>{"begin", "fail", "end"} && !gateway_send_on(false, true, p));
        u.log.clear();
        p = paths(false, u, 0, 1);
        check("one hook not made: sending stays off (the hook function failed the unit)", u.log == std::vector<std::string>{"begin", "end"}
              && !gateway_send_on(false, true, p));
        check("no static Bytes vtable: off", !gateway_send_on(false, false, paths(false, u, 1, 1)));
        u.log.clear();
        p = paths(true, u, 1, -1);
        check("passthru: each on its own, no unit, and nothing goes through the plugins",
              u.log.empty() && p.in[0] && !p.in[1] && !gateway_send_on(true, true, paths(true, u, 1, 1)));
    }

    check("op of the first ten bytes", gateway_frame_op((const uint8_t*)"{\"op\":12,\"d\"", 10) == 12 && gateway_frame_op((const uint8_t*)"{\"op\":1", 7) == -1
          && gateway_frame_op((const uint8_t*)"{\"op\":x,\"d\"", 10) == -1 && gateway_frame_op((const uint8_t*)"{\"op\":1234", 10) == -1);
    return bad;
}
