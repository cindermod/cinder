#pragma once
// TypeScript and JSX of the user's own plugins into JavaScript. The translator (Sucrase, tools/build_translator.mjs) is
// JavaScript too and goes deep: it runs in an engine of its own on a thread of its own with a big stack, because nobody
// knows how much is left on the threads Cinder is called on. The engine has nothing of Cinder's in it, and ends with the
// Translator. Text in, text out. test/translate_test.cpp
// With out/gen/plugin_report.js behind that script the engine also says what a plugin needs that Cinder doesn't have, without
// running any of it (core/plugin_report.h).
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
extern "C" {
#include "quickjs.h"
}

namespace translate {

// The ending that needs it: ".ts", ".tsx" or ".jsx", else "". A .js file runs as it is.
inline std::string ending(const std::string& path) {
    const size_t dot = path.rfind('.');
    const std::string e = dot == std::string::npos ? "" : path.substr(dot);
    return e == ".ts" || e == ".tsx" || e == ".jsx" ? e : "";
}

struct Result {
    bool ok = false;
    std::string code;    // ok: the JavaScript, each line where it was. needs() and report(): their JSON
    std::string error;   // else: what is wrong
    int line = 0;        // and where, 0 when that isn't known
};

inline constexpr size_t kStack = 8u << 20, kJsStack = 4u << 20, kMemory = 256u << 20;
inline constexpr int kFileMs = 5000;

class Translator {
public:
    using StartThread = std::function<void(size_t stack, std::function<void()>)>;   // plat::start_thread
    Translator(std::string script, StartThread start) : script_(std::move(script)), start_(std::move(start)) {}
    ~Translator() {
        if (!s_) return;
        std::lock_guard<std::mutex> lk(s_->mu);
        s_->end = true;
        s_->cv.notify_all();
    }
    Translator(const Translator&) = delete;
    Translator& operator=(const Translator&) = delete;

    Result file(const std::string& source, const std::string& path) {
        if (ending(path).empty()) return {true, source, "", 0};
        return ask(kTranslate, source, ending(path));
    }
    // Only with plugin_report.js. What a file (JavaScript) uses, as JSON for report(): not ok when it can't be read, or not in time. A question of its own,
    // so that a file which is too much for it is translated and runs all the same.
    Result needs(const std::string& code) { return ask(kNeeds, code, ""); }
    Result report(const std::string& plugin) { return ask(kReport, plugin, ""); }

private:
    enum What { kTranslate, kNeeds, kReport, kWhats };
    Result ask(What what, const std::string& source, const std::string& end) {
        Result r;
        if (!s_) {
            s_ = std::make_shared<Shared>();
            start_(kStack, [s = s_, script = script_] { work(*s, script); });
        }
        std::unique_lock<std::mutex> lk(s_->mu);
        if (s_->end) { r.error = "Cinder's translator has stopped"; return r; }
        s_->source = source;
        s_->ending = end;
        s_->what = what;
        s_->state = Shared::Asked;
        s_->cv.notify_all();
        // (longer than the engine gives a file: a thread that never started or hangs outside of it)
        if (!s_->cv.wait_for(lk, std::chrono::milliseconds(3 * kFileMs), [&] { return s_->state == Shared::Answered; })) {
            s_->end = true;
            r.error = "Cinder's translator doesn't answer";
            return r;
        }
        s_->state = Shared::Idle;
        return std::move(s_->result);
    }

    struct Shared {   // the thread has it too, so a Translator can go while a file is being read
        std::mutex mu;
        std::condition_variable cv;
        enum { Idle, Asked, Answered } state = Idle;
        bool end = false;
        std::string source, ending;
        What what = kTranslate;
        Result result;
    };
    using Clock = std::chrono::steady_clock;

    static void work(Shared& s, const std::string& script) {
        Clock::time_point until;
        JSRuntime* rt = JS_NewRuntime();
        JSContext* ctx = nullptr;
        JSValue fn[kWhats] = {JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED};
        if (rt) {
            JS_SetMemoryLimit(rt, kMemory);
            JS_SetMaxStackSize(rt, kJsStack);
            JS_SetInterruptHandler(rt, [](JSContext*, void* p) { return (int)(Clock::now() > *(Clock::time_point*)p); }, &until);
            ctx = JS_NewContext(rt);
        }
        if (ctx) {
            until = Clock::now() + std::chrono::milliseconds(kFileMs);
            JSValue v = JS_Eval(ctx, script.c_str(), script.size(), "translator.js", JS_EVAL_TYPE_GLOBAL);
            if (JS_IsException(v)) JS_FreeValue(ctx, JS_GetException(ctx));
            JS_FreeValue(ctx, v);
            JSValue global = JS_GetGlobalObject(ctx);
            const char* names[kWhats] = {"translate", "needs", "report"};
            for (int i = 0; i < kWhats; i++) fn[i] = JS_GetPropertyStr(ctx, global, names[i]);
            JS_FreeValue(ctx, global);
        }
        for (std::unique_lock<std::mutex> lk(s.mu);;) {
            s.cv.wait(lk, [&] { return s.end || s.state == Shared::Asked; });
            if (s.end) break;
            const std::string source = std::move(s.source), end = s.ending;
            const What what = s.what;
            lk.unlock();
            until = Clock::now() + std::chrono::milliseconds(kFileMs);
            Result r = one(ctx, fn[what], what, source, end);
            lk.lock();
            s.result = std::move(r);
            s.state = Shared::Answered;
            s.cv.notify_all();
        }
        if (ctx) {
            for (JSValue f : fn) JS_FreeValue(ctx, f);
            JS_FreeContext(ctx);
        }
        if (rt) JS_FreeRuntime(rt);
    }

    static Result one(JSContext* ctx, JSValueConst fn, What what, const std::string& source, const std::string& end) {
        Result r;
        r.error = "Cinder's translator could not start";
        if (!ctx || !JS_IsFunction(ctx, fn)) return r;
        JSValue args[] = {JS_NewStringLen(ctx, source.data(), source.size()), JS_NewStringLen(ctx, end.data(), end.size())};
        JSValue v = JS_Call(ctx, fn, JS_UNDEFINED, what == kTranslate ? 2 : 1, args);
        size_t n = 0;
        const char* text = JS_IsString(v) ? JS_ToCStringLen(ctx, &n, v) : nullptr;
        // An exception that the script can't catch: the time or the memory is used up.
        if (!text) { JS_FreeValue(ctx, JS_GetException(ctx)); r.error = "it is too big to translate"; }
        else if (what != kTranslate) { r.ok = n > 0; r.error.clear(); r.code.assign(text, n); }
        else if (n && text[0] == '=') { r.ok = true; r.error.clear(); r.code.assign(text + 1, n - 1); }
        else {
            const std::string said(text, n);
            const size_t colon = said.find(':');
            r.line = atoi(said.c_str());
            r.error = colon == std::string::npos ? said : said.substr(colon + 1);
        }
        if (text) JS_FreeCString(ctx, text);
        JS_FreeValue(ctx, v);
        JS_FreeValue(ctx, args[0]);
        JS_FreeValue(ctx, args[1]);
        return r;
    }

    std::string script_;
    StartThread start_;
    std::shared_ptr<Shared> s_;
};

}  // namespace translate
