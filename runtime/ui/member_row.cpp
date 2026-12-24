// Server member list rows: ForceOwnerCrown and the MemberListDecorators API (text only).
//
// Phoenix (2.0.101321) builds each member list row from MemberRowProps, passed as the second
// argument of the row builders below and rebuilt for every draw. Checked live on member_row_b (the
// server member list): +0x08 guild id, +0x240 the shown name (SmolStr), +0x270 the row's user id,
// +0x29e is_owner (the crown; Phoenix clears it when a hoisted Administrator role exists).
//
// ForceOwnerCrown sets is_owner from the guild's owner (JS GuildStore) before the builder runs, as
// Vencord's. Decorators: the row's name is replaced by "name  decoration" (a SmolStr made by
// Phoenix's SmolStr::new; the old one released), so it takes the name's colour; the profile popout,
// menus and mentions keep the real name. Only member_row_b's layout has been seen, so decorators are
// only added there; a/c (other row variants that read is_owner at the same offset) get the crown.
// Checked live: short names stay inline, long ones become an Arc<str> and Phoenix truncates them.
//
// Linux has four of these builders, and one's props are 0x10 bytes shorter before the name. The
// scanner (scanner/src/finders/lists.rs) reads where each keeps the name (member_row_*_name) and
// checks that the user's id and the flags lie around it as on Windows, so all of them are changed.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/guarded.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"

#include "core/log.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner);   // core/js.cpp
bool cinder_js_member_decoration(unsigned long long guild, unsigned long long user, bool is_owner, std::string& out);

namespace {
using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);

constexpr size_t kGuild = 0x08, kName = 0x240, kUserAt = 0x30, kOwnerAt = 0x5e;   // the last two: from the name on
#ifdef __linux__
constexpr int kCount = 4;
const char* const kRows[kCount] = {"member_row_a", "member_row_b", "member_row_c", "member_row_d"};   // symbol names
#else
constexpr int kCount = 3;
const char* const kRows[kCount] = {"member_row_a", "member_row_b", "member_row_c"};
#endif
size_t g_name[kCount];   // where a row's props have the name; 0: layout not known, the row is only logged
fn_t g_o[kCount];

bool snowflake(u64 v) { return v > (1ull << 32) && v < (1ull << 62); }

// ---- ForceOwnerCrown
struct Owner { u64 id; ULONGLONG at; };
std::mutex g_owner_mu;
std::unordered_map<u64, Owner> g_owners;   // guild id -> owner, asked again after a minute

u64 owner_of(u64 guild) {
    ULONGLONG now = GetTickCount64();
    std::lock_guard<std::mutex> lk(g_owner_mu);
    auto it = g_owners.find(guild);
    if (it != g_owners.end() && it->second.id && now - it->second.at < 60000) return it->second.id;
    unsigned long long o = 0;
    if (cinder_js_guild_owner(guild, o) && o) g_owners[guild] = {o, now};
    return o ? o : (it != g_owners.end() ? it->second.id : 0);
}

// ---- decorators: (guild, user) -> text, asked again after 3 s; kept while the JS thread is busy
struct Deco { std::string text; ULONGLONG at; uint32_t gen; };
std::mutex g_deco_mu;
std::unordered_map<u64, Deco> g_decos;
u64 key_of(u64 guild, u64 user) { return guild * 1000003ull ^ user; }

std::string decoration_for(u64 guild, u64 user, bool owner) {
    ULONGLONG now = GetTickCount64();
    u64 k = key_of(guild, user);
    {
        std::lock_guard<std::mutex> lk(g_deco_mu);
        auto it = g_decos.find(k);
        if (it != g_decos.end() && now - it->second.at < 3000 && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_member_decoration(guild, user, owner, text);
    std::lock_guard<std::mutex> lk(g_deco_mu);
    if (!asked) { auto it = g_decos.find(k); return it != g_decos.end() ? it->second.text : std::string(); }
    if (g_decos.size() > 4000) g_decos.clear();
    if (text.size() > 200) {   // cut on a UTF-8 character boundary
        size_t cut = 200;
        while (cut > 0 && (uint8_t(text[cut]) & 0xc0) == 0x80) cut--;
        text.resize(cut);
    }
    g_decos[k] = {text, now, gen};
    return text;
}

// The SmolStr's text, or false for a shape not expected here (or memory that can't be read).
bool smol_text(const uint8_t* at, std::string& out) {
    uint8_t s[24];
    if (!guarded_copy(s, at, sizeof s)) return false;
    uint8_t tag = s[0];
    if (tag <= 23) { out.assign((const char*)s + 1, tag); return true; }
    if (tag != 24 && tag != 25) return false;
    const char* p;
    size_t n;
    memcpy(&p, s + 8, sizeof p);
    memcpy(&n, s + 16, sizeof n);
    if (tag == 25) {   // Arc<str>: the bytes follow the two counts, which a string in use has
        u64 counts[2];
        if (!guarded_copy(counts, p, sizeof counts) || !counts[0] || counts[0] > (1ull << 40) || !counts[1] || counts[1] > (1ull << 40)) return false;
        p += 16;
    }
    return guarded_string(p, n, 1000, &out);
}

void decorate(uint8_t* p, size_t at, u64 guild, u64 user) {
    std::string text = decoration_for(guild, user, p[at + kOwnerAt] == 1);
    if (text.empty()) return;
    std::string name;
    if (!smol_text(p + at, name)) return;
    name += "  ";
    name += text;
    alignas(8) uint8_t fresh[24];
    if (!cinder_smolstr_make(fresh, name.data(), name.size())) return;
    std::string back;
    if (!smol_text(fresh, back) || back != name) {   // not the layout read above: leave the row alone
        static std::atomic<bool> warned{false};
        if (!warned.exchange(true)) vp_log("member row: unexpected SmolStr (tag %u), decorators off", fresh[0]);
        cinder_smolstr_drop(fresh);
        return;
    }
    if (p[at] == 25) {
        static std::atomic<bool> logged{false};
        if (!logged.exchange(true)) vp_log("member row: replacing a shared name (strong %lld)", **(long long**)(p + at + 8));
    }
    cinder_smolstr_drop(p + at);
    memcpy(p + at, fresh, 24);
    static std::atomic<int> told{0};
    if (told.fetch_add(1) < 2) vp_log("member row: decorator on a name (%zu bytes)", name.size());
}

void before(int which, u64 props) {
    if (props < 0x10000) return;
    uint8_t* p = (uint8_t*)props;
    const size_t at = g_name[which] ? g_name[which] : kName;
    // The user's and the flags' offsets are fixed, not from the map: on a build where the row changed, these reads may leave it.
    u64 guild = 0, user = 0;
    uint8_t is_owner = 0xff;
    if (!guarded_copy(&guild, p + kGuild, 8) || !guarded_copy(&user, p + at + kUserAt, 8) || !guarded_copy(&is_owner, p + at + kOwnerAt, 1)) return;
    if (!snowflake(guild) || !snowflake(user) || is_owner > 1) return;
    static std::atomic<bool> seen[kCount];
    if ((!g_name[which] || which != 1) && !seen[which].exchange(true))
        vp_log("member row: variant %c drawn (guild %llu, user %llu)", "abcd"[which], (unsigned long long)guild, (unsigned long long)user);
    if (!g_name[which]) return;   // Windows' rows a and c: not seen drawn yet, so their layout is unchecked; log only
    if (cinder_plugin_enabled("ForceOwnerCrown", false)) {
        u64 owner = owner_of(guild);
        if (owner) p[at + kOwnerAt] = owner == user;
    }
    decorate(p, at, guild, user);
}

u64 __fastcall h0(ARGS12) { before(0, a2); return g_o[0](PASS12); }
u64 __fastcall h1(ARGS12) { before(1, a2); return g_o[1](PASS12); }
u64 __fastcall h2(ARGS12) { before(2, a2); return g_o[2](PASS12); }
#ifdef __linux__
u64 __fastcall h3(ARGS12) { before(3, a2); return g_o[3](PASS12); }
#endif

// Where each row's props have the name (g_name).
void layouts() {
#ifdef __linux__
    const int64_t at[kCount] = {cinder_field("member_row_a_name", kNoField), cinder_field("member_row_b_name", kNoField),
                                cinder_field("member_row_c_name", kNoField), cinder_field("member_row_d_name", kNoField)};
    for (int i = 0; i < kCount; i++) g_name[i] = at[i] > 0 && at[i] < 0x1000 ? (size_t)at[i] : 0;
#else
    g_name[1] = kName;
#endif
}
}  // namespace

bool member_row_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
#ifdef __linux__
    void* hs[kCount] = {(void*)&h0, (void*)&h1, (void*)&h2, (void*)&h3};
#else
    void* hs[kCount] = {(void*)&h0, (void*)&h1, (void*)&h2};
#endif
    layouts();
    int ok = 0;
    for (int i = 0; i < kCount; i++) {
        uint8_t* p = cinder_symbol_opt(kRows[i]);
        if (!p) { vp_log("member row: %s not found", kRows[i]); continue; }
#ifdef __linux__
        if (!g_name[i]) { vp_log("member row: %s's layout not known on this build, left alone", kRows[i]); continue; }
#endif
        MH_STATUS st = MH_CreateHook(p, hs[i], (void**)&g_o[i]);
        if (st == MH_OK) st = MH_EnableHook(p);
        if (st == MH_OK) ok++; else vp_log("member row: %s %s", kRows[i], MH_StatusToString(st));
    }
    vp_log("member row: %d/%d hooks", ok, kCount);
    return ok > 0;
}
