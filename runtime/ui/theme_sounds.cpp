// A theme's sounds: see theme_sounds.h.
//
// Phoenix plays every sound on one thread, which ends in two functions of its own (phxpatch._voice_sounds, both in the map):
//   voice_sound_play (0x9b7d674 on 2.0.102170)  once. It gets the sound's name ("sounds/message1.mp3", or none for a sound
//       that isn't one of the app's files, such as a soundboard's), its label for the log, its bytes and its volume.
//   voice_sound_loop (0x9b7bafc)  the call ring, again and again. It gets the name without folder and ending, and its bytes.
// Both hand name and bytes to the voice engine. What was chosen, whether it plays at all and how loud was decided before. The
// hooks put a theme's bytes there, and never under Discord's name: the engine keeps a sound by its name, and where it runs in
// a process of its own it gets only the name of a sound it has itself. So the theme's would stay after the theme is off, or
// not come at all. Played once they have no name, as a soundboard's; the ring gets a name of ours for each file.
#include "ui/theme_sounds.h"
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string_view>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/symbols.h"
#include "ui/theme_assets.h"
#include "ui/themes.h"

namespace {

using namespace theme_assets;
// Discord's files that a theme's sounds stand for, and how loud each is (theme_assets::level, of 2.0.102170): a theme's is
// turned down to the one it replaces.
constexpr struct Own { std::string_view name; Sound sound; Level level; } kOwn[] = {
    {"asmr_message1", MESSAGE, {0.229, 0.067, 0.05}}, {"bit_message1", MESSAGE, {0.416, 0.082, 0.061}},
    {"bop_message1", MESSAGE, {0.393, 0.141, 0.07}}, {"ducky_message1", MESSAGE, {0.394, 0.229, 0.131}},
    {"halloween_message1", MESSAGE, {0.361, 0.165, 0.103}}, {"lofi_message1", MESSAGE, {0.393, 0.154, 0.115}},
    {"mention2", MESSAGE, {0.501, 0.26, 0.138}}, {"mention3", MESSAGE, {0.501, 0.197, 0.136}},
    {"message1", MESSAGE, {0.501, 0.232, 0.134}}, {"message2", MESSAGE, {0.501, 0.308, 0.18}},
    {"message3", MESSAGE, {0.501, 0.189, 0.118}}, {"call_ringing", RING, {0.501, 0.254, 0.186}},
    {"halloween_call_ringing", RING, {0.504, 0.212, 0.172}}, {"winter_call_ringing", RING, {0.975, 0.435, 0.38}},
    {"halloween_user_join", JOIN, {0.526, 0.241, 0.161}}, {"user_join", JOIN, {0.501, 0.328, 0.214}},
    {"winter_user_join", JOIN, {0.374, 0.159, 0.108}}, {"disconnect", LEAVE, {0.501, 0.213, 0.167}},
    {"halloween_disconnect", LEAVE, {0.477, 0.191, 0.16}}, {"halloween_user_leave", LEAVE, {0.636, 0.262, 0.17}},
    {"user_leave", LEAVE, {0.501, 0.268, 0.192}}, {"winter_disconnect", LEAVE, {0.44, 0.192, 0.157}},
    {"winter_user_leave", LEAVE, {0.489, 0.22, 0.146}}, {"halloween_mute", MUTE, {0.628, 0.239, 0.155}},
    {"mute", MUTE, {0.501, 0.298, 0.184}}, {"winter_mute", MUTE, {0.517, 0.226, 0.149}},
    {"halloween_unmute", UNMUTE, {0.549, 0.234, 0.159}}, {"unmute", UNMUTE, {0.501, 0.32, 0.209}},
    {"winter_unmute", UNMUTE, {0.535, 0.239, 0.159}}, {"deafen", DEAFEN, {0.5, 0.244, 0.172}},
    {"halloween_deafen", DEAFEN, {0.339, 0.209, 0.139}}, {"winter_deafen", DEAFEN, {0.358, 0.213, 0.157}},
    {"halloween_undeafen", UNDEAFEN, {0.451, 0.21, 0.173}}, {"undeafen", UNDEAFEN, {0.501, 0.3, 0.204}},
    {"winter_undeafen", UNDEAFEN, {0.475, 0.227, 0.164}}, {"ptt_start", PTT_START, {0.488, 0.148, 0.074}},
    {"ptt_stop", PTT_STOP, {0.501, 0.161, 0.08}},
};
const Own* own(std::string_view name) {
    for (const Own& o : kOwn) if (o.name == name) return &o;
    return nullptr;
}

}  // namespace

int theme_sound_for(const char* name, size_t len) { const Own* o = own({name, len}); return o ? o->sound : -1; }

namespace {

using u64 = uint64_t;

// Rust's Cow<[u8]>: for borrowed bytes the first word is -1. Others are freed by whoever has them, and stay as they are.
struct Bytes { int64_t cap; const char* ptr; u64 len; };
constexpr int64_t kBorrowed = -1;

// 2.0.102170: the bytes come as a Bytes. Canary 2.0.102335: as pointer and length, so everything after them is one further on.
using Play12 = u64(__fastcall*)(u64, u64, u64, const char*, u64, u64, u64, const Bytes*, float, u64, u64, u64);
using Play13 = u64(__fastcall*)(u64, u64, u64, const char*, u64, u64, u64, const char*, u64, float, u64, u64, u64);
using Loop = u64(__fastcall*)(u64, u64, const char*, u64, float, const Bytes*);
Play12 g_play12 = nullptr;
Play13 g_play13 = nullptr;
Loop g_loop = nullptr;

// Which of the two it is, the map says (voice_sound_bytes: 1 a Cow, 2 pointer and length; phxpatch._voice_sound_bytes). Maps
// from before that don't: there, only the builds on which both functions, their callers and what they call were read.
// Those were read on Windows only, and a Linux map can carry the same build's name: there, only what the map says counts
// (its finder, scanner/src/finders/theme_media.rs, looks for the same order of arguments).
#if defined(_WIN32) || defined(CINDER_TEST_WINDOWS_MAPS)
constexpr struct { const char* build; bool apart; } kBuilds[] = {
    {"phoenix-2.0.101989", false}, {"phoenix-2.0.102154", false}, {"phoenix-2.0.102170", false}, {"phoenix-2.0.102335", true},
    {"phoenix-2.0.102344", true}};
#endif

// Discord rings without a pause between two times: its own file has the pause in it. A shorter one of a theme gets it too.
constexpr double kRing = 5.33;

// A sound as Discord was given it, turned down for the one of its own. It is never freed: nothing says when the engine is
// done with it.
struct Kept { std::shared_ptr<const Audio> audio; const Own* own; std::string data; char name[32]; };
std::mutex g_mu;                            // these
Media g_media;
std::deque<Kept> g_kept;                    // (a deque: what is in it stays where it is)
enum { NOT_YET, ON, FAILED } g_hooks = NOT_YET;

const Kept* sound(const char* name, u64 len) {
    const Own* o = name && len < 64 ? own({name, (size_t)len}) : nullptr;
    if (!o) return nullptr;
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_hooks != ON) return nullptr;     // (only one of the two is in: then none of Discord's sounds are replaced)
    const auto& a = g_media.sounds[o->sound];
    if (!a) return nullptr;
    for (const Kept& k : g_kept) if (k.own == o && (k.audio == a || k.audio->data == a->data)) return &k;
    Kept& k = g_kept.emplace_back(Kept{a, o, a->data, {}});
    no_louder(k.data, o->level);
    if (o->sound == RING) at_least(k.data, kRing);
    snprintf(k.name, sizeof k.name, "cinder-theme-%zu", g_kept.size());
    return &k;
}
// The same for "sounds/<name>.mp3".
const Kept* sound_file(const char* path, u64 len) {
    constexpr std::string_view dir = "sounds/", end = ".mp3";
    if (!path || len > 64 || len <= dir.size() + end.size()) return nullptr;
    const std::string_view p(path, (size_t)len);
    return p.starts_with(dir) && p.ends_with(end) ? sound(path + dir.size(), len - dir.size() - end.size()) : nullptr;
}

u64 __fastcall play12_hook(u64 out, u64 self, u64 kind, const char* name, u64 len, u64 label, u64 label_len, const Bytes* data, float volume, u64 a10, u64 a11, u64 a12) {
    const Kept* k = data && data->cap == kBorrowed ? sound_file(name, len) : nullptr;
    if (!k) return g_play12(out, self, kind, name, len, label, label_len, data, volume, a10, a11, a12);
    const Bytes mine{kBorrowed, k->data.data(), k->data.size()};
    return g_play12(out, self, kind, nullptr, len, label, label_len, &mine, volume, a10, a11, a12);
}

u64 __fastcall play13_hook(u64 out, u64 self, u64 kind, const char* name, u64 len, u64 label, u64 label_len, const char* data, u64 size, float volume, u64 a11, u64 a12, u64 a13) {
    const Kept* k = sound_file(name, len);
    if (!k) return g_play13(out, self, kind, name, len, label, label_len, data, size, volume, a11, a12, a13);
    return g_play13(out, self, kind, nullptr, len, label, label_len, k->data.data(), k->data.size(), volume, a11, a12, a13);
}

u64 __fastcall loop_hook(u64 out, u64 self, const char* name, u64 len, float volume, const Bytes* data) {
    const Kept* k = data && data->cap == kBorrowed ? sound(name, len) : nullptr;
    if (!k) return g_loop(out, self, name, len, volume, data);
    const Bytes mine{kBorrowed, k->data.data(), k->data.size()};
    return g_loop(out, self, k->name, strlen(k->name), volume, &mine);
}

// The form of voice_sound_play, 1 or 2; 0: not known, or not in the map.
int form() {
#if defined(_M_ARM64) || defined(__aarch64__)
    return 0;      // (other registers there)
#else
    if (!cinder_symbol_opt("voice_sound_play") || !cinder_symbol_opt("voice_sound_loop")) return 0;
    if (const int64_t says = cinder_field_opt("voice_sound_bytes", 0)) return says == 1 || says == 2 ? (int)says : 0;
#if defined(_WIN32) || defined(CINDER_TEST_WINDOWS_MAPS)
    for (const auto& b : kBuilds) if (strcmp(cinder_build(), b.build) == 0) return b.apart ? 2 : 1;
#endif
    return 0;
#endif
}

// Under g_mu. Once the hooks are in, the map isn't asked any more: a hooked function isn't as the map has it.
bool can() { return g_hooks == ON || (g_hooks == NOT_YET && form()); }

bool hook(const char* symbol, void* fn, void** orig) {
    uint8_t* at = cinder_symbol_opt(symbol);
    MH_STATUS st = MH_CreateHook(at, fn, orig);
    const bool made = st == MH_OK;
    if (made) st = cinder_enable_hook(at);
    if (made && st != MH_OK) MH_RemoveHook(at);
    vp_log("themes: sounds: %s: %s", symbol, MH_StatusToString(st));
    return st == MH_OK;
}

// The themes that are on have these now (any thread, one call at a time).
void media_changed(const Media& m) {
    bool start;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_media = m;
        start = g_hooks == NOT_YET && m.sound_count();
    }
    const int f = start ? form() : 0;
    if (!f) return;
    const bool play = hook("voice_sound_play", f == 2 ? (void*)&play13_hook : (void*)&play12_hook, f == 2 ? (void**)&g_play13 : (void**)&g_play12);
    const bool loop = hook("voice_sound_loop", (void*)&loop_hook, (void**)&g_loop);
    std::lock_guard<std::mutex> lk(g_mu);
    g_hooks = play && loop ? ON : FAILED;
}

}  // namespace

void theme_sounds_install() { themes_on_media(&media_changed); }

const char* theme_sounds_note() {
    std::lock_guard<std::mutex> lk(g_mu);
    return !can() ? "sounds can't be changed on this version of Discord" : "";
}
