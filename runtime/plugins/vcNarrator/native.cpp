// VcNarrator's narrator. Vencord speaks with the browser's speechSynthesis; Phoenix has no browser,
// so this offers the same to index.tsx as native helpers:
//   voices() -> [{ name, voiceURI, lang, default }]   (as speechSynthesis.getVoices())
//   speak(text, voiceURI | null, volume 0..1, rate 0.1..10) -> true when queued
// Windows: SAPI 5 (the voices Windows' Narrator and the web's speechSynthesis use), on a thread of
// its own that owns the ISpVoice; utterances queue as speechSynthesis.speak() does. voiceURI is the
// voice's SAPI token id. Text is spoken as plain text (SPF_IS_NOT_XML), so names can't carry
// SAPI markup. Rate: the web's rate is a speed factor; SAPI's -10..10 spans 1/3x..3x, so
// round(10 * log3(rate)).
// Linux: speech-dispatcher's spd-say (what Chromium's speechSynthesis uses there), one default
// voice, started without a shell (the text is one argv entry after "--").
// Elsewhere (macOS) nothing is registered, so index.tsx sees no narrator on the platform.
// No Phoenix offsets: the helpers are portable.
#if defined(_WIN32) || defined(__linux__)
#ifdef _WIN32
#include <windows.h>
#include <sapi.h>
#pragma comment(lib, "sapi.lib")
#pragma comment(lib, "ole32.lib")
#else
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#include <cstdlib>
extern char** environ;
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

extern void vp_log(const char* fmt, ...);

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
struct Queue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<std::function<void(ISpVoice*)>> jobs;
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
        std::function<void(ISpVoice*)> job;
        {
            std::unique_lock<std::mutex> lk(q().mu);
            q().cv.wait(lk, [] { return !q().jobs.empty(); });
            job = std::move(q().jobs.front());
            q().jobs.pop_front();
        }
        try {
            job(voice);   // voice may be null: the job answers without it
        } catch (const std::exception& e) {
            vp_log("VcNarrator: %s", e.what());
        }
    }
}

void post(std::function<void(ISpVoice*)> job) {
    std::lock_guard<std::mutex> lk(q().mu);
    if (!q().started) {
        q().started = true;
        std::thread(worker).detach();
    }
    if (q().jobs.size() < 64) q().jobs.push_back(std::move(job));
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
    });
    return true;
}

#else   // Linux: speech-dispatcher

// spd-say on PATH (looked up without a shell).
bool have_spd_say() {
    static int have = -1;
    if (have < 0) {
        have = 0;
        std::string path = std::getenv("PATH") ? std::getenv("PATH") : "/usr/local/bin:/usr/bin:/bin";
        for (size_t i = 0; i <= path.size() && !have;) {
            size_t j = path.find(':', i);
            if (j == std::string::npos) j = path.size();
            std::string dir = j > i ? path.substr(i, j - i) : ".";
            have = access((dir + "/spd-say").c_str(), X_OK) == 0;
            i = j + 1;
        }
    }
    return have == 1;
}

json voices(const json&) {
    json out = json::array();
    if (!have_spd_say()) return out;
    // spd-say speaks with speech-dispatcher's default voice; its language from the locale.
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
    if (text.empty() || !have_spd_say()) return false;
    double factor = arg_num(args, 3, 1);
    // spd-say: rate and volume -100..100, 0 normal.
    int rate = factor > 0 ? std::clamp((int)std::lround(50 * std::log2(factor)), -100, 100) : 0;
    int volume = std::clamp((int)std::lround(arg_num(args, 2, 1) * 200 - 100), -100, 100);
    std::string r = std::to_string(rate), v = std::to_string(volume);
    std::vector<char*> argv = {(char*)"spd-say", (char*)"-r", r.data(), (char*)"-i", v.data(), (char*)"--", text.data(), nullptr};
    pid_t pid = 0;
    if (posix_spawnp(&pid, "spd-say", nullptr, nullptr, argv.data(), environ) != 0) return false;
    std::thread([pid] { waitpid(pid, nullptr, 0); }).detach();
    return true;
}

#endif

static NativeHelper h_voices{"VcNarrator", "voices", voices, true};
static NativeHelper h_speak{"VcNarrator", "speak", speak, true};

}   // namespace

#endif   // _WIN32 || __linux__
