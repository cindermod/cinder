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
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner);   // core/js.cpp
bool cinder_js_member_decoration(unsigned long long guild, unsigned long long user, bool is_owner, std::string& out);

namespace {
using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);

struct Fn { const char* sym; uintptr_t rva; uint8_t head[32]; };
#define ROW_HEAD(f, s) {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,f,0x08,0x00,0x00, \
                        0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x48,0xc7,0x85,s,(f == 0x98 ? 0x08 : 0x07)}
const Fn kRows[3] = {
    {"member_row_a", 0xbd8f440, ROW_HEAD(0x98, 0x10)},
    {"member_row_b", 0xbd93a0b, ROW_HEAD(0x98, 0x10)},
    {"member_row_c", 0xf4dd4f9, ROW_HEAD(0x78, 0xf0)},
};
constexpr size_t kGuild = 0x08, kName = 0x240, kUser = 0x270, kIsOwner = 0x29e;
fn_t g_o[3];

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
struct Deco { std::string text; ULONGLONG at; };
std::mutex g_deco_mu;
std::unordered_map<u64, Deco> g_decos;
u64 key_of(u64 guild, u64 user) { return guild * 1000003ull ^ user; }

std::string decoration_for(u64 guild, u64 user, bool owner) {
    ULONGLONG now = GetTickCount64();
    u64 k = key_of(guild, user);
    {
        std::lock_guard<std::mutex> lk(g_deco_mu);
        auto it = g_decos.find(k);
        if (it != g_decos.end() && now - it->second.at < 3000) return it->second.text;
    }
    std::string text;
    bool asked = cinder_js_member_decoration(guild, user, owner, text);
    std::lock_guard<std::mutex> lk(g_deco_mu);
    if (!asked) { auto it = g_decos.find(k); return it != g_decos.end() ? it->second.text : std::string(); }
    if (g_decos.size() > 4000) g_decos.clear();
    if (text.size() > 200) {   // cut on a UTF-8 character boundary
        size_t cut = 200;
        while (cut > 0 && (uint8_t(text[cut]) & 0xc0) == 0x80) cut--;
        text.resize(cut);
    }
    g_decos[k] = {text, now};
    return text;
}

// The SmolStr's text, or false for a shape not expected here.
bool smol_text(const uint8_t* s, std::string& out) {
    uint8_t tag = s[0];
    if (tag <= 23) { out.assign((const char*)s + 1, tag); return true; }
    if (tag == 24 || tag == 25) {
        const char* p = *(const char* const*)(s + 8);
        size_t n = *(const size_t*)(s + 16);
        if (!p || n > 1000) return false;
        if (tag == 25) p += 16;   // Arc<str>: the bytes follow the two counts
        out.assign(p, n);
        return true;
    }
    return false;
}

void decorate(uint8_t* p, u64 guild, u64 user) {
    std::string text = decoration_for(guild, user, p[kIsOwner] == 1);
    if (text.empty()) return;
    std::string name;
    if (!smol_text(p + kName, name)) return;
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
    if (p[kName] == 25) {
        static std::atomic<bool> logged{false};
        if (!logged.exchange(true)) vp_log("member row: replacing a shared name (strong %lld)", **(long long**)(p + kName + 8));
    }
    cinder_smolstr_drop(p + kName);
    memcpy(p + kName, fresh, 24);
}

void before(int which, u64 props) {
    if (!props) return;
    uint8_t* p = (uint8_t*)props;
    u64 guild = *(const u64*)(p + kGuild), user = *(const u64*)(p + kUser);
    if (!snowflake(guild) || !snowflake(user) || p[kIsOwner] > 1) return;
    if (which != 1) {   // rows a and c: not seen drawn yet, so their layout is unchecked; log only
        static std::atomic<bool> seen[3];
        if (!seen[which].exchange(true)) vp_log("member row: variant %c drawn (guild %llu, user %llu)", "abc"[which], guild, user);
        return;
    }
    if (cinder_plugin_enabled("ForceOwnerCrown", false)) {
        u64 owner = owner_of(guild);
        if (owner) p[kIsOwner] = owner == user;
    }
    decorate(p, guild, user);
}

u64 __fastcall h0(ARGS12) { before(0, a2); return g_o[0](PASS12); }
u64 __fastcall h1(ARGS12) { before(1, a2); return g_o[1](PASS12); }
u64 __fastcall h2(ARGS12) { before(2, a2); return g_o[2](PASS12); }
}  // namespace

bool member_row_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    void* hs[3] = {(void*)&h0, (void*)&h1, (void*)&h2};
    int ok = 0;
    for (int i = 0; i < 3; i++) {
        uint8_t* p = cinder_symbol_opt(kRows[i].sym);
        if (!p && memcmp(exe + kRows[i].rva, kRows[i].head, 32) == 0) p = exe + kRows[i].rva;
        if (!p) { vp_log("member row: %s not found", kRows[i].sym); continue; }
        MH_STATUS st = MH_CreateHook(p, hs[i], (void**)&g_o[i]);
        if (st == MH_OK) st = MH_EnableHook(p);
        if (st == MH_OK) ok++; else vp_log("member row: %s %s", kRows[i].sym, MH_StatusToString(st));
    }
    vp_log("member row: %d/3 hooks", ok);
    return ok > 0;
}
