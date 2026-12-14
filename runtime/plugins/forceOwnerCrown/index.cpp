// ForceOwnerCrown: the owner crown next to the guild owner in the member list even in large guilds,
// as Vencord's (crown = GuildStore.getGuild(guildId).ownerId === user.id).
//
// Phoenix (2.0.101321) draws a member-list row from MemberRowProps (a2 of the row builders below).
// Checked live: +0x08 guild id, +0x270 the row's user id, +0x29e is_owner (the crown). The builders
// only read is_owner (checked: forcing it off hides the crown), so it is set from the guild's owner
// (JS GuildStore) before the original runs.
// Checked live: with a hoisted Administrator role Phoenix sets is_owner 0 (no crown); the plugin
// brings it back. A guild whose owner isn't known yet is left as Phoenix has it.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner);   // core/js.cpp

namespace {
using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);

// The three builders that read MemberRowProps.is_owner (the member list row and its variants).
struct Fn { const char* sym; uintptr_t rva; uint8_t head[32]; };
#define ROW_HEAD(f, s) {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,f,0x08,0x00,0x00, \
                        0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x48,0xc7,0x85,s,(f == 0x98 ? 0x08 : 0x07)}
const Fn kRows[3] = {
    {"member_row_a", 0xbd8f440, ROW_HEAD(0x98, 0x10)},
    {"member_row_b", 0xbd93a0b, ROW_HEAD(0x98, 0x10)},
    {"member_row_c", 0xf4dd4f9, ROW_HEAD(0x78, 0xf0)},
};
constexpr size_t kGuild = 0x08, kUser = 0x270, kIsOwner = 0x29e;
fn_t g_o[3];

struct Owner { u64 id; ULONGLONG at; };
std::mutex g_mu;
std::unordered_map<u64, Owner> g_owners;   // guild id -> owner, refreshed after a minute

bool snowflake(u64 v) { return v > (1ull << 32) && v < (1ull << 62); }

u64 owner_of(u64 guild) {
    ULONGLONG now = GetTickCount64();
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_owners.find(guild);
    if (it != g_owners.end() && it->second.id && now - it->second.at < 60000) return it->second.id;
    u64 o = 0;
    if (cinder_js_guild_owner(guild, o) && o) g_owners[guild] = {o, now};
    return o ? o : (it != g_owners.end() ? it->second.id : 0);
}

void fix(u64 props) {
    if (!props || !cinder_plugin_enabled("ForceOwnerCrown", false)) return;
    uint8_t* p = (uint8_t*)props;
    u64 guild = *(const u64*)(p + kGuild), user = *(const u64*)(p + kUser);
    uint8_t flag = p[kIsOwner];
    if (!snowflake(guild) || !snowflake(user) || flag > 1) return;
    u64 owner = owner_of(guild);
    if (owner) p[kIsOwner] = owner == user;
}

u64 __fastcall h0(ARGS12) { fix(a2); return g_o[0](PASS12); }
u64 __fastcall h1(ARGS12) { fix(a2); return g_o[1](PASS12); }
u64 __fastcall h2(ARGS12) { fix(a2); return g_o[2](PASS12); }

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    void* hs[3] = {(void*)&h0, (void*)&h1, (void*)&h2};
    int ok = 0;
    for (int i = 0; i < 3; i++) {
        uint8_t* p = cinder_symbol_opt(kRows[i].sym);
        if (!p && memcmp(exe + kRows[i].rva, kRows[i].head, 32) == 0) p = exe + kRows[i].rva;
        if (!p) { vp_log("ForceOwnerCrown: %s not found", kRows[i].sym); continue; }
        MH_STATUS st = MH_CreateHook(p, hs[i], (void**)&g_o[i]);
        if (st == MH_OK) st = MH_EnableHook(p);
        if (st == MH_OK) ok++; else vp_log("ForceOwnerCrown: %s %s", kRows[i].sym, MH_StatusToString(st));
    }
    vp_log("ForceOwnerCrown: %d/3 hooks", ok);
}
}  // namespace

const PluginDef& plugin_forceOwnerCrown() {
    static const PluginDef def = {
        .name = "ForceOwnerCrown",
        .description = "Force the owner crown next to usernames even if the server is large.",
        .authors = {"D3SOX", "Nickyux"},
        .options = {},
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
