// A theme's sounds (ui/theme_sounds.cpp) without Phoenix: which of Discord's sounds each stands for, and what reaches
// Phoenix's two players, in both forms the one for a single sound has. MinHook, the symbols and the themes are stand-ins.
//   sh test/theme_sounds_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdio>
#include <cmath>
#include <cstring>
#include <map>
#include <string>
#include "ui/theme_sounds.cpp"
#include "test/hook_at_once.h"

// Built twice (theme_sounds_test.sh): as on Linux, where only the map says which form it is, and with Windows' older maps.
#ifdef CINDER_TEST_WINDOWS_MAPS
constexpr bool kOlderMaps = true;
#else
constexpr bool kOlderMaps = false;
#endif

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
void vp_log(const char*, ...) {}

static std::string g_build = "phoenix-2.0.102170";
static bool g_in_map = true;
static int64_t g_says = 0;        // the map's voice_sound_bytes, 0: an older map
int64_t cinder_field_opt(const char* name, int64_t absent) { return !strcmp(name, "voice_sound_bytes") && g_says ? g_says : absent; }
static uint8_t g_play_fn[16], g_loop_fn[16];
const char* cinder_build() { return g_build.c_str(); }
static bool hooked(void* fn);
uint8_t* cinder_symbol_opt(const char* n) {      // as the real one: a hooked function isn't as the map has it
    uint8_t* fn = !g_in_map ? nullptr : !strcmp(n, "voice_sound_play") ? g_play_fn : !strcmp(n, "voice_sound_loop") ? g_loop_fn : nullptr;
    return fn && hooked(fn) ? nullptr : fn;
}
static void (*g_listener)(const theme_assets::Media&) = nullptr;
void themes_on_media(void (*fn)(const theme_assets::Media&)) { g_listener = fn; }

// What Phoenix's players were called with.
struct Call { uint64_t a[4]; const char* name; uint64_t name_len, label, label_len; std::string bytes; int64_t cap; float volume; uint64_t rest[3]; };
static Call g_seen;
static int g_calls = 0;
static uint64_t play12(uint64_t out, uint64_t self, uint64_t kind, const char* name, uint64_t len, uint64_t l, uint64_t ll, const Bytes* d, float v, uint64_t x, uint64_t y, uint64_t z) {
    g_calls++;
    g_seen = {{out, self, kind, 0}, name, len, l, ll, std::string(d->ptr, d->len), d->cap, v, {x, y, z}};
    return 77;
}
static uint64_t play13(uint64_t out, uint64_t self, uint64_t kind, const char* name, uint64_t len, uint64_t l, uint64_t ll, const char* d, uint64_t n, float v, uint64_t x, uint64_t y, uint64_t z) {
    g_calls++;
    g_seen = {{out, self, kind, 0}, name, len, l, ll, std::string(d, n), -1, v, {x, y, z}};
    return 77;
}
static std::string g_ring_name;
static uint64_t loop6(uint64_t out, uint64_t self, const char* name, uint64_t len, float v, const Bytes* d) {
    g_calls++;
    g_ring_name.assign(name, len);
    g_seen = {{out, self, 0, 0}, name, len, 0, 0, d->cap == -1 ? std::string(d->ptr, d->len) : "", d->cap, v, {}};
    return 78;
}

struct Made { void* detour; bool on; };
static std::map<void*, Made> g_hooks_made;
static bool hooked(void* fn) { return g_hooks_made.count(fn) && g_hooks_made[fn].on; }
static bool g_refuse_loop = false;
static bool pair() { return g_says ? g_says == 2 : g_build == "phoenix-2.0.102335" || g_build == "phoenix-2.0.102344"; }
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (target == g_loop_fn && g_refuse_loop) return MH_ERROR_MEMORY_ALLOC;
    g_hooks_made[target] = {detour, false};
    *orig = target == g_loop_fn ? (void*)&loop6 : pair() ? (void*)&play13 : (void*)&play12;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID t) { g_hooks_made.at(t).on = true; return MH_OK; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID t) { g_hooks_made.erase(t); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }

// A WAV with a tone in it. Quiet ones come to Discord as they are, so each can be told by its pitch.
static std::string tone(double hz, double high, int channels = 1, double seconds = 0.5) {
    const int rate = 24000, n = (int)(rate * seconds);
    std::string w = "RIFF";
    auto put = [&](uint32_t v, int bytes) { for (int i = 0; i < bytes; i++) w += (char)(v >> 8 * i); };
    put(36 + n * channels * 2, 4); w += "WAVEfmt ";
    put(16, 4); put(1, 2); put(channels, 2); put(rate, 4); put(rate * channels * 2, 4); put(channels * 2, 2); put(16, 2); w += "data";
    put(n * channels * 2, 4);
    for (int i = 0; i < n * channels; i++) put((uint16_t)(int16_t)std::lround(high * 32767 * std::sin(6.283185307 * hz * (i / channels) / rate)), 2);
    return w;
}
static std::shared_ptr<const Audio> audio(const std::string& s) { return std::make_shared<Audio>(Audio{s, 1}); }
static const std::string kBytes = "discord's own";
// Phoenix plays a file of its own, or a sound that isn't one (name null).
static void play(const char* name, int64_t cap = -1, float volume = 0.25f) {
    static const char label[] = "label";
    const Bytes d{cap, kBytes.data(), kBytes.size()};
    const uint64_t len = name ? strlen(name) : 5, lab = (uint64_t)label;
    g_seen = {};
    void* hook = g_hooks_made.at(g_play_fn).detour;
    const uint64_t r = pair() ? ((Play13)hook)(1, 2, 3, name, len, lab, 5, kBytes.data(), kBytes.size(), volume, 10, 11, 12)
                                                       : ((Play12)hook)(1, 2, 3, name, len, lab, 5, &d, volume, 10, 11, 12);
    CHECK(r == 77);
    // whatever plays, all of this is Discord's
    CHECK(g_seen.a[0] == 1 && g_seen.a[1] == 2 && g_seen.a[2] == 3 && g_seen.name_len == len && g_seen.label == lab && g_seen.label_len == 5);
    CHECK(g_seen.volume == volume && g_seen.rest[0] == 10 && g_seen.rest[1] == 11 && g_seen.rest[2] == 12 && g_seen.cap == cap);
}
static bool is_own(const char* name) { return g_seen.bytes == kBytes && g_seen.name == name; }
static void ring(const char* name, int64_t cap = -1) {
    const Bytes d{cap, kBytes.data(), kBytes.size()};
    g_seen = {};
    CHECK(((Loop)g_hooks_made.at(g_loop_fn).detour)(1, 2, name, strlen(name), 0.5f, &d) == 78);
    CHECK(g_seen.a[0] == 1 && g_seen.a[1] == 2 && g_seen.volume == 0.5f && g_seen.cap == cap);
}
static void fresh(const char* build, bool in_map = true, int64_t says = 0) {
    g_build = build, g_in_map = in_map, g_says = says;
    g_hooks = NOT_YET;
    g_hooks_made.clear();
    g_media = {};
}

int main() {
    using namespace theme_assets;
    auto is = [](const char* n) { return theme_sound_for(n, strlen(n)); };
    for (const char* n : {"message1", "message2", "message3", "mention2", "mention3", "bop_message1", "halloween_message1"}) CHECK(is(n) == MESSAGE);
    CHECK(is("call_ringing") == RING && is("winter_call_ringing") == RING && is("user_join") == JOIN && is("winter_user_join") == JOIN);
    CHECK(is("user_leave") == LEAVE && is("disconnect") == LEAVE && is("halloween_disconnect") == LEAVE);
    CHECK(is("mute") == MUTE && is("unmute") == UNMUTE && is("winter_deafen") == DEAFEN && is("undeafen") == UNDEAFEN);
    CHECK(is("ptt_start") == PTT_START && is("ptt_stop") == PTT_STOP);
    // SecretRingToneEnabler's, the ring of a call one makes, a stream's, and what isn't one
    for (const char* n : {"call_ringing_beat", "call_ringing_snow_halation", "call_calling", "winter_call_calling", "stream_user_joined", "user_moved", "message", "message11", "", "winter_", "winter_message1", "winter_halloween_mute"})
        CHECK(is(n) == -1);

    Media m, other;
    m.sounds[MESSAGE] = audio(tone(300, 0.02));
    m.sounds[RING] = audio(tone(400, 0.02));
    other.sounds[MESSAGE] = audio(tone(500, 0.02));
    other.sounds[RING] = audio(tone(600, 0.02));
    // The older maps of the builds that were compared, and maps of any build that say it
    for (auto [build, says] : {std::pair{"phoenix-2.0.101989", 0}, {"phoenix-2.0.102154", 0}, {"phoenix-2.0.102170", 0}, {"phoenix-2.0.102335", 0}, {"phoenix-2.0.102344", 0},
                               {"phoenix-2.0.109999", 1}, {"phoenix-2.0.109999", 2}, {"phoenix-2.0.102335", 1}, {"linux-7d70c30ec215", 1}, {"linux-f4e510592f0f", 2}}) {
        fresh(build, true, says);
        theme_sounds_install();
        if (!says && !kOlderMaps) {                         // a Linux map with a Windows build's name: never that one's form
            g_listener(m);
            CHECK(g_hooks_made.empty() && !form() && !can() && *theme_sounds_note());
            continue;
        }
        CHECK(!*theme_sounds_note());
        g_listener({});
        CHECK(g_hooks_made.empty());                        // no theme with a sound: nothing of Discord's is touched
        g_listener(m);
        CHECK(g_hooks_made.size() == 2 && g_hooks_made[g_play_fn].on && g_hooks_made[g_loop_fn].on && can());
        play("sounds/message1.mp3");
        CHECK(g_seen.bytes == tone(300, 0.02) && !g_seen.name);      // without a name, or the engine would keep it under Discord's
        play("sounds/halloween_message1.mp3", -1, 0.0f);
        CHECK(g_seen.bytes == tone(300, 0.02));
        for (const char* n : {"sounds/mute.mp3", "sounds/user_moved.mp3", "sounds/.mp3", "sounds/message1.ogg", "message1", "Message1 of a soundboard"}) { play(n); CHECK(is_own(n)); }
        play(nullptr);
        CHECK(is_own(nullptr));                                // a soundboard's sound
        ring("call_ringing");
        const std::string name = g_ring_name;
        CHECK(g_seen.bytes.substr(44, 24000) == tone(400, 0.02).substr(44) && name.starts_with("cinder-theme-"));
        ring("call_ringing");
        CHECK(g_ring_name == name);                         // the same file: the same name
        ring("call_ringing_beat");
        CHECK(is_own(g_seen.name) && g_ring_name == "call_ringing_beat");
        ring("call_calling");
        CHECK(g_ring_name == "call_calling");
        ring("call_ringing", -2);                           // Discord found no such file: its own way to say so
        CHECK(g_ring_name == "call_ringing");
        g_listener(other);
        ring("call_ringing");
        CHECK(g_seen.bytes.substr(44, 24000) == tone(600, 0.02).substr(44) && g_ring_name != name && g_ring_name.starts_with("cinder-theme-"));
        play("sounds/message1.mp3");
        CHECK(g_seen.bytes == tone(500, 0.02));
        // read again from the disk: what Discord was given stays, and no second copy is kept
        const size_t kept = g_kept.size();
        Media again = m;
        again.sounds[RING] = audio(tone(400, 0.02));
        g_listener(again);
        ring("call_ringing");
        CHECK(g_ring_name == name && g_kept.size() == kept);
        g_listener({});                                     // off: Discord's own, at once
        play("sounds/message1.mp3");
        CHECK(is_own("sounds/message1.mp3") || (g_seen.bytes == kBytes && !strcmp(g_seen.name, "sounds/message1.mp3")));
        ring("call_ringing");
        CHECK(g_ring_name == "call_ringing" && g_seen.bytes == kBytes);
    }
    // Bytes that Phoenix has to free stay where they are.
    fresh("phoenix-2.0.102170", true, 1);
    g_listener(m);
    play("sounds/message1.mp3", 64);
    CHECK(is_own("sounds/message1.mp3") || g_seen.bytes == kBytes);
    // A build nobody compared, or a map without the two: nothing is hooked.
    for (auto [build, in_map, says] : {std::tuple{"phoenix-2.0.109999", true, 0}, {"phoenix-2.0.102170", false, 0}, {"phoenix-2.0.109999", false, 2}, {"phoenix-2.0.102170", true, 3}, {"linux-7d70c30ec215", true, 0}}) {
        fresh(build, in_map, says);
        g_listener(m);
        CHECK(g_hooks_made.empty() && !form() && !can() && *theme_sounds_note());
    }
    // However loud a theme's file is, it is as loud as the one of Discord's that it replaces, at most.
    fresh("phoenix-2.0.102170", true, 1);
    Media loud;
    for (auto& a : loud.sounds) a = audio(tone(3000, 1, 2, 2));
    g_listener(loud);
    for (const Own& o : kOwn) {
        if (o.sound == RING) ring(o.name.data());
        else play(("sounds/" + std::string(o.name) + ".mp3").c_str());
        const Level l = level(g_seen.bytes);
        CHECK(l.peak <= o.level.peak && l.moment <= o.level.moment + 1e-9 && l.longer <= o.level.longer + 1e-9);
        CHECK(l.peak > 0.9 * o.level.peak || l.moment > 0.9 * o.level.moment || l.longer > 0.9 * o.level.longer);    // and no quieter than that asks for
        Audio heard;
        CHECK(read_sound(g_seen.bytes, 30, heard).empty() && std::abs(heard.seconds - (o.sound == RING ? kRing : 2)) < 0.01);
    }
    // One of the two can't be hooked: the page says that it doesn't work, so the other replaces nothing either.
    fresh("phoenix-2.0.102170", true, 1);
    g_refuse_loop = true;
    g_listener(m);
    CHECK(g_hooks == FAILED && !can() && g_hooks_made.size() == 1);
    play("sounds/message1.mp3");
    CHECK(is_own("sounds/message1.mp3"));
    g_listener(loud);
    play("sounds/message1.mp3");
    CHECK(is_own("sounds/message1.mp3"));

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
