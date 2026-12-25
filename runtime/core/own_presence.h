#pragma once
// Cinder's own presence update (op 3), right after a plugin changed what it adds or hides (js/cinder.js refreshPresence).
// It is made from the presence Phoenix sent last on this connection, as it was before the plugins changed it, which goes
// through their gatewaySend handlers again. The answer waits here for the next command Phoenix sends over the main gateway
// and goes right behind it (core/gateway_out.cpp); a heartbeat that Phoenix is asked for (op 1) makes that be at once.
// It stays with the connection that presence was sent on, so it is never another account's. Nothing goes out before
// Discord's READY or RESUMED (the next connection's websocket may have the same address: over()), while the core lets no
// plugin change anything (two accounts: core/connections.h), twice as it was, or so fast that Discord's limit is reached:
// 5 in 20 seconds. Two of these are left to Phoenix.
// When the connection ends right after one, three times in a row, Discord doesn't take what a plugin put in there: given_up().
// Else each sign-in would send it again, and end the new connection.
// No system or Phoenix pieces, so test/own_presence_test.cpp runs it as it is.
#include <atomic>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include "core/token_guard.h"
#include "json.hpp"

class OwnPresence {
public:
    static constexpr uint64_t kWindowMs = 20'000;
    static constexpr size_t kInWindow = 3;
    static constexpr uint64_t kCutMs = 5'000;   // a connection that ends so soon after one ends because of it
    static constexpr int kCuts = 3;
    static constexpr size_t kMaxFrame = 15 * 1024;   // Discord closes the connection for a command that is too long

    // A command of Phoenix's on its way over the main gateway ws: as Phoenix made it, and as it goes out. True: it took the
    // place of one that waited. The plugins may have been asked for it before what that one was made for, so they are to be
    // asked again.
    bool sent(const void* ws, int op, std::string_view made, std::string_view out, uint64_t now) {
        if (op != 2 && op != 3 && op != 6) return false;
        std::lock_guard<std::mutex> lk(mu_);
        if (op == 3 && ws != ws_) return false;   // a late one of a connection that was given up
        const bool waited = waits_;
        drop();                             // what waits was made for something else now
        turn_++;
        if (op != 3) { cut(now); ws_ = ws; up_ = ended_ = false; }
        else if (ended_) { up_ = true; ended_ = false; }   // Phoenix goes on over it: another connection ended
        // The session goes on with the presence it had. What went out last may have been lost with the connection, so it
        // counts as unknown, and the same one goes again after RESUMED.
        if (op == 6) { last_ = nullptr; return false; }
        base_ = presence(op, made);
        if (!whole(nlohmann::json::parse(base_, nullptr, false))) base_.clear();
        last_ = nlohmann::json::parse(presence(op, out), nullptr, false);
        count(now);
        return waited && op == 3;
    }
    // READY or RESUMED came: Discord takes commands now.
    void up() { std::lock_guard<std::mutex> lk(mu_); up_ = ws_ != nullptr; }
    void closed(const void* ws, uint64_t now) {
        std::lock_guard<std::mutex> lk(mu_);
        if (ws == ws_) { cut(now); up_ = ended_ = false; ws_ = nullptr; drop(); turn_++; }
    }
    // The connection ended, a new one says HELLO, or Discord calls the session invalid: nothing goes out before the next READY
    // or RESUMED, also not over a websocket that has the address of the one before. (A command before the sign-in makes
    // Discord close the connection.) Which connection it was isn't known. When it was another one, Phoenix's next presence
    // over this one says so.
    void over(uint64_t now) { std::lock_guard<std::mutex> lk(mu_); if (up_) { cut(now); up_ = false; ended_ = true; drop(); turn_++; } }
    // The command to ask the plugins about, "" while there is none to send. may: changes may go out now. turn: for queue().
    std::string base(bool may, uint64_t* turn) {
        std::lock_guard<std::mutex> lk(mu_);
        *turn = turn_;
        return may && ready() ? command(base_) : std::string();
    }
    // frame: what the plugins made of base(). again: something of Phoenix's went out since.
    // limit: too many in a short time, *wait_ms says when to come back. bad: it is no presence update.
    enum class Answer { queued, same, again, limit, bad };
    Answer queue(uint64_t turn, std::string frame, bool may, uint64_t now, uint64_t* wait_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        if (turn != turn_ || !may || !ready()) return Answer::again;
        drop();   // this is newer
        token_guard::mend_halves(&frame);   // (a song's title cut in the middle of an emoji)
        const nlohmann::json j = nlohmann::json::parse(frame, nullptr, false);
        if (frame.size() > kMaxFrame || !j.is_object() || j.size() != 2 || !j.contains("op") || j["op"] != 3 || !j.contains("d") || !whole(j["d"])) return Answer::bad;
        if (j["d"] == last_) return Answer::same;
        if (uint64_t left = full(now)) { *wait_ms = left; return Answer::limit; }
        queued_ = std::move(frame);
        waits_ = true;
        return Answer::queued;
    }
    bool waits() const { return waits_; }   // (no lock: asked for every command)
    // A command of Phoenix's just went over ws: what goes behind it now, if anything.
    bool take(const void* ws, bool may, uint64_t now, std::string* frame) {
        std::lock_guard<std::mutex> lk(mu_);
        if (queued_.empty() || ws != ws_ || !may || !ready() || full(now)) return false;
        *frame = std::move(queued_);
        drop();
        last_ = nlohmann::json::parse(*frame, nullptr, false)["d"];
        count(now);
        if (own_at_ && now - own_at_ >= kCutMs) cuts_ = 0;   // the one before was fine
        own_at_ = now;
        return true;
    }
    // Discord ended the connection for what plugins make of the presence: none goes out any more.
    bool given_up() { std::lock_guard<std::mutex> lk(mu_); return cuts_ >= kCuts; }
    // It didn't go out after all: what others see isn't known now, so the same one is no "same" any more.
    void lost() { std::lock_guard<std::mutex> lk(mu_); last_ = nullptr; }

private:
    bool ready() const { return up_ && ws_ && !base_.empty() && cuts_ < kCuts; }
    // The connection is over: whether that was right after one of Cinder's.
    void cut(uint64_t now) {
        if (own_at_) cuts_ = now - own_at_ < kCutMs ? cuts_ + 1 : 0;
        own_at_ = 0;
    }
    void drop() { queued_.clear(); waits_ = false; }
    // What Discord takes as a presence: a member of another kind (a plugin's mistake) would close the connection. The first
    // IDENTIFY after Discord's start has the status "unknown": which one that is, online or invisible, only Phoenix knows, so
    // Cinder waits for the first presence it sends (2.0.101989: up to a minute).
    static bool whole(const nlohmann::json& d) {
        if (!d.is_object() || !d.contains("status") || !d["status"].is_string() || !d.contains("activities") || !d["activities"].is_array()) return false;
        if (d.contains("since") && !d["since"].is_null() && !d["since"].is_number_integer()) return false;
        if (d.contains("afk") && !d["afk"].is_boolean()) return false;
        for (const nlohmann::json& a : d["activities"])
            if (!a.is_object() || !a.contains("name") || !a["name"].is_string() || !a.contains("type") || !a["type"].is_number_integer()) return false;
        const std::string& s = d["status"].get_ref<const std::string&>();
        return s == "online" || s == "idle" || s == "dnd" || s == "invisible";
    }
    static std::string command(const std::string& d) { return "{\"op\":3,\"d\":" + d + "}"; }
    // The presence in a command, "" for none. Of an IDENTIFY nothing else is kept: it has the login token.
    static std::string presence(int op, std::string_view s) {
        std::vector<token_guard::Member> v;
        const bool ok = op == 2 ? token_guard::in_d(s, "presence", &v) : token_guard::members(s, 0, {"d"}, &v);
        return ok && v.size() == 1 && s[v[0].at] == '{' ? std::string(s.substr(v[0].at, v[0].end - v[0].at)) : std::string();
    }
    void count(uint64_t now) {
        times_.push_back(now);
        while (times_.size() > 8) times_.pop_front();
    }
    // How long until one more is all right, 0: now.
    uint64_t full(uint64_t now) {
        while (!times_.empty() && now - times_.front() >= kWindowMs) times_.pop_front();
        return times_.size() < kInWindow ? 0 : times_[times_.size() - kInWindow] + kWindowMs - now;
    }

    std::mutex mu_;
    const void* ws_ = nullptr;   // only told apart, never read
    bool up_ = false;
    bool ended_ = false;   // it was up when some connection ended (over())
    uint64_t turn_ = 1;
    uint64_t own_at_ = 0;  // when one of Cinder's went out last over this connection
    int cuts_ = 0;         // how many connections in a row ended right after one
    std::string base_, queued_;
    std::atomic<bool> waits_{false};   // whether there is something in queued_
    nlohmann::json last_;        // what others see: the presence that went out last
    std::deque<uint64_t> times_;
};
