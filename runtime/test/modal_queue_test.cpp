// ui/modal_queue.h: the order of modal requests while opens wait for the Workspace handle. drain()
// (ui/modal.cpp) runs the queue between frames; an open that cannot run yet goes back in front, and
// a close cancels a waiting open of its key. Built and run by test/modal_queue_test.sh.
#include <cstdio>
#include <deque>
#include <functional>
#include <string>
#include <unordered_map>
#include "ui/modal_queue.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

struct Request { bool open; std::string key; std::function<void()> fn; };

// One drain pass as ui/modal.cpp runs it, with no Workspace handle yet: opens wait (go back in
// front), closes cancel waiting opens of their key. Returns the keys cancelled.
static std::string drain(std::deque<Request>& queue) {
    std::deque<Request> todo;
    todo.swap(queue);
    size_t requeued = 0;
    std::string cancelled;
    for (auto& r : todo) {
        if (r.open) modal_requeue_open(queue, requeued, std::move(r));
        else if (modal_cancel_waiting_opens(queue, requeued, r.key)) cancelled += r.key;
    }
    return cancelled;
}

static std::string keys(const std::deque<Request>& q) {
    std::string s;
    for (const Request& r : q) s += (r.open ? "+" : "-") + r.key + " ";
    return s;
}

int main() {
    // Two opens wait: they keep their order on every retry.
    std::deque<Request> q{{true, "a", nullptr}, {true, "b", nullptr}};
    for (int pass = 1; pass <= 3; pass++) {
        drain(q);
        printf("after pass %d: %s\n", pass, keys(q).c_str());
        CHECK(keys(q) == "+a +b ");
    }
    // A close queued meanwhile (at the back) cancels its open; the others keep their place.
    q.push_back({true, "c", nullptr});
    q.push_back({false, "a", nullptr});
    CHECK(drain(q) == "a");
    CHECK(keys(q) == "+b +c ");
    // Within one pass: an open put back, cancelled by a close later in the same pass, then another
    // open put back: it goes first, not after a gap.
    q = {{true, "x", nullptr}, {false, "x", nullptr}, {true, "y", nullptr}, {true, "z", nullptr}};
    CHECK(drain(q) == "x");
    CHECK(keys(q) == "+y +z ");
    // A non-open request (fn) is not cancelled by a close of the same key.
    std::deque<Request> fnq;
    size_t requeued = 0;
    fnq.push_back({false, "k", [] {}});
    CHECK(!modal_cancel_waiting_opens(fnq, requeued, "k") && fnq.size() == 1);

    // A modal that has gone is not reported closed while another of its key is open or waits to be.
    struct Open { std::string key; };
    std::unordered_map<int, Open> open{{1, {"credit:0"}}};
    std::deque<Request> none, waits{{true, "credit:1", nullptr}}, closes{{false, "credit:2", nullptr}}, other{{true, "credit:2", [] {}}};
    CHECK(modal_key_in_use(open, none, "credit:0"));
    CHECK(modal_key_in_use(open, waits, "credit:1"));
    CHECK(!modal_key_in_use(open, waits, "credit:2"));
    CHECK(!modal_key_in_use(open, closes, "credit:2"));
    CHECK(!modal_key_in_use(open, other, "credit:2"));
    open.clear();
    CHECK(!modal_key_in_use(open, none, "credit:0"));

    // The window of a plugin that was removed is closed. Others wait for their content.
    CHECK(modal_left_empty("plugin:Hello", 0));
    CHECK(!modal_left_empty("plugin:Hello", 1));
    CHECK(!modal_left_empty("notifications", 0) && !modal_left_empty("", 0));

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
