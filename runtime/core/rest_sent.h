// What a request of Cinder's sends: its body and content type. Discord reads them from here, without a copy of its own
// (core/rest.cpp set_body), and only a success says that it has read them to the end. After a refusal, an error or no answer
// in time its connection may still be sending, so they stay a while longer. For one thread. Tested: test/rest_sent_test.cpp.
#pragma once
#include <cstdint>
#include <deque>
#include <memory>
#include <string>
#include <utility>

struct RestSent { std::string body, content_type; };

class RestSentKept {
public:
    static constexpr uint64_t kKeptMs = 10 * 60 * 1000;
    // The request with these is over. status: of its answer, 0 without one.
    void over(std::unique_ptr<RestSent> sent, int status, uint64_t now) {
        while (!kept_.empty() && now - kept_.front().first >= kKeptMs) kept_.pop_front();
        if (!sent->body.empty() && (status < 200 || status > 299)) kept_.emplace_back(now, std::move(sent));
    }
    size_t count() const { return kept_.size(); }

private:
    std::deque<std::pair<uint64_t, std::unique_ptr<RestSent>>> kept_;
};
