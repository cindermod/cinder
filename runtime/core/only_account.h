#pragma once
// Whether only one account has signed in since Discord started. What may never see another account's data by mistake asks here
// (js/cinder/stores.js ownUploads). The answer never goes back to yes: once there was another one, or there may have been, it
// is no until Discord is started again. So it has a memory of its own and takes nothing from what core/connections.h knows
// about the accounts that are connected now, which may forget.
// In doubt there was another one: a READY that can't be read or whose login wasn't seen, a login that ended without its READY, a session that goes on
// although no READY named it, a connection from before Cinder's hooks. While a login waits for its READY the answer is no too.
// No system or Phoenix pieces. Called under the lock of Connections, tested in test/connections_test.cpp.
#include <algorithm>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>
#include "core/token_guard.h"

class OnlyAccount {
public:
    bool sure() const { return first_ && !another_ && waiting_.empty(); }
    void login(const void* ws) {   // (its READY comes later)
        ended(ws);
        waiting_.push_back(ws);
    }
    void resume(const void* ws, std::string_view frame) {
        ended(ws);
        std::vector<token_guard::Member> v;
        const bool one = token_guard::in_d(frame, "session_id", &v) && v.size() == 1 && frame[v[0].at] == '"';
        const std::string id = one ? token_guard::detail::key_name(frame.substr(v[0].at, v[0].end - v[0].at)) : std::string();
        if (id.empty() || std::find(sessions_.begin(), sessions_.end(), id) == sessions_.end()) another_ = true;
    }
    // account: 0 when it can't be read.
    void ready(uint64_t account, const std::string& session) {
        // (Of several that wait it may be another one's: then that one is missed here, and it stays at no.)
        if (!waiting_.empty()) waiting_.erase(waiting_.begin());
        else another_ = true;   // its login went out before Cinder's hooks: others may have, and nobody would notice
        if (!account || (first_ && first_ != account)) another_ = true;
        if (!first_) first_ = account;
        if (!session.empty()) sessions_.push_back(session);
        if (sessions_.size() > 50) sessions_.erase(sessions_.begin());
    }
    void ended(const void* ws) { if (std::erase(waiting_, ws)) another_ = true; }
    void unknown() { another_ = true; }   // a connection that nobody saw begin

private:
    bool another_ = false;   // never false again
    uint64_t first_ = 0;
    std::vector<const void*> waiting_;    // logins without their READY
    std::vector<std::string> sessions_;   // of the READYs
};
