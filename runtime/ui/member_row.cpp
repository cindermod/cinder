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
// Linux (scanner/src/finders/names.rs): the same props at the same offsets in all three builders, each
// of which takes the name over (moves it into its frame and releases it), so all three are decorated:
// a and b are the member list of a server or, without a guild id (an Option<u64> at +0x00), of a group DM;
// c is another list of a group's members, where +0x00 is not read. Their callers build the props with the
// row, as on Windows. Discord keeps a built row until its member's data changes, whatever is redrawn, so when
// what plugins show changes the rows have to be built again (native_page_request_rebuild).
//
// The hooks run for every row Discord builds, and hand on at once while no plugin wants anything.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/guarded.h"
#include "core/names_used.h"
#include "core/smolstr.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
uint32_t cinder_deco_user_gen(unsigned long long user);   // the same for this user (and a few others)
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner);   // core/js.cpp
bool cinder_js_member_decoration(unsigned long long guild, unsigned long long user, bool is_owner, std::string& out);

namespace {
using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);

const char* const kRows[3] = {"member_row_a", "member_row_b", "member_row_c"};   // symbol names
constexpr size_t kGuild = 0x08, kName = 0x240, kUser = 0x270, kIsOwner = 0x29e;
#ifdef __linux__
constexpr bool kAllRows = true;    // the scan has read all three builders
#else
constexpr bool kAllRows = false;
#endif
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
struct Deco { std::string text; ULONGLONG at; uint32_t gen; };
std::mutex g_deco_mu;
std::unordered_map<u64, Deco> g_decos;
u64 key_of(u64 guild, u64 user) { return guild * 1000003ull ^ user; }

std::string decoration_for(u64 guild, u64 user, bool owner) {
    ULONGLONG now = GetTickCount64();
    u64 k = key_of(guild, user);
    // Before asking: a change while JS answers asks again. (Both only grow, and so does their sum.)
    const uint32_t gen = cinder_deco_gen() + cinder_deco_user_gen(user);
    {
        std::lock_guard<std::mutex> lk(g_deco_mu);
        auto it = g_decos.find(k);
        if (it != g_decos.end() && now - it->second.at < 3000 && it->second.gen == gen) return it->second.text;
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
    const bool text = cinder_names_used(kNamesMember), crown = cinder_names_used(kNamesCrown);
    if ((!text && !crown) || props < 0x10000) return;
    uint8_t* p = (uint8_t*)props;
    // The offsets are fixed, not from the map: on a build where the row changed, these reads may leave it.
    u64 guild = 0, user = 0;
    uint8_t is_owner = 0xff;
    if (!guarded_copy(&guild, p + kGuild, 8) || !guarded_copy(&user, p + kUser, 8) || !guarded_copy(&is_owner, p + kIsOwner, 1)) return;
    bool group = kAllRows && which == 2;
    if (kAllRows) {
        u64 has_guild = 0;
        if (!group && !guarded_copy(&has_guild, p, 8)) return;
        if (!group && has_guild == 0) group = true;
        if (group || has_guild != 1) guild = 0;
    }
    if (!(snowflake(guild) || group) || !snowflake(user) || is_owner > 1) return;
    if (!kAllRows && which != 1) {   // rows a and c: not seen drawn yet, so their layout is unchecked; log only
        static std::atomic<bool> seen[3];
        if (!seen[which].exchange(true)) vp_log("member row: variant %c drawn (guild %llu, user %llu)", "abc"[which], (unsigned long long)guild, (unsigned long long)user);
        return;
    }
    if (crown && guild) {
        u64 owner = owner_of(guild);
        if (owner) p[kIsOwner] = owner == user;
    }
    if (text) decorate(p, guild, user);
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
        uint8_t* p = cinder_symbol_opt(kRows[i]);
        if (!p) { vp_log("member row: %s not found", kRows[i]); continue; }
        MH_STATUS st = MH_CreateHook(p, hs[i], (void**)&g_o[i]);
        if (st == MH_OK) st = cinder_enable_hook(p);
        if (st == MH_OK) ok++; else vp_log("member row: %s %s", kRows[i], MH_StatusToString(st));
    }
    if (ok == 3) vp_log("member row: ready");
    else vp_log("member row: %d of 3 hooks, member list decorators off%s", ok, ok ? " in the other lists" : "");
    return ok > 0;
}
