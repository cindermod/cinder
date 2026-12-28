#pragma once
// ui/modal.cpp's request queue, apart from Phoenix so test/modal_queue_test.cpp runs it. An open
// that still waits for the Workspace handle goes back in front of the queue: a close of its key
// queued meanwhile (JS thread, at the back) must come after it to cancel it. One drain pass puts
// back the opens that wait in the order they came, so two waiting opens keep their order however
// many times they are retried. Request: {bool open; std::string key; fn} (fn set: not an open).
#include <cstddef>
#include <deque>
#include <string>
#include <utility>

// requeued: the opens put back so far in this pass (0 at its start); they are the queue's first.
template <class Request>
void modal_requeue_open(std::deque<Request>& q, size_t& requeued, Request&& r) {
    if (requeued > q.size()) requeued = q.size();
    q.insert(q.begin() + (std::ptrdiff_t)requeued, std::move(r));
    requeued++;
}

// A close of key: the opens of key that still wait are taken out. True if there was one.
template <class Request>
bool modal_cancel_waiting_opens(std::deque<Request>& q, size_t& requeued, const std::string& key) {
    bool cancelled = false;
    for (size_t i = 0; i < q.size();) {
        if (q[i].fn || !q[i].open || q[i].key != key) { i++; continue; }
        if (i < requeued) requeued--;
        q.erase(q.begin() + (std::ptrdiff_t)i);
        cancelled = true;
    }
    return cancelled;
}

// Whether a modal of key is open, or waits to be: a modal of the same key that has just gone is then
// not reported closed, as its report would take away what the newer one shows. The newer one reports
// for both. modals: id -> {key}.
template <class Modals, class Request>
bool modal_key_in_use(const Modals& modals, const std::deque<Request>& q, const std::string& key) {
    for (const auto& [id, m] : modals)
        if (m.key == key) return true;
    for (const Request& r : q)
        if (r.open && !r.fn && r.key == key) return true;
    return false;
}

// Whether a window has nothing to show and never will: that of a plugin ("plugin:<name>", built by Cinder itself) that
// is gone. A plugin's own window can be empty for a moment, until its tree is there. built: 1 when something was drawn.
inline bool modal_left_empty(const std::string& key, int built) { return !built && key.starts_with("plugin:"); }
