// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// VcNarrator's narrator. Vencord speaks with the browser's speechSynthesis; Phoenix has no browser,
// so this offers the same to index.tsx as native helpers:
//   voices() -> [{ name, voiceURI, lang, default }]   (as speechSynthesis.getVoices())
//   speak(text, voiceURI | null, volume 0..1, rate 0.1..10) -> true when queued
// Windows: SAPI 5 (the voices Windows' Narrator and the web's speechSynthesis use), on a thread of
// its own that owns the ISpVoice; utterances queue as speechSynthesis.speak() does. voiceURI is the
// voice's SAPI token id. Text is spoken as plain text (SPF_IS_NOT_XML), so names can't carry
// SAPI markup. Rate: the web's rate is a speed factor; SAPI's -10..10 spans 1/3x..3x, so
// round(10 * log3(rate)).
// Linux: speech-dispatcher (what Chromium's speechSynthesis uses there) over its SSIP socket on a
// thread of its own, one default voice; spd-say (no shell, the text one argv entry after "--") when
// the socket can't be reached.
// Elsewhere (macOS) nothing is registered, so index.tsx sees no narrator on the platform.
// No Phoenix offsets: the helpers are portable.
#if defined(_WIN32) || defined(__linux__)
#ifdef _WIN32
#include <windows.h>
#include <sapi.h>
#pragma comment(lib, "sapi.lib")
#pragma comment(lib, "ole32.lib")
#else
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include "platform/linux/os.h"
#endif
#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "json.hpp"
#include "core/plugins.h"

#include "core/log.h"
#include "core/log_clean.h"

namespace {

using json = nlohmann::json;

double arg_num(const json& args, size_t i, double def) {
    return args.size() > i && args[i].is_number() ? args[i].get<double>() : def;
}
std::string arg_str(const json& args, size_t i) {
    return args.size() > i && args[i].is_string() ? args[i].get<std::string>() : std::string();
}

#ifdef _WIN32

std::wstring widen(const std::string& s) {
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
    return w;
}
std::string narrow(const wchar_t* w) {
    if (!w || !*w) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
    std::string s(n > 0 ? n - 1 : 0, '\0');
    if (n > 1) WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
    return s;
}

// A voice token's "Language" attribute is hex LCIDs ("409" or "409;9"): the first as a BCP 47 tag.
std::string lang_tag(const wchar_t* attr) {
    LCID lcid = (LCID)wcstoul(attr, nullptr, 16);
    wchar_t name[LOCALE_NAME_MAX_LENGTH] = {};
    if (!lcid || !LCIDToLocaleName(lcid, name, LOCALE_NAME_MAX_LENGTH, 0)) return {};
    return narrow(name);
}

// The narrator thread: COM and the ISpVoice live there; requests run there in order. Its queue is
// never freed: the detached thread still waits on the condition variable at exit (see deferred.cpp).
struct Job {
    std::function<void(ISpVoice*)> run;
    bool speech = false;   // an utterance: stop() drops it before it reaches SAPI
};
struct Queue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<Job> jobs;
    bool started = false;
};
Queue& q() {
    static Queue* s = new Queue;
    return *s;
}
std::wstring g_voice_id;          // the voice set on the ISpVoice ("" = SAPI's default); narrator thread only
long g_volume = -1, g_rate = 99;  // what was last set; narrator thread only

void worker() {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    ISpVoice* voice = nullptr;
    if (SUCCEEDED(hr) || hr == RPC_E_CHANGED_MODE)
        hr = CoCreateInstance(CLSID_SpVoice, nullptr, CLSCTX_ALL, IID_ISpVoice, (void**)&voice);
    if (!voice) vp_log("VcNarrator: no speech engine (SAPI: %#lx), nothing will be said", (unsigned long)hr);
    for (;;) {
        Job job;
        {
            std::unique_lock<std::mutex> lk(q().mu);
            q().cv.wait(lk, [] { return !q().jobs.empty(); });
            job = std::move(q().jobs.front());
            q().jobs.pop_front();
        }
        try {
            job.run(voice);   // voice may be null: the job answers without it
        } catch (const std::exception& e) {
            vp_log("VcNarrator: %s", cinder_error_kind(e).c_str());
        }
    }
}

void post(std::function<void(ISpVoice*)> run, bool speech = false) {
    std::lock_guard<std::mutex> lk(q().mu);
    if (!q().started) {
        q().started = true;
        std::thread(worker).detach();
    }
    if (q().jobs.size() < 64) q().jobs.push_back({std::move(run), speech});
    q().cv.notify_one();
}

json list_voices_now() {
    json out = json::array();
    ISpObjectTokenCategory* cat = nullptr;
    if (FAILED(CoCreateInstance(CLSID_SpObjectTokenCategory, nullptr, CLSCTX_ALL, IID_ISpObjectTokenCategory, (void**)&cat)) || !cat)
        return out;
    WCHAR* def = nullptr;
    IEnumSpObjectTokens* en = nullptr;
    if (SUCCEEDED(cat->SetId(SPCAT_VOICES, FALSE))) {
        cat->GetDefaultTokenId(&def);
        cat->EnumTokens(nullptr, nullptr, &en);
    }
    if (en) {
        ISpObjectToken* tok = nullptr;
        while (en->Next(1, &tok, nullptr) == S_OK && tok) {
            WCHAR* id = nullptr;
            WCHAR* name = nullptr;
            tok->GetId(&id);
            tok->GetStringValue(nullptr, &name);   // the token's default value is its display name
            std::string lang;
            ISpDataKey* attrs = nullptr;
            if (SUCCEEDED(tok->OpenKey(L"Attributes", &attrs)) && attrs) {
                WCHAR* l = nullptr;
                if (SUCCEEDED(attrs->GetStringValue(L"Language", &l)) && l) lang = lang_tag(l);
                CoTaskMemFree(l);
                attrs->Release();
            }
            if (id)
                out.push_back({{"name", narrow(name && *name ? name : id)}, {"voiceURI", narrow(id)}, {"lang", lang},
                               {"default", def != nullptr && _wcsicmp(def, id) == 0}});
            CoTaskMemFree(id);
            CoTaskMemFree(name);
            tok->Release();
            tok = nullptr;
        }
        en->Release();
    }
    CoTaskMemFree(def);
    cat->Release();
    return out;
}

void set_voice(ISpVoice* v, const std::wstring& id) {
    if (id == g_voice_id) return;
    if (id.empty()) {
        if (SUCCEEDED(v->SetVoice(nullptr))) g_voice_id.clear();
        return;
    }
    ISpObjectToken* tok = nullptr;
    if (FAILED(CoCreateInstance(CLSID_SpObjectToken, nullptr, CLSCTX_ALL, IID_ISpObjectToken, (void**)&tok)) || !tok) return;
    if (SUCCEEDED(tok->SetId(nullptr, id.c_str(), FALSE)) && SUCCEEDED(v->SetVoice(tok))) g_voice_id = id;
    else vp_log("VcNarrator: voice %s not found, keeping the current one", narrow(id.c_str()).c_str());
    tok->Release();
}

json voices(const json&) {
    // Asked from the settings page and at start: wait for the narrator thread, briefly.
    auto result = std::make_shared<json>(json::array());
    auto done = std::make_shared<bool>(false);
    auto mu = std::make_shared<std::mutex>();
    auto cv = std::make_shared<std::condition_variable>();
    post([=](ISpVoice*) {
        json list = list_voices_now();
        std::lock_guard<std::mutex> lk(*mu);
        *result = std::move(list);
        *done = true;
        cv->notify_one();
    });
    std::unique_lock<std::mutex> lk(*mu);
    cv->wait_for(lk, std::chrono::seconds(3), [&] { return *done; });
    return *result;
}

json speak(const json& args) {
    std::wstring text = widen(arg_str(args, 0));
    if (text.empty()) return false;
    std::wstring id = widen(arg_str(args, 1));
    long volume = std::clamp((long)std::lround(arg_num(args, 2, 1) * 100), 0L, 100L);
    double factor = arg_num(args, 3, 1);
    long rate = factor > 0 ? std::clamp((long)std::lround(10 * std::log(factor) / std::log(3.0)), -10L, 10L) : 0;
    post([=](ISpVoice* v) {
        if (!v) return;
        set_voice(v, id);
        if (volume != g_volume && SUCCEEDED(v->SetVolume((USHORT)volume))) g_volume = volume;
        if (rate != g_rate && SUCCEEDED(v->SetRate(rate))) g_rate = rate;
        HRESULT hr = v->Speak(text.c_str(), SPF_ASYNC | SPF_IS_NOT_XML, nullptr);
        if (FAILED(hr)) vp_log("VcNarrator: Speak failed (%#lx)", (unsigned long)hr);
    }, true);
    return true;
}

// The plugin stopped: utterances still queued here are dropped, and SAPI drops what it is saying
// and what it has queued. Never started: nothing was said, so SAPI isn't started just for this.
// The purge goes past the 64 cap (the queue is full exactly when SAPI is behind). A voices() job
// stays: its caller is waiting for the answer.
json stop(const json&) {
    std::lock_guard<std::mutex> lk(q().mu);
    if (!q().started) return true;
    auto& jobs = q().jobs;
    jobs.erase(std::remove_if(jobs.begin(), jobs.end(), [](const Job& j) { return j.speech; }), jobs.end());
    jobs.push_back({[](ISpVoice* v) { if (v) v->Speak(nullptr, SPF_PURGEBEFORESPEAK, nullptr); }, false});
    q().cv.notify_one();
    return true;
}

#else   // Linux: speech-dispatcher

// speech-dispatcher (what Chromium's speechSynthesis uses on Linux), over its SSIP socket: one
// connection on the narrator thread, kept open, so an announcement costs a few lines on a socket
// instead of a process, at "message" priority so announcements queue instead of cancelling each
// other.
// No socket: speechd (SPEECHD_CMD, else speech-dispatcher) is started once with the arguments
// libspeechd's autospawn passes (spawn_server: --spawn --communication-method unix_socket
// --socket-path PATH). With --spawn, speechd doesn't bind PATH: it only checks it against its own
// config and listens where that says (default: $XDG_RUNTIME_DIR/speech-dispatcher/speechd.sock,
// whose folder it always creates). The socket is then tried again for a few seconds; a speechd
// that took the connection but didn't answer is not spawned over. Still none: that message goes
// through spd-say (some distros set speechd up differently), and the socket is tried again on the
// next one.
// A kept connection that fails gets one fresh one (speechd restarted). speechd reached but refusing
// or not answering (2 s): the message is dropped (spd-say would wait on the same speechd), logged
// once. Once speechd has accepted SPEAK the text is never sent again: if the connection drops
// after that, the announcement may be lost (we can't tell whether speechd queued it), and a missed
// announcement beats one said twice.
// stop() drops the queue and sends CANCEL SELF. The JS thread only queues: a stalled speechd fills
// the queue (64), and what does not fit is dropped and logged once.
constexpr size_t kMaxQueue = 64;
constexpr int kTimeoutMs = 2000;

// A program on PATH (looked up without a shell).
bool have(const char* prog) {
    std::string path = std::getenv("PATH") ? std::getenv("PATH") : "/usr/local/bin:/usr/bin:/bin";
    for (size_t i = 0; i <= path.size();) {
        size_t j = path.find(':', i);
        if (j == std::string::npos) j = path.size();
        std::string dir = j > i ? path.substr(i, j - i) : ".";
        if (access((dir + "/" + prog).c_str(), X_OK) == 0) return true;
        i = j + 1;
    }
    return false;
}
// Looked up once (a static's first use is thread-safe: the JS and narrator threads both ask).
bool have_spd_say() { static const bool h = have("spd-say"); return h; }
// speech-dispatcher itself: SPEECHD_CMD (libspeechd's own variable: a path) or the one on PATH.
const char* speechd_cmd() {
    const char* c = std::getenv("SPEECHD_CMD");
    return c && *c ? c : "speech-dispatcher";
}
bool have_speechd() {
    static const bool h = std::strchr(speechd_cmd(), '/') ? access(speechd_cmd(), X_OK) == 0 : have(speechd_cmd());
    return h;
}

// The SSIP socket: SPEECHD_ADDRESS "unix_socket:PATH" (speechd's own variable), else
// $XDG_RUNTIME_DIR/speech-dispatcher/speechd.sock. "" when speechd is not reached over a unix
// socket here (an inet_socket address: spd-say handles that).
std::string socket_path() {
    if (const char* a = std::getenv("SPEECHD_ADDRESS"); a && *a) {
        std::string s = a;
        if (s.rfind("unix_socket:", 0) == 0 && s.size() > 12) return s.substr(12);
        if (s != "unix_socket") return "";
    }
    const char* run = std::getenv("XDG_RUNTIME_DIR");
    return run && *run ? std::string(run) + "/speech-dispatcher/speechd.sock" : "";
}

struct Job { std::string text; int rate, volume; bool cancel = false; };
struct Queue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<Job> jobs;
    bool started = false, dropped_logged = false;
};
Queue& q() {   // never freed: the detached thread still waits on it at exit (see deferred.cpp)
    static Queue* s = new Queue;
    return *s;
}

// The narrator thread's connection.
int g_fd = -1;
bool g_spawned = false, g_reached = false;   // g_reached: the last connect() got speechd
bool g_spd_say_logged = false, g_failed_logged = false;
int g_rate = 999, g_volume = 999;   // what the connection was last set to
std::string g_in;                   // reply bytes read past the last line

void disconnect() {
    if (g_fd >= 0) close(g_fd);
    g_fd = -1;
    g_in.clear();
    g_rate = g_volume = 999;
}

bool send_all(const std::string& s) {
    for (size_t done = 0; done < s.size();) {
        ssize_t n = send(g_fd, s.data() + done, s.size() - done, MSG_NOSIGNAL);
        if (n <= 0) return false;
        done += (size_t)n;
    }
    return true;
}

// One SSIP reply: lines "NNN-..." then "NNN text"; the code of the last, or -1.
int reply() {
    for (;;) {
        size_t nl;
        while ((nl = g_in.find('\n')) != std::string::npos) {
            std::string line = g_in.substr(0, nl);
            g_in.erase(0, nl + 1);
            if (line.size() >= 4 && line[3] == ' ') return std::atoi(line.substr(0, 3).c_str());
            if (line.size() < 4 || line[3] != '-') return -1;
        }
        if (g_in.size() > 4096) return -1;
        char buf[512];
        ssize_t n = recv(g_fd, buf, sizeof buf, 0);
        if (n <= 0) return -1;
        g_in.append(buf, (size_t)n);
    }
}

bool command(const std::string& line, int want_class = 2) {
    return send_all(line + "\r\n") && reply() / 100 == want_class;
}

bool try_connect(const std::string& path) {
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return false;
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    if (path.size() >= sizeof a.sun_path) { close(fd); return false; }
    memcpy(a.sun_path, path.c_str(), path.size() + 1);
    g_reached = connect(fd, (sockaddr*)&a, sizeof a) == 0;
    if (!g_reached) { close(fd); return false; }
    timeval t{kTimeoutMs / 1000, (kTimeoutMs % 1000) * 1000};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &t, sizeof t);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &t, sizeof t);
    g_fd = fd;
    // "message" priority: announcements queue behind each other, where speechd's default "text"
    // would cancel the one being spoken (three joins at once: only the last heard).
    if (command("SET SELF CLIENT_NAME user:cinder:vcnarrator") && command("SET SELF PRIORITY message")) return true;
    disconnect();
    return false;
}

bool ensure_connected() {
    g_reached = false;
    if (g_fd >= 0) return true;
    std::string path = socket_path();
    if (path.empty() || path.size() >= sizeof(sockaddr_un::sun_path)) return false;   // spd-say then
    if (try_connect(path)) return true;
    // speechd is there but didn't answer: starting another one won't help (and would cost seconds).
    if (g_reached || g_spawned || !have_speechd()) return false;
    g_spawned = true;   // once per run, as spd-say's autospawn
    // As libspeechd's autospawn: the path is only checked against speechd's config (see the top).
    const char* argv[] = {speechd_cmd(), "--spawn", "--communication-method", "unix_socket", "--socket-path", path.c_str(), nullptr};
    if (!os_spawn(argv)) return false;
    for (int i = 0; i < 30; i++) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        if (try_connect(path)) return true;
        if (g_reached) return false;   // it answered the connect but not the client name
    }
    return false;
}

// The text as SSIP data: CRLF lines, a line starting with "." gets another (the end is a lone ".").
std::string ssip_data(const std::string& text) {
    std::string out;
    size_t i = 0;
    while (i <= text.size()) {
        size_t j = text.find('\n', i);
        if (j == std::string::npos) j = text.size();
        std::string line = text.substr(i, j - i);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty() && line[0] == '.') out += '.';
        out += line + "\r\n";
        i = j + 1;
    }
    return out + ".\r\n";
}

// SENT: SPEAK was accepted, so speechd has (or may have) the text even if what followed failed.
enum Once { DONE, BEFORE, SENT };
Once speak_once(const Job& j) {
    bool ready = (j.rate == g_rate || command("SET SELF RATE " + std::to_string(j.rate))) &&
                 (j.volume == g_volume || command("SET SELF VOLUME " + std::to_string(j.volume))) &&
                 command("SPEAK", 2);
    if (ready && send_all(ssip_data(j.text)) && reply() / 100 == 2) {
        g_rate = j.rate;
        g_volume = j.volume;
        return DONE;
    }
    disconnect();
    return ready ? SENT : BEFORE;
}

enum Result { SPOKEN, UNREACHABLE, FAILED };
Result connect_result() { return g_reached ? FAILED : UNREACHABLE; }

Result speak_ssip(const Job& j) {
    bool kept = g_fd >= 0;   // a kept connection may be stale (speechd restarted): one fresh try
    if (!ensure_connected()) return connect_result();
    Once r = speak_once(j);
    if (r == DONE) return SPOKEN;
    // Only a failure before speechd took the text is tried again: after, it might say it twice.
    // So a drop after SPEAK was accepted loses this one announcement (the trade-off above).
    if (r == SENT || !kept) return FAILED;
    if (!ensure_connected()) return connect_result();
    return speak_once(j) == DONE ? SPOKEN : FAILED;
}

void speak_spd_say(const Job& j) {
    if (!have_spd_say()) return;
    std::string r = std::to_string(j.rate), v = std::to_string(j.volume);
    const char* argv[] = {"spd-say", "-r", r.c_str(), "-i", v.c_str(), "--", j.text.c_str(), nullptr};
    os_spawn(argv);
}

void worker() {
    for (;;) {
        Job j;
        {
            std::unique_lock<std::mutex> lk(q().mu);
            q().cv.wait(lk, [] { return !q().jobs.empty(); });
            j = std::move(q().jobs.front());
            q().jobs.pop_front();
        }
        if (j.cancel) {   // stop(): what speechd is saying or has queued from us goes too
            if (g_fd >= 0 && !command("CANCEL SELF")) disconnect();
            continue;
        }
        Result r = speak_ssip(j);
        if (r == UNREACHABLE) {
            if (!g_spd_say_logged) {
                g_spd_say_logged = true;
                vp_log("VcNarrator: speech-dispatcher's socket not reachable, using spd-say");
            }
            speak_spd_say(j);
        } else if (r == FAILED && !g_failed_logged) {
            g_failed_logged = true;
            vp_log("VcNarrator: speech-dispatcher refused or did not answer, dropping that announcement");
        }
    }
}

bool post(Job j) {
    std::lock_guard<std::mutex> lk(q().mu);
    if (!q().started) {
        q().started = true;
        std::thread(worker).detach();
    }
    if (q().jobs.size() >= kMaxQueue) {
        if (!q().dropped_logged) {
            q().dropped_logged = true;
            vp_log("VcNarrator: speech-dispatcher is not keeping up, dropping announcements");
        }
        return false;
    }
    q().jobs.push_back(std::move(j));
    q().cv.notify_one();
    return true;
}

// The socket is checked each time: speechd may start or stop while Discord runs.
bool have_speech() { return have_spd_say() || have_speechd() || access(socket_path().c_str(), F_OK) == 0; }

json voices(const json&) {
    json out = json::array();
    if (!have_speech()) return out;
    // speech-dispatcher's default voice; its language from the locale.
    std::string lang;
    if (const char* l = std::getenv("LANG")) {
        lang = l;
        lang = lang.substr(0, lang.find('.'));
        std::replace(lang.begin(), lang.end(), '_', '-');
        if (lang == "C" || lang == "POSIX") lang = "en";
    }
    out.push_back({{"name", "speech-dispatcher"}, {"voiceURI", "spd-say"}, {"lang", lang.empty() ? "en" : lang}, {"default", true}});
    return out;
}

json speak(const json& args) {
    std::string text = arg_str(args, 0);
    if (text.empty() || !have_speech()) return false;
    double factor = arg_num(args, 3, 1);
    // SSIP and spd-say: rate and volume -100..100, 0 normal.
    // log3, as the Windows path and Chromium's tts: 3x is the fastest, 1/3 the slowest.
    int rate = factor > 0 ? std::clamp((int)std::lround(100 * std::log(factor) / std::log(3.0)), -100, 100) : 0;
    int volume = std::clamp((int)std::lround(arg_num(args, 2, 1) * 200 - 100), -100, 100);
    return post({std::move(text), rate, volume});
}

// The plugin stopped: announcements still queued are dropped, and speechd cancels ours.
json stop(const json&) {
    std::lock_guard<std::mutex> lk(q().mu);
    q().jobs.clear();
    if (!q().started) return true;
    Job c{};
    c.cancel = true;
    q().jobs.push_back(std::move(c));
    q().cv.notify_one();
    return true;
}

#endif

static NativeHelper h_voices{"VcNarrator", "voices", voices, true};
static NativeHelper h_speak{"VcNarrator", "speak", speak, true};
static NativeHelper h_stop{"VcNarrator", "stop", stop, true};

}   // namespace

#endif   // _WIN32 || __linux__
