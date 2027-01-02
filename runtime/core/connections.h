#pragma once
// Discord's gateway connections, told by what is sent over them (core/gateway_out.cpp, platform/mac/gateway_mac.cpp):
// whether a login passed Cinder before its READY, and how many accounts are connected at once.
// Whose connection it is says Discord: a login (IDENTIFY) gets a READY with the account's id, and a RESUME names the
// session that an earlier READY began. Until its READY a login is somebody's, nobody knows whose. The login token isn't
// looked at. The sessions' ids stay in here, and nothing here is logged.
// The parsers don't say which connection a READY came over. With one login waiting it is that one's. With more, all of
// them wait until each had its READY: all for the same account, then they are that account's, else nobody knows whose.
// A login that ended without its READY still counts there for a moment, as that READY may be on its way.
// A READY that comes later than that can still give the next login the wrong name. It stays so until that login's own READY:
// nobody waits for one then, so a name is wrong somewhere, and nobody knows any more whose the connections are.
// If that login ends without a READY, nothing shows the mistake (test/connections_random_test.cpp counts how rare that is).
// In doubt an account is one nobody knows: it counts as one more, so nothing is changed for the wrong one.
// No system or Phoenix pieces, so test/connections_test.cpp runs it as it is.
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include "core/only_account.h"
#include "core/token_guard.h"

class Connections {
public:
    // Every connection sends a heartbeat about every 41 s. One that was silent this long is over.
    static constexpr int64_t kSilentMs = 100'000;
    // It was closed: it may come back at once (Discord asks for that now and then), so its account counts a while longer.
    static constexpr int64_t kAfterCloseMs = 30'000;
    // No message from anyone: the computer slept, and nobody can be called silent for it.
    static constexpr int64_t kStepMs = 20'000;
    // A login ended without its READY: so long that one may still come and be taken for another login's.
    static constexpr int64_t kLateReadyMs = 5'000;
    // A login is open that long without a READY: it was missed, and none is waited for any more (Discord sends it within
    // seconds). Else every later login would have to wait for it too.
    static constexpr uint64_t kOwedMs = 300'000;
    // So much of a time without a message counts for how long a READY was waited for: the computer slept during the rest.
    static constexpr uint64_t kSleepMs = 60'000;
    // Phoenix's requests go out with another REST client, and nobody signed in: an account may be about to. So long at most.
    // A limit that is known: when the new account's client asks before that account signs in and the one from before is just
    // gone or silent, Cinder takes the wrong client for its. So a change asks Discord whose it is (unchecked).
    static constexpr uint64_t kOtherClientMs = 30'000;

    // A command (op) on its way over websocket ws.
    void sent(const void* ws, int op, const char* text, size_t len, uint64_t now_ms) {
        const std::string_view s(text, len);
        std::lock_guard<std::mutex> lk(mu_);
        step(now_ms);
        auto at = std::find_if(all_.begin(), all_.end(), [ws](const One& c) { return c.ws == ws; });
        if (op == 0 || op == 7) {   // how a voice websocket begins: it got the address of a closed one
            if (at != all_.end()) take_out(at);
            only_.ended(ws);
        } else if (op == 2 || op == 6) {
            if (s.find("\"token\"") == s.npos) return;   // (a voice websocket's)
            if (op == 2) only_.login(ws);
            else only_.resume(ws, s);
            One c(ws, unknown(), clock_, now_ms, ++seq_, op == 2);
            c.awake = awake_;
            if (op == 6) {
                if (const uint64_t id = whose(s)) c.account = id;
                c.proven = c.account == first_;
            }
            else {
                turn_++;
                if (at != all_.end() && !at->closed && !at->waits) c.over = at->account;
                if (!waits()) { asked_ = nullptr; asked_many_ = false; }
            }
            if (at != all_.end()) take_out(at);
            all_.push_back(std::move(c));
        } else if (at != all_.end()) {
            at->last = clock_;
            at->closed = false;
            if (op == 1) at->beats++;
        } else if (op == 1 && beat(s) >= 0) {   // a login from before Cinder's hook was in: nobody knows whose
            at = std::find_if(all_.begin(), all_.end(), [](const One& c) { return !c.ws; });   // (its READY was seen)
            if (at == all_.end()) only_.unknown();
            if (at == all_.end()) at = all_.insert(at, One(nullptr, unknown(), clock_, now_ms, ++seq_, false));
            at->ws = ws;
            at->last = clock_;
            at->beats = 1;
        }
        prune();
    }
    void closed(const void* ws, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        only_.ended(ws);
        step(now_ms);
        auto at = std::find_if(all_.begin(), all_.end(), [ws](const One& c) { return c.ws == ws; });
        if (at != all_.end() && at->waits) take_out(at);
        else if (at != all_.end()) {
            at->closed = true;
            if (at->owed) late_.push_back(clock_ + kLateReadyMs);
            at->owed = false;
            at->last = std::min(at->last, clock_ - (kSilentMs - kAfterCloseMs));
        }
        prune();
    }
    // A READY came, as Discord sent it: whether its login passed here.
    bool ready(std::string_view frame) {
        Session is;
        read_ready(frame, &is);
        std::lock_guard<std::mutex> lk(mu_);
        only_.ready(is.account, is.id);
        prune();
        const auto login = std::find_if(all_.begin(), all_.end(), [](const One& c) { return !c.proven && (c.waits || c.owed); });
        const bool same = is.account && (!first_ || first_ == is.account);
        if (is.account && !same) mixed_ = true;
        if (same) {
            first_ = is.account;
            if (login != all_.end()) login->proven = true;
        }
        if (is.account && !is.id.empty()) known_.push_back(is);
        if (known_.size() > 50) known_.erase(known_.begin());
        if (!owed()) {
            const bool there = is.account && std::any_of(all_.begin(), all_.end(), [&](const One& c) { return c.account == is.account; });
            nobody_knows();   // one READY too many: one of them may have a wrong name
            if (!late_.empty()) late_.erase(late_.begin());   // a login's that ended just now
            else if (!there) {
                // Somebody's whose login wasn't seen: a connection of its own, until it sends something.
                all_.push_back(One(nullptr, unknown(), clock_, now_, ++seq_, false));
                all_.back().proven = same;
            }
            prune();
            return false;
        }
        heard_.push_back(is.account);
        if (heard_.size() >= owed() + late_.size()) settle(all_same());
        return true;
    }
    // How many accounts are connected. A connection nobody knows the account of counts as one of its own, a login that
    // waits for its READY too.
    int accounts() {
        std::lock_guard<std::mutex> lk(mu_);
        return (none_ ? 0 : (int)ids_.size()) + (int)waits();
    }
    // Whether a change may go out now: 0 for no, else a number that is another one once the accounts changed. Not while two
    // are connected, and after one left not before Phoenix asked for something itself: until then the REST client that
    // Cinder has may still be the one of the account that left. That request is very likely for the one that is left, not
    // surely: one the other account began before may come late.
    // And not while the requests of Phoenix go out with another client than before although nobody signed in: that may be a
    // second account before its login. Until the accounts change, the client from before is back, or kOtherClientMs.
    // And not while an account signs in, unless it is the first one and alone: it is known a moment later, with its READY.
    // A login that ended without its READY counts as an account that left.
    enum class Held { no, two, left, signs_in, client };
    Held held(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        return held_at(now_ms);
    }
    uint64_t may_change(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        return held_at(now_ms) == Held::no ? epoch_ : 0;
    }
    // Whether there was only one account since the start, and it is connected: every connection's READY named the same one, or
    // it resumed a session of such a READY. One that waits for its READY, or whose READY wasn't seen, isn't proven: no as long
    // as it is there, and for good once it ends like that beside another one (mixed), as for a READY that names another account.
    bool alone(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        return alone_at(now_ms);
    }
    // For what may only count for that one account: two numbers while alone(), zeros otherwise. accounts is another one once the
    // accounts changed (may_change). client too once Phoenix's REST client is another one: what was asked with both the same
    // went out with one client.
    struct Sole { uint64_t accounts = 0, client = 0; };
    Sole sole(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!alone_at(now_ms)) return {};
        return {epoch_, turn_};
    }
    bool mixed() {
        std::lock_guard<std::mutex> lk(mu_);
        return mixed_;
    }
    // For a change that can wait: the number as well while an account signs in, which is soon over. When its turn comes,
    // turn() says what to do with it: only for the same number may it go out.
    uint64_t may_ask(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        const Held held = held_at(now_ms);
        return held == Held::no || held == Held::signs_in ? epoch_ : 0;
    }
    enum class Turn { refused, go, wait };
    Turn turn(uint64_t number, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        const Held held = held_at(now_ms);
        return number != epoch_ ? Turn::refused : held == Held::no ? client_turn() : held == Held::signs_in ? Turn::wait : Turn::refused;
    }
    // Phoenix's REST client may be of an account that left, or of one that hasn't signed in yet: a change waits until
    // GET /users/@me with it has named the account that is connected. A number for checked() while that is wanted, else 0.
    uint64_t unchecked(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        const Turn turn = held_at(now_ms) == Held::no ? client_turn() : Turn::refused;
        return turn == Turn::wait && !waits() && client_ ? turn_ : 0;
    }
    // Whether changes are refused as nobody knows whose the one connection is: its sign-in wasn't seen.
    bool unseen(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        return held_at(now_ms) == Held::no && checked_ != turn_ && client_turn() == Turn::refused;
    }
    // The answer. It counts only as long as accounts and client are those it was asked for. Whether it is the connected one.
    bool checked(uint64_t id, uint64_t turn) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!id || turn != turn_) return true;
        checked_ = turn;
        client_is_ = id;
        return client_turn() == Turn::go;
    }
    // Whose the client is by Discord's answer to GET /users/@me, 0 if it doesn't say (401, 429, no answer).
    static uint64_t account_in(int status, std::string_view body) {
        std::vector<token_guard::Member> id;
        if (status != 200 || body.empty() || body[0] != '{' || !token_guard::members(body, 0, {"id"}, &id) || id.size() != 1 || body[id[0].at] != '"') return 0;
        return std::strtoull(token_guard::detail::key_name(body.substr(id[0].at, id[0].end - id[0].at)).c_str(), nullptr, 10);
    }
    // Phoenix sends a request of its own, with this REST client, and Cinder uses that one now. since: epoch() from before it looked.
    uint64_t epoch() {
        std::lock_guard<std::mutex> lk(mu_);
        return epoch_;
    }
    void client_seen(uint64_t since, const void* client, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        held_at(now_ms);
        const bool waiting = waits() > 0;
        if (waiting && asked_ && asked_ != client) asked_many_ = true;
        if (waiting) asked_ = client;
        // Expected: the first one, the one from before, or a new one as accounts came or went. Not a new one while the first
        // login waits: that may be a second account's.
        if (!client_ || client == client_ || ids_.size() > 1 || (ids_.empty() && !waiting) || left_ || back_) {
            trust(client);
            if (since == epoch_ && !waiting) left_ = false;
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
        if (none_ || left_ || other_ || !client_ || waits() || ids_.size() != 1 || !(ids_[0] & kNoId)) return 0;
        for (const One& c : all_) if (c.beats >= 3) return turn_;
        return 0;
    }
    // That account's id. Doesn't count when anything changed since nameless() gave turn.
    bool name(uint64_t id, uint64_t turn) {
        std::lock_guard<std::mutex> lk(mu_);
        if (!id || id >= kNoId || turn != turn_ || ids_.size() != 1 || !(ids_[0] & kNoId)) return false;
        for (One& c : all_) if (c.account == ids_[0]) { c.account = id; c.guessed = true; }
        ids_[0] = id;
        count_named();
        turn_++;
        return true;
    }
    // Whether account id is connected, or may be: a connection's account isn't known.
    bool maybe(uint64_t id) {
        std::lock_guard<std::mutex> lk(mu_);
        return std::any_of(all_.begin(), all_.end(), [id](const One& c) { return c.account == id || (c.account & kNoId); });
    }
    // Whose notice bar is up (core/notice.cpp). only: the one account that is connected, 0 when nobody is, its id isn't known,
    // or another one may be on its way. several: two accounts with different ids were connected since the start. unsure: there may
    // be a second one now, but it can be the same one: somebody signs in, or a connection's account has no id yet.
    struct Shown { uint64_t only = 0; bool several = false, unsure = false, any = false; };
    Shown shown(uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        const Held held = held_at(now_ms);
        Shown s;
        s.any = !none_;
        s.several = several_;
        s.unsure = held == Held::signs_in || (!none_ && ids_.size() > 1);
        if (held == Held::no && !none_ && !waits() && ids_.size() == 1 && !(ids_[0] & kNoId)
            && std::any_of(all_.begin(), all_.end(), [&](const One& c) { return c.account == ids_[0] && !c.closed; })) s.only = ids_[0];
        return s;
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

    // Whether only one account has signed in since Discord started, for certain (core/only_account.h). Never yes again after a no
    // that wasn't just a login waiting.
    bool only_one() {
        std::lock_guard<std::mutex> lk(mu_);
        return only_.sure();
    }

private:
    OnlyAccount only_;
    struct Session { std::string id; uint64_t account = 0; };
    struct One {
        One(const void* ws, uint64_t account, int64_t clock, uint64_t began, uint64_t seq, bool waits)
            : ws(ws), account(account), last(clock), began(began), seq(seq), waits(waits) {}
        const void* ws;   // nullptr: not known yet
        uint64_t account;
        int64_t last;
        uint64_t began, seq, awake = 0;   // awake: awake_ when it began
        bool waits;   // for its READY; not in ids_ until then
        bool owed = false;   // it waited for too long and counts as nobody's, but its READY may still come
        bool closed = false;
        bool proven = false;   // (alone)
        bool guessed = false;  // its account's name came from Phoenix's REST client (name), not from a READY
        int beats = 0;
        uint64_t over = 0;               // a login over an open connection: whose that was
    };
    using At = std::vector<One>::iterator;

    void step(uint64_t now) {
        if (now_ && now > now_) clock_ += std::min<int64_t>((int64_t)(now - now_), kStepMs);
        if (now_ && now > now_) awake_ += std::min<uint64_t>(now - now_, kSleepMs);
        now_ = std::max(now_, now);
    }
    Held held_at(uint64_t now) {
        if (other_ && now >= other_until_) {   // it is Phoenix's client now, and what waited was for the one before
            trust(other_);
            epoch_++;
        }
        const size_t waiting = waits();
        const bool first = waiting == 1 && ids_.empty() && late_.empty() && heard_.empty();
        return ids_.size() > 1 ? Held::two : left_ ? Held::left : waiting && !first ? Held::signs_in
             : other_ ? Held::client : Held::no;
    }
    Turn client_turn() const {
        if (none_) return Turn::wait;
        // Nobody knows whose the connection is, or only the client said so: then its answer proves nothing.
        if (ids_.size() != 1 || (ids_[0] & kNoId) || std::any_of(all_.begin(), all_.end(), [](const One& c) { return c.guessed; })) return Turn::refused;
        return checked_ != turn_ ? Turn::wait : client_is_ == ids_[0] ? Turn::go : Turn::refused;
    }
    bool alone_at(uint64_t now) {
        return held_at(now) == Held::no && !mixed_ && !all_.empty() && std::all_of(all_.begin(), all_.end(), [](const One& c) { return c.proven; });
    }
    void trust(const void* client) {
        if (client != client_ || other_) turn_++;
        client_ = client;
        other_ = nullptr;
        back_ = false;
    }
    size_t waits() const { return (size_t)std::count_if(all_.begin(), all_.end(), [](const One& c) { return c.waits; }); }
    size_t owed() const { return (size_t)std::count_if(all_.begin(), all_.end(), [](const One& c) { return c.waits || c.owed; }); }
    uint64_t all_same() const {   // the account that every READY heard of names, else 0
        return !heard_.empty() && std::all_of(heard_.begin(), heard_.end(), [&](uint64_t id) { return id == heard_[0]; }) ? heard_[0] : 0;
    }
    void nobody_knows() { for (One& c : all_) if (c.ws) c.account = unknown(); }
    // The logins that wait had their READY: account id, 0 when it isn't known whose.
    void settle(uint64_t id) {
        bool open = false;
        for (One& c : all_) {
            if (c.waits || c.owed) {
                c.waits = c.owed = c.guessed = false;
                open = open || c.over == id;
                if (id) c.account = id;
            } else if (c.account == id && !c.closed) open = true;
        }
        // They name several: one may be the READY of a login that has a name already.
        if (std::any_of(heard_.begin(), heard_.end(), [&](uint64_t h) { return h != heard_[0]; })) nobody_knows();
        late_.clear();
        heard_.clear();
        turn_++;
        const bool first = ids_.empty();
        if (prune() || !id || open || ids_.size() != 1 || ids_[0] != id) return;
        // The one account is back (it had signed out, or it is the first): it may come with a new REST client, or came with
        // it. With two new ones, or with one while it was the first, that may be somebody else's.
        if (!asked_) { if (other_ && !first) trust(other_); else if (!other_) back_ = true; }
        else if (!first && !asked_many_) trust(asked_);
        else if (!first) {
            other_ = asked_;
            other_until_ = now_ + kOtherClientMs;
        }
    }
    // A connection is over. If it waited for its READY, nobody will know whose it was, and Cinder may have that account's
    // REST client now: then it counts as one that left.
    At take_out(At at) {
        const One c = std::move(*at);
        at = all_.erase(at);
        // Nobody knows whose it was. (A sign-in that is cut off while nothing else is open doesn't count: whoever signs in next is named.)
        if (!c.proven && (!c.waits || std::any_of(all_.begin(), all_.end(), [](const One& o) { return !o.closed; }))) mixed_ = true;
        if (c.waits || c.owed) late_.push_back(clock_ + kLateReadyMs);
        if (c.waits) {
            turn_++;
            epoch_++;
            left_ = true;
        }
        if (!owed()) heard_.clear();
        return at;
    }
    // Whose session a RESUME goes on with, if its READY was seen: that named both, also when the connection ended long ago.
    uint64_t whose(std::string_view s) const {
        std::vector<token_guard::Member> v;
        if (!token_guard::in_d(s, "session_id", &v) || v.size() != 1 || s[v[0].at] != '"') return 0;
        const std::string id = token_guard::detail::key_name(s.substr(v[0].at, v[0].end - v[0].at));
        const auto is = std::find_if(known_.begin(), known_.end(), [&](const Session& k) { return k.id == id; });
        return is == known_.end() ? 0 : is->account;
    }
    // The account and the session of a READY. account: 0 when they can't be read.
    static void read_ready(std::string_view s, Session* is) {
        std::vector<token_guard::Member> user, id, session;
        auto text = [&](const token_guard::Member& m) { return s[m.at] == '"' ? token_guard::detail::key_name(s.substr(m.at, m.end - m.at)) : std::string(); };
        if (!token_guard::in_d(s, "user", &user) || user.size() != 1 || s[user[0].at] != '{' || !token_guard::members(s, user[0].at, {"id"}, &id) || id.size() != 1) return;
        const std::string n = text(id[0]);
        if (n.empty() || n.size() > 19 || n.find_first_not_of("0123456789") != n.npos) return;
        const uint64_t account = std::strtoull(n.c_str(), nullptr, 10);
        if (account >= kNoId || !token_guard::in_d(s, "session_id", &session)) return;
        is->account = account;
        if (session.size() == 1) is->id = text(session[0]);
    }
    // Whether the accounts are others now.
    bool prune() {
        for (At at = all_.begin(); at != all_.end();) at = clock_ - at->last >= kSilentMs ? take_out(at) : at + 1;
        for (One& c : all_) if (c.owed && awake_ - c.awake >= kOwedMs) {
            c.owed = false;
            late_.push_back(clock_);   // (counts on while there are READYs heard that may have been its)
        }
        if (!owed()) heard_.clear();
        // (one of the READYs heard may have been its: then it counts on)
        if (heard_.empty()) late_.erase(std::remove_if(late_.begin(), late_.end(), [this](int64_t until) { return clock_ >= until; }), late_.end());
        // One that waits so long although it is open won't get its READY any more, or it wasn't seen, or can't be told from
        // another's.
        for (One& c : all_) if (c.waits && awake_ - c.awake >= (uint64_t)kSilentMs) {
            c.waits = false;
            c.owed = true;
            turn_++;
        }
        std::vector<uint64_t> ids;
        for (const One& c : all_) if (!c.waits) ids.push_back(c.account);
        std::sort(ids.begin(), ids.end());
        ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
        // Nobody: ids_ stays, as it may be the same account that comes back. Whether one left shows when the next signs in.
        none_ = ids.empty();
        if (none_ || ids == ids_) return false;
        turn_++;
        if (ids_.empty()) {   // the first one: nothing can have been meant for another
            ids_ = std::move(ids);
            count_named();
            return false;
        }
        epoch_++;
        if (other_) trust(other_);
        back_ = false;
        if (!std::includes(ids.begin(), ids.end(), ids_.begin(), ids_.end())) left_ = true;
        ids_ = std::move(ids);
        count_named();
        return true;
    }
    void count_named() {
        for (uint64_t id : ids_) if (!(id & kNoId)) {
            if (last_named_ && last_named_ != id) several_ = true;
            last_named_ = id;
        }
    }
    uint64_t unknown() { return kNoId | ++seq_; }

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
    static constexpr uint64_t kNoId = 1ull << 63;   // no account's id is this large
    std::mutex mu_;
    std::vector<One> all_;
    std::vector<uint64_t> heard_;   // the accounts of READYs that came while more than one login waited (0: not readable)
    std::vector<int64_t> late_;     // logins that ended without their READY: until when it may still come
    const void* asked_ = nullptr;   // the REST client seen last while a login waited
    bool asked_many_ = false;       // there were others
    std::vector<uint64_t> ids_;   // the accounts in all_, each once, in order; with nobody connected, the ones before
    bool none_ = true;            // nobody is connected
    bool several_ = false;        // two accounts with different ids were connected since the start, at once or one after the other
    uint64_t first_ = 0;          // (alone) the account that the first READY named
    bool mixed_ = false;          // (alone) another one, or a connection that may have been another one's
    uint64_t checked_ = 0, client_is_ = 0;   // (checked) for which turn_ Discord was asked whose the client is, and its answer
    std::vector<Session> known_;   // the latest READYs' sessions, and whose they are (whose)
    uint64_t last_named_ = 0;    // (for that) the last account whose id was known
    bool left_ = false;           // one is gone, and no request of Phoenix's was seen since
    uint64_t epoch_ = 1;          // goes up when what a change was meant for may be another account
    uint64_t turn_ = 1;           // goes up with anything name() depends on
    const void* client_ = nullptr;   // Phoenix's REST client, as far as it is clear whose it is
    const void* other_ = nullptr;    // another one, seen although nobody signed in
    uint64_t other_until_ = 0;
    bool back_ = false;           // the one account signed in again, and no request was seen since
    uint64_t now_ = 0, seq_ = 0;
    uint64_t awake_ = 0;   // as now_, with a long time in which nobody sent anything as kSleepMs
    int64_t clock_ = 0;   // as now_, without the time nobody sent anything
};

// When to ask Discord whose Phoenix's REST client is (Connections::unchecked): only while a plugin's change waits, which it does
// for wait_ms at most. All that wait share one question. Whatever accounts, clients and answers do: kGapMs between two, and
// kMost in any minute. Then changes wait for room, and are refused after wait_ms as without an answer.
class ClientCheck {
public:
    static constexpr uint64_t kGapMs = 2'000;
    static constexpr size_t kMost = 10;   // (fewer refuse many good changes on a bad connection)
    explicit ClientCheck(uint64_t wait_ms) : wait_ms_(wait_ms) {}
    // change: one is asked for now. A number for checked() if Discord is to be asked now, else 0.
    uint64_t ask(Connections& who, bool change, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        now_ms = latest_ = std::max(latest_, now_ms);   // (another thread may have looked at the clock later, and come first)
        if (change) until_ = now_ms + wait_ms_;
        const uint64_t turn = now_ms < until_ ? who.unchecked(now_ms) : 0;
        if (!turn || now_ms < pause_ || (turn == asked_ && now_ms < next_) || (n_ && now_ms - last_[(n_ - 1) % kMost] < kGapMs)) return 0;
        if (n_ >= kMost && now_ms - last_[n_ % kMost] < 60'000) return 0;
        last_[n_++ % kMost] = now_ms;
        asked_ = turn;
        next_ = now_ms + wait_ms_;
        return turn;
    }
    // There was no answer: asked again soon, while a change waits. Not at once: a plugin may ask for one after the other.
    void failed(uint64_t turn, int status, uint64_t now_ms) {
        std::lock_guard<std::mutex> lk(mu_);
        if (status == 429) pause_ = std::max(latest_, now_ms) + wait_ms_;   // too many requests: whatever changes meanwhile
        else if (turn == asked_) next_ = now_ms + kGapMs;
    }

private:
    const uint64_t wait_ms_;
    std::mutex mu_;
    uint64_t until_ = 0, asked_ = 0, next_ = 0, pause_ = 0, latest_ = 0;
    uint64_t last_[kMost] = {};   // when the latest questions went out, n_ so far
    size_t n_ = 0;
};
