#pragma once
// Discord's gateway connections, told by what is sent over them (core/gateway_out.cpp, platform/mac/gateway_mac.cpp):
// whether a login passed Cinder before its READY, and how many accounts are connected at once.
// Whose connection it is comes from the login token's first part, which is the account's id in base64. The token is read
// where it is, neither copied nor kept, and nothing here is logged.
// No system or Phoenix pieces, so test/connections_test.cpp runs it as it is.
#include <algorithm>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include "core/token_guard.h"

class Connections {
public:
    // Every connection sends a heartbeat about every 41 s. One that was silent this long is over.
    static constexpr int64_t kSilentMs = 100'000;
    // It was closed: it may come back at once (Discord asks for that now and then), so its account counts a while longer.
    static constexpr int64_t kAfterCloseMs = 30'000;
    // No message from anyone: the computer slept, and nobody can be called silent for it.
    static constexpr int64_t kStepMs = 20'000;
    // Phoenix's requests go out with another REST client, and nobody signed in: an account may be about to. So long at most.
    static constexpr uint64_t kOtherClientMs = 30'000;

    // A command (op) on its way over websocket ws.
    void sent(const void* ws, int op, const char* text, size_t len, uint64_t now_ms) {
        const std::string_view s(text, len);
        std::lock_guard<std::mutex> lk(mu_);
        step(now_ms);
        uint64_t back = 0;   // the account that signs in, if none of its connections is open
        auto at = std::find_if(all_.begin(), all_.end(), [ws](const One& c) { return c.ws == ws; });
        if (op == 0 || op == 7) {   // how a voice websocket begins: it got the address of a closed one
            if (at != all_.end()) all_.erase(at);
        } else if (op == 2 || op == 6) {
            if (s.find("\"token\"") == s.npos) return;   // (a voice websocket's)
            One c{ws, account_of(s), clock_, now_ms, ++seq_, op == 2};
            if (!c.account) c.account = unknown();
            // An account has one session: a login it began before won't get its READY any more.
            if (op == 2) {
                back = c.account;
                for (One& o : all_) if (o.account == c.account) { o.waits = false; if (!o.closed) back = 0; }
            }
            if (at != all_.end()) *at = c; else all_.push_back(c);
        } else if (at != all_.end()) {
            at->last = clock_;
            at->closed = false;
            if (op == 1) at->beats++;
            if (op == 1 && beat(s) > 2) at->waits = false;   // events came: it had its READY
        } else if (op == 1 && beat(s) >= 0) {   // a login from before Cinder's hook was in: nobody knows whose
            all_.push_back({ws, unknown(), clock_, now_ms, ++seq_, false, false, 1});
        }
        if (prune() || !back || ids_.size() != 1 || ids_[0] != back) return;
        // The one account is back (it had signed out, or it is the first): it may come with a new REST client.
        if (other_) trust(other_); else back_ = true;
    }
    void closed(const void* ws, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        step(now_ms);
        for (One& c : all_) if (c.ws == ws) {
            c.waits = false;
            c.closed = true;
            c.last = std::min(c.last, clock_ - (kSilentMs - kAfterCloseMs));
        }
        prune();
    }
    // A READY came: whether its login passed here.
    bool ready() {
        std::lock_guard<std::mutex> lk(mu_);
        for (One& c : all_) if (c.waits) { c.waits = false; return true; }
        return false;
    }
    // How many accounts are connected. A connection nobody knows the account of counts as one of its own.
    int accounts() {
        std::lock_guard<std::mutex> lk(mu_);
        return none_ ? 0 : (int)ids_.size();
    }
    // Whether a change may go out now: 0 for no, else a number that is another one once the accounts changed. Not while two
    // are connected, and after one left not before Phoenix asked for something itself: until then the REST client that
    // Cinder has may still be the one of the account that left. That request is very likely for the one that is left, not
    // surely: one the other account began before may come late.
    // And not while the requests of Phoenix go out with another client than before although nobody signed in: that may be a
    // second account before its login. Until the accounts change, the client from before is back, or kOtherClientMs.
    enum class Held { no, two, left, client };
    Held held(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        return held_at(now_ms);
    }
    uint64_t may_change(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        return held_at(now_ms) == Held::no ? epoch_ : 0;
    }
    // Phoenix sends a request of its own, with this REST client, and Cinder uses that one now. since: epoch() from before it looked.
    uint64_t epoch() {
        std::lock_guard<std::mutex> lk(mu_);
        return epoch_;
    }
    void client_seen(uint64_t since, const void* client, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        held_at(now_ms);
        // Expected: the first one, the one from before, or a new one as accounts came or went.
        if (!client_ || client == client_ || ids_.size() != 1 || left_ || back_) {
            trust(client);
            if (since == epoch_) left_ = false;
        } else if (client != other_) {
            other_ = client;
            other_until_ = now_ms + kOtherClientMs;
            turn_++;
        }
    }
    // Only one account is connected, and its login wasn't seen: a number for name(), else 0. Phoenix's REST client is that
    // account's, so an answer to GET /users/@me tells whose connection it is. Not before its third heartbeat: by then
    // every other connection from before the hook would have sent one too.
    uint64_t nameless() {
        std::lock_guard<std::mutex> lk(mu_);
        if (none_ || left_ || other_ || !client_ || ids_.size() != 1 || !unseen(ids_[0])) return 0;
        for (const One& c : all_) if (c.beats >= 3) return turn_;
        return 0;
    }
    // That account's id. Doesn't count when anything changed since nameless() gave turn.
    bool name(uint64_t id, uint64_t turn) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!id || id >= kNoId || turn != turn_ || ids_.size() != 1 || !unseen(ids_[0])) return false;
        for (One& c : all_) if (c.account == ids_[0]) c.account = id;
        ids_[0] = id;
        turn_++;
        return true;
    }
    // Whether account id is connected, or may be: a connection's account isn't known.
    bool maybe(uint64_t id) {
        std::lock_guard<std::mutex> lk(mu_);
        return std::any_of(all_.begin(), all_.end(), [id](const One& c) { return c.account == id || (c.account & kNoId); });
    }
    // For the check of what Phoenix calls an account (core/account_check.h).
    struct Known { bool connected = false, latest = false; int64_t since_login_ms = -1; };
    Known known(uint64_t id, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        Known k;
        const One* newest = nullptr;
        for (const One& c : all_) {
            if (c.account == id) k.connected = true;
            if (!newest || c.seq > newest->seq) newest = &c;
        }
        if (newest) { k.latest = newest->account == id; k.since_login_ms = (int64_t)(now_ms - newest->began); }
        return k;
    }

private:
    struct One { const void* ws; uint64_t account; int64_t last; uint64_t began, seq; bool waits, closed = false; int beats = 0; };   // waits: for its READY

    void step(uint64_t now) {
        if (now_ && now > now_) clock_ += std::min<int64_t>((int64_t)(now - now_), kStepMs);
        now_ = std::max(now_, now);
    }
    Held held_at(uint64_t now) {
        if (other_ && now >= other_until_) {   // it is Phoenix's client now, and what waited was for the one before
            trust(other_);
            epoch_++;
        }
        return ids_.size() > 1 ? Held::two : left_ ? Held::left : other_ ? Held::client : Held::no;
    }
    void trust(const void* client) {
        if (client != client_ || other_) turn_++;
        client_ = client;
        other_ = nullptr;
        back_ = false;
    }
    // Whether the accounts are others now.
    bool prune() {
        all_.erase(std::remove_if(all_.begin(), all_.end(), [this](const One& c) { return clock_ - c.last >= kSilentMs; }), all_.end());
        std::vector<uint64_t> ids;
        for (const One& c : all_) ids.push_back(c.account);
        std::sort(ids.begin(), ids.end());
        ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
        // Nobody: ids_ stays, as it may be the same account that comes back. Whether one left shows when the next signs in.
        none_ = ids.empty();
        if (none_ || ids == ids_) return false;
        turn_++;
        if (ids_.empty()) {   // the first one: nothing can have been meant for another
            ids_ = std::move(ids);
            return false;
        }
        epoch_++;
        if (other_) trust(other_);
        back_ = false;
        if (!std::includes(ids.begin(), ids.end(), ids_.begin(), ids_.end())) left_ = true;
        ids_ = std::move(ids);
        return true;
    }
    uint64_t unknown() { return kNoId | kUnseen | ++seq_; }
    static bool unseen(uint64_t account) { return (account & (kNoId | kUnseen)) == (kNoId | kUnseen); }

    // {"op":1,"d":N}: N, 0 for null, -1 for anything else (a voice websocket's op 1 has an object).
    static int64_t beat(std::string_view s) {
        size_t i = s.find("\"d\":");
        if (i == s.npos) return -1;
        i += 4;
        while (i < s.size() && s[i] == ' ') i++;
        if (s.substr(i, 4) == "null") return 0;
        int64_t n = -1;
        for (int digits = 0; i < s.size() && s[i] >= '0' && s[i] <= '9' && digits < 15; i++, digits++) n = (n < 0 ? 0 : n) * 10 + (s[i] - '0');
        return n;
    }
    // The account's id, or a number that stands for the token when it isn't of that kind. 0: not to be told.
    static uint64_t account_of(std::string_view s) {
        token_guard::Frame f;
        std::vector<token_guard::Member> v;
        if (!token_guard::read_frame(s, &f) || f.d.size() != 1 || !token_guard::members(s, f.d[0], {"token"}, &v) || v.size() != 1) return 0;
        const std::string_view t = s[v[0].at] == '"' ? s.substr(v[0].at + 1, v[0].end - v[0].at - 2) : std::string_view();
        if (t.empty()) return 0;
        const std::string_view first = t.substr(0, t.find('.'));
        uint64_t id = 0;
        uint32_t bits = 0;
        int have = 0;
        size_t digits = 0;
        bool ok = first.size() < t.size();
        for (char c : first) {
            const int v = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26 : c >= '0' && c <= '9' ? c - '0' + 52
                        : c == '+' || c == '-' ? 62 : c == '/' || c == '_' ? 63 : -1;
            if (c == '=') continue;
            if (v < 0) { ok = false; break; }
            bits = bits << 6 | (uint32_t)v;
            if ((have += 6) < 8) continue;
            have -= 8;
            const char d = (char)(bits >> have & 0xff);
            if (d < '0' || d > '9' || ++digits > 19) { ok = false; break; }
            id = id * 10 + (uint64_t)(d - '0');
        }
        if (ok && digits >= 15 && id < kNoId) return id;
        return (kNoId | std::hash<std::string_view>{}(t)) & ~kUnseen;
    }

    static constexpr uint64_t kNoId = 1ull << 63;   // no account's id is this large
    static constexpr uint64_t kUnseen = 1ull << 62;   // with it: its login wasn't seen, or had no token
    std::mutex mu_;
    std::vector<One> all_;
    std::vector<uint64_t> ids_;   // the accounts in all_, each once, in order; with nobody connected, the ones before
    bool none_ = true;            // nobody is connected
    bool left_ = false;           // one is gone, and no request of Phoenix's was seen since
    uint64_t epoch_ = 1;          // goes up when what a change was meant for may be another account
    uint64_t turn_ = 1;           // goes up with anything name() depends on
    const void* client_ = nullptr;   // Phoenix's REST client, as far as it is clear whose it is
    const void* other_ = nullptr;    // another one, seen although nobody signed in
    uint64_t other_until_ = 0;
    bool back_ = false;           // the one account signed in again, and no request was seen since
    uint64_t now_ = 0, seq_ = 0;
    int64_t clock_ = 0;   // as now_, without the time nobody sent anything
};
