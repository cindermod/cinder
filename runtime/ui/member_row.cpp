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
#include "core/guarded.h"
#include "core/row_decoration.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
#include "ui/name_contrast.h"
#include "ui/refresh_gate.h"
#include "ui/themes.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
void modal_note_member_list(uint64_t view);   // ui/modal.cpp
void modal_refresh_views_in(uint32_t ms);
void* modal_app();   // ui/modal.cpp
void cinder_deco_missed(uint32_t had);   // core/js.cpp: JS was busy, the row keeps an answer of generation had
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner);   // core/js.cpp
bool cinder_js_member_decoration(unsigned long long guild, unsigned long long user, bool is_owner, std::string& out);
bool cinder_js_row_color(unsigned long long guild, unsigned long long user, const std::string& shown, bool colored, int32_t* rgb);
bool cinder_js_row_name(unsigned long long guild, unsigned long long channel, unsigned long long user, const std::string& shown, std::string& out);

namespace {
using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);

const char* const kRows[3] = {"member_row_a", "member_row_b", "member_row_c"};   // symbol names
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

// ---- the name's colour: plugins' userColor("memberList", ..). In the props it is gpui's Option<Hsla>: a 32-bit 1 and the four
// numbers, or no 1 for the theme's. The builder copies the 20 bytes once and gives them to the function that draws the name,
// which only reads them (0x124bab4f on 2.0.102170), like the author's name in ui/message_header.cpp.
constexpr size_t kColor = 0x280;
struct RowColor { uint32_t set; float h, s, l, a; };
static_assert(sizeof(RowColor) == 20);
bool g_color_on = false;
std::atomic<bool> g_color_failed{false};

// Whether the builder still copies those 20 bytes out of its props (rdx): mov eax, [rdx + 0x290]; movups xmm0, [rdx + 0x280].
bool copies_color(const uint8_t* fn) {
    static const uint8_t alpha[] = {0x8b, 0x82, 0x90, 0x02, 0x00, 0x00}, rest[] = {0x0f, 0x10, 0x82, 0x80, 0x02, 0x00, 0x00};
    uint8_t b[0x180];
    if (!guarded_copy(b, fn, sizeof b)) return false;
    auto has = [&](const uint8_t* what, size_t n) {
        for (size_t i = 0; i + n <= sizeof b; i++) if (!memcmp(b + i, what, n)) return true;
        return false;
    };
    return has(alpha, sizeof alpha) && has(rest, sizeof rest);
}

bool read_color(const uint8_t* p, RowColor& c) {
    if (!guarded_copy(&c, p + kColor, sizeof c) || c.set > 1) return false;
    if (!c.set) return true;
    for (float v : {c.h, c.s, c.l, c.a}) if (!(v >= 0.0f && v <= 1.001f)) return false;
    return true;
}

// ---- decorators, names (listUserName) and colours: (guild, user) -> what goes in place of `shown`, asked again after 3 s; kept while the JS thread is busy
struct Deco { std::string text; ULONGLONG at; uint32_t gen; std::string shown, name; bool colored = false; int32_t rgb = -1; };
std::mutex g_deco_mu;
std::unordered_map<u64, Deco> g_decos;
u64 key_of(u64 guild, u64 user) { return guild * 1000003ull ^ user; }

Deco decoration_for(u64 guild, u64 user, bool owner, const std::string& shown, bool colored) {
    ULONGLONG now = GetTickCount64();
    u64 k = key_of(guild, user);
    {
        std::lock_guard<std::mutex> lk(g_deco_mu);
        auto it = g_decos.find(k);
        if (it != g_decos.end() && now - it->second.at < 3000 && it->second.gen == cinder_deco_gen() && it->second.shown == shown && it->second.colored == colored) return it->second;
    }
    std::string text, name;
    int32_t rgb = -1;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_member_decoration(guild, user, owner, text) && cinder_js_row_name(guild, 0, user, shown, name) &&
                 (!g_color_on || g_color_failed || cinder_js_row_color(guild, user, shown, colored, &rgb));
    std::lock_guard<std::mutex> lk(g_deco_mu);
    if (!asked) {
        auto it = g_decos.find(k);
        cinder_deco_missed(it != g_decos.end() ? it->second.gen : 0);
        return it != g_decos.end() ? it->second : Deco{};
    }
    if (g_decos.size() > 4000) g_decos.clear();
    limit_row_decoration(text);
    limit_row_decoration(name);
    return g_decos[k] = {text, now, gen, shown, name, colored, rgb};
}

// name_readable's answer per colour and background: it searches, and rows are drawn again and again.
std::unordered_map<u64, NameHsl> g_readable;   // (under g_deco_mu)
NameHsl readable_for(uint32_t rgb, uint32_t background) {
    const u64 key = (u64)rgb << 32 | background;
    std::lock_guard<std::mutex> lk(g_deco_mu);
    if (auto it = g_readable.find(key); it != g_readable.end()) return it->second;
    if (g_readable.size() >= 4000) g_readable.clear();
    return g_readable[key] = name_readable(rgb, background);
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
    std::string name;
    if (!smol_text(p + kName, name)) return;
    RowColor theirs{};
    const bool colors = g_color_on && !g_color_failed;
    if (colors && !read_color(p, theirs)) {
        g_color_failed = true;
        vp_log("member row: unexpected name colour (%u), plugins' colours off", theirs.set);
        theirs = {};
    }
    const Deco deco = decoration_for(guild, user, p[kIsOwner] == 1, name, theirs.set == 1);
    if (colors && !g_color_failed && deco.rgb > 0) {
        // As above a message, so that a person has one colour in both places.
        const NameHsl c = readable_for((uint32_t)deco.rgb, themes_token(modal_app(), "chat-background-default", 0x323339ff) >> 8);
        const RowColor ours{1, c.h, c.s, c.l, theirs.set ? theirs.a : 1.0f};
        memcpy(p + kColor, &ours, sizeof ours);
    }
    if (deco.text.empty() && deco.name.empty()) return;
    if (!deco.name.empty()) name = deco.name;
    if (!deco.text.empty()) name += "  " + deco.text;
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
    if (props < 0x10000) return;
    uint8_t* p = (uint8_t*)props;
    // The offsets are fixed, not from the map: on a build where the row changed, these reads may leave it.
    u64 guild = 0, user = 0;
    uint8_t is_owner = 0xff;
    if (!guarded_copy(&guild, p + kGuild, 8) || !guarded_copy(&user, p + kUser, 8) || !guarded_copy(&is_owner, p + kIsOwner, 1)) return;
    if (!snowflake(guild) || !snowflake(user) || is_owner > 1) return;
    if (which != 1) {   // rows a and c: not seen drawn yet, so their layout is unchecked; log only
        static std::atomic<bool> seen[3];
        if (!seen[which].exchange(true)) vp_log("member row: variant %c drawn (guild %llu, user %llu)", "abc"[which], (unsigned long long)guild, (unsigned long long)user);
        return;
    }
    if (cinder_plugin_enabled("ForceOwnerCrown", false)) {
        u64 owner = owner_of(guild);
        if (owner) p[kIsOwner] = owner == user;
    }
    decorate(p, guild, user);
}

// The list is in a view of its own, which gpui draws as it was until somebody says it changed (App::notify, ui/modal.cpp).
// What a plugin changed says that to nobody, and a refresh of all windows did not build the rows again either (seen on
// 2.0.102170), nor did telling the entities the rows read, which are not views. So the view's own id is kept: it is in the
// Context its render gets, after the App.
using view_t = void* (__fastcall*)(void* self, void* cx);
view_t g_view;
void* __fastcall view_hook(void* self, void* cx) {
    u64 id;
    if (guarded_copy(&id, (const uint8_t*)cx + 8, sizeof id)) modal_note_member_list(id);
    return g_view(self, cx);
}

// The view makes its list anew then, but the list keeps the rows it has while its key is the same: no row was asked about
// (seen on 2.0.102170). So it gets another key when what plugins show changed. Where it is scrolled to stays, as the view
// has that.
RowsKey g_rows_key;
constexpr char kRowsName[] = "member-list-rows";
using rows_t = void* (__fastcall*)(void* out, const char* key, size_t n, u64 count, void* heights);
rows_t g_rows;
void* __fastcall rows_hook(void* out, const char* key, size_t n, u64 count, void* heights) {
    uint64_t wait;
    const uint32_t number = g_rows_key.take(GetTickCount64(), wait);
    if (wait) modal_refresh_views_in((uint32_t)wait);
    if (!number || n != sizeof kRowsName - 1 || memcmp(key, kRowsName, n)) return g_rows(out, key, n, count, heights);
    const std::string mine = kRowsName + ("-" + std::to_string(number));   // (copied in there)
    return g_rows(out, mine.data(), mine.size(), count, heights);
}

u64 __fastcall h0(ARGS12) { before(0, a2); return g_o[0](PASS12); }
u64 __fastcall h1(ARGS12) { before(1, a2); return g_o[1](PASS12); }
u64 __fastcall h2(ARGS12) { before(2, a2); return g_o[2](PASS12); }
}  // namespace

// From any thread: what plugins show in rows changed, in a way that can't wait for Phoenix to build them again itself.
void member_rows_changed() { g_rows_key.changed(); }
// Whether plugins' colours are in ("color.memberRow").
bool member_row_colors_on() { return g_color_on && !g_color_failed && g_o[1]; }
bool member_row_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    void* hs[3] = {(void*)&h0, (void*)&h1, (void*)&h2};
    int ok = 0;
    for (int i = 0; i < 3; i++) {
        uint8_t* p = cinder_symbol_opt(kRows[i]);
        if (!p) { vp_log("member row: %s not found", kRows[i]); continue; }
        if (i == 1 && !(g_color_on = copies_color(p)))   // looked at before the hook changes its first bytes
            vp_log("member row: the name's colour is not where it was, plugins' colours off");
        MH_STATUS st = MH_CreateHook(p, hs[i], (void**)&g_o[i]);
        if (st == MH_OK) st = cinder_enable_hook(p);
        if (st == MH_OK) ok++; else vp_log("member row: %s %s", kRows[i], MH_StatusToString(st));
    }
    vp_log("member row: %d/3 hooks", ok);
    if (!cinder_symbol_opt("member_list_view") || !cinder_hook("member_list_view", (void*)&view_hook, (void**)&g_view))
        vp_log("member row: the list's view not found, what plugins add shows when Phoenix builds a row again");
    else if (!cinder_symbol_opt("member_list_rows") || !cinder_hook("member_list_rows", (void*)&rows_hook, (void**)&g_rows))
        vp_log("member row: the list's rows not found, what plugins add to one shows when Phoenix builds it again");
    return ok > 0;
}
