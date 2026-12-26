#pragma once
// A big gateway event handed to JS in slices (core/js.cpp cinder_js_gateway_event), apart from
// QuickJS so test/flux_slices_test.cpp and test/qjs_smoke.cpp run it.
//
// READY is megabytes (12 MB for an account in 99 servers): one JSON.parse of it holds the JS lock for
// over 100 ms, and the stores and the plugins' READY handlers longer still. A gateway rewrite waiting
// for the lock meanwhile gives up (js_lock.h: after 100 ms, on Linux 450) and Phoenix gets the frame unchanged. So the JS thread
// hands such an event over in slices of about kFluxSliceBytes each, every one a call into JS of its
// own (a JsScope), and between two of them a thread waiting for the lock goes first:
//   __cinder.fluxBegin(type)
//   __cinder.fluxPiece(op, key, text)   the frame, cut by JsonSlicer: cinder.js puts it back together
//   __cinder.fluxStep()                 again while it returns "more": the stores, then each handler
// No JS is on the JS thread's stack between two calls, so what another thread runs meanwhile finds
// cinder.js between two steps of its own, never in the middle of one.
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <initializer_list>
#include <string>
#include <vector>

constexpr size_t kFluxSliceBytes = 64 * 1024;         // about 0.6 ms of JSON.parse in QuickJS
constexpr size_t kFluxSlicedFrameBytes = 256 * 1024;  // a frame this big or bigger goes in slices

// One piece of a JSON text cut by JsonSlicer, in the order cinder.js rebuilds the value:
//   Members  text[pos, pos+len) is members of the open object ("a":1,"b":[2]): parse it as {...}
//   Items    elements of the open array (1,{"x":2}): parse it as [...]
//   Open     an object or array opens, as the member key (a JSON string token, quotes included) of
//            the open object, or as the next element of the open array (no key); the outermost has none
//   Close    the open one is complete
struct JsonPiece {
    enum Op : uint8_t { Members = 0, Items = 1, OpenObject = 2, OpenArray = 3, Close = 4 };
    Op op = Members;
    size_t key_pos = 0, key_len = 0;
    size_t pos = 0, len = 0;
};

// Cuts a JSON object into pieces of about `slice` bytes, scanning only as far as the next piece each
// time (next()), so the scan is sliced too. A run of members or elements is cut once it reaches
// `slice`; a member or element bigger than that is opened and cut the same way inside. Only a single
// string or number can make a piece bigger. It checks structure, not every token: a piece that is
// not valid JSON fails in JSON.parse, as the whole frame would.
class JsonSlicer {
public:
    JsonSlicer(const char* s, size_t n, size_t slice) : s_(s), n_(n), slice_(slice ? slice : 1) {}

    // The next piece (true), or false at the end of the text or on an error (failed()).
    bool next(JsonPiece& out) {
        if (failed_ || done_) return false;
        if (!started_) {
            started_ = true;
            ws();
            if (p_ >= n_ || (s_[p_] != '{' && s_[p_] != '[')) return fail();
            out = {s_[p_] == '{' ? JsonPiece::OpenObject : JsonPiece::OpenArray, 0, 0, p_, 1};
            stack_.push_back({s_[p_] == '{'});
            p_++;
            return true;
        }
        for (;;) {
            Level& lv = stack_.back();
            ws();
            if (p_ >= n_) return fail();
            char c = s_[p_];
            if (c == (lv.object ? '}' : ']')) {
                if (lv.run_pos != npos) return flush(out);
                p_++;
                stack_.pop_back();
                out = {JsonPiece::Close, 0, 0, p_ - 1, 1};
                if (stack_.empty()) {
                    ws();
                    if (p_ != n_) return fail();   // something after the value
                    done_ = true;
                }
                return true;
            }
            if (!lv.first) {
                if (c != ',') return fail();
                p_++;
                ws();
            }
            size_t m = p_, kp = 0, kl = 0;
            if (lv.object) {
                if (p_ >= n_ || s_[p_] != '"') return fail();
                kp = p_;
                if (!skip_string()) return fail();
                kl = p_ - kp;
                ws();
                if (p_ >= n_ || s_[p_] != ':') return fail();
                p_++;
                ws();
            }
            if (p_ >= n_) return fail();
            size_t v = p_;
            if (s_[v] == '{' || s_[v] == '[') {
                size_t end = container_end(v, slice_);
                if (end == npos && failed_) return false;
                if (end == npos) {   // too big for one piece: open it
                    if (lv.run_pos != npos) {   // the run before it first; then this member again
                        p_ = m;
                        lv.first = true;
                        return flush(out);
                    }
                    lv.first = false;
                    out = {s_[v] == '{' ? JsonPiece::OpenObject : JsonPiece::OpenArray, kp, kl, v, 1};
                    stack_.push_back({s_[v] == '{'});
                    p_ = v + 1;
                    return true;
                }
                p_ = end;
            } else if (s_[v] == '"') {
                if (!skip_string()) return fail();
            } else {
                while (p_ < n_ && s_[p_] != ',' && s_[p_] != '}' && s_[p_] != ']' && !is_ws(s_[p_])) p_++;
                if (p_ == v) return fail();
            }
            lv.first = false;
            if (lv.run_pos == npos) lv.run_pos = m;
            lv.run_end = p_;
            if (lv.run_end - lv.run_pos >= slice_) return flush(out);
        }
    }

    bool failed() const { return failed_; }

private:
    static constexpr size_t npos = (size_t)-1;
    struct Level {
        bool object;
        bool first = true;   // no comma before the next member
        size_t run_pos = npos, run_end = 0;
    };

    static bool is_ws(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; }
    void ws() { while (p_ < n_ && is_ws(s_[p_])) p_++; }
    bool fail() { failed_ = true; return false; }

    bool flush(JsonPiece& out) {
        Level& lv = stack_.back();
        out = {lv.object ? JsonPiece::Members : JsonPiece::Items, 0, 0, lv.run_pos, lv.run_end - lv.run_pos};
        lv.run_pos = npos;
        return true;
    }

    // s_[p_] is '"': past the closing quote. False if it never closes.
    bool skip_string() {
        size_t q = p_ + 1;
        for (;;) {
            const void* f = q < n_ ? memchr(s_ + q, '"', n_ - q) : nullptr;
            if (!f) return false;
            size_t e = (const char*)f - s_;
            size_t bs = 0;
            while (e - bs > p_ + 1 && s_[e - bs - 1] == '\\') bs++;
            if (bs % 2 == 0) { p_ = e + 1; return true; }
            q = e + 1;
        }
    }

    // The end (one past the closing bracket) of the object or array at v, if it ends within limit
    // bytes; npos if not (or on an error: failed_).
    size_t container_end(size_t v, size_t limit) {
        size_t depth = 0, lim = n_ - v > limit ? v + limit : n_;
        size_t save = p_;
        for (size_t i = v; i < lim; i++) {
            char c = s_[i];
            if (c == '"') {
                p_ = i;
                if (!skip_string()) { p_ = save; fail(); return npos; }   // it never closes
                i = p_ - 1;
            } else if (c == '{' || c == '[') {
                depth++;
            } else if (c == '}' || c == ']') {
                if (--depth == 0) { p_ = save; return i + 1; }
            }
        }
        p_ = save;
        if (lim == n_) fail();   // the text ends inside it
        return npos;
    }

    const char* s_;
    size_t n_, slice_, p_ = 0;
    bool started_ = false, done_ = false, failed_ = false;
    std::vector<Level> stack_;
};

// The JS thread's side of a sliced event: fluxBegin, a fluxPiece per piece, fluxStep until it is done.
// call(fn, {args}) makes one call into __cinder and returns its result as a string (core/js.cpp:
// call_cinder under a JsScope of its own); between() runs before each call after the first (core/js.cpp:
// lets a waiting thread take the JS lock). False: the text did not cut (not a JSON object or array, or
// broken): cinder.js has dropped what it had (fluxAbort) and nothing was handed on; the caller
// hands the frame over whole, which reports it.
template <class Call, class Between>
bool flux_in_slices(const std::string& type, const std::string& text, Call&& call, Between&& between) {
    JsonSlicer sl(text.data(), text.size(), kFluxSliceBytes);
    call("fluxBegin", {type});
    JsonPiece p;
    std::string body;
    while (sl.next(p)) {
        between();
        std::string key = p.key_len ? text.substr(p.key_pos, p.key_len) : std::string();
        body.clear();
        if (p.op == JsonPiece::Members || p.op == JsonPiece::Items) {
            body.reserve(p.len + 2);
            body += p.op == JsonPiece::Members ? '{' : '[';
            body.append(text, p.pos, p.len);
            body += p.op == JsonPiece::Members ? '}' : ']';
        }
        call("fluxPiece", {std::to_string((int)p.op), key, body});
    }
    if (sl.failed()) {
        call("fluxAbort", {});
        return false;
    }
    do between();
    while (call("fluxStep", {}) == "more");
    return true;
}
