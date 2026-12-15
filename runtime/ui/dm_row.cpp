// Direct message list rows: the MemberListDecorators API for DMs (props.type "dm", text only).
//
// Phoenix (2.0.101321) renders each DM row with DmRowView's render (0x162db85, dm_row_view.rs):
// (out, &DmRowView, ...). The view holds the DM channel id at +0x18 and the recipient's user id at
// +0x28 (checked live; a group DM has no single recipient). The shown name is not stored in the view:
// render clones it into a text element it builds on its stack and passes by pointer to a text
// builder (0x78970fc: out, &text, &style; 5 callers). That element's ElementId has the key
// "dm-name" (a static SmolStr at +0x90) and the name SmolStr follows at +0xa8.
//
// Only that branch is decorated. Render takes it when 0x8376391(view) is true; checked live on a DM
// whose user has a display name style. The other rows (seen: a bot and Discord's system DM) take
// another branch whose visible name was not found: replacing the name passed to 0x666ae88 (key
// "dm"), 0xf91bba3 or 0x9665b40 there changed nothing on screen.
//
// While a DM row renders (a thread_local set around the render), the text builder's "dm-name"
// element gets "name  decoration" instead of the name, as in server member rows (ui/member_row.cpp):
// a SmolStr made with Phoenix's SmolStr::new, the old one released. The element is the caller's own
// value, so whoever ends up owning it releases ours.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/smolstr.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_dm_decoration(unsigned long long channel, unsigned long long user, std::string& out);   // core/js.cpp

namespace {
using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn_t = u64(__fastcall*)(ARGS8);

constexpr uintptr_t kRowRva = 0x162db85, kTextRva = 0x78970fc;
const uint8_t kRowHead[16] = {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0xb8,0xa8,0x17,0x00};
const uint8_t kTextHead[16] = {0x55,0x56,0x57,0x53,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45};
constexpr size_t kViewChannel = 0x18, kViewUser = 0x28, kTextKey = 0x90, kTextName = 0xa8;

fn_t g_row_orig = nullptr, g_text_orig = nullptr;
thread_local u64 t_channel = 0, t_user = 0;   // the DM row being rendered on this thread

// ---- (channel) -> text, asked again after 3 s; kept while the JS thread is busy
struct Deco { std::string text; ULONGLONG at; };
std::mutex g_mu;
std::unordered_map<u64, Deco> g_decos;

std::string decoration_for(u64 channel, u64 user) {
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_decos.find(channel);
        if (it != g_decos.end() && now - it->second.at < 3000) return it->second.text;
    }
    std::string text;
    bool asked = cinder_js_dm_decoration(channel, user, text);
    std::lock_guard<std::mutex> lk(g_mu);
    if (!asked) { auto it = g_decos.find(channel); return it != g_decos.end() ? it->second.text : std::string(); }
    if (g_decos.size() > 2000) g_decos.clear();
    if (text.size() > 200) {   // cut on a UTF-8 character boundary
        size_t cut = 200;
        while (cut > 0 && (uint8_t(text[cut]) & 0xc0) == 0x80) cut--;
        text.resize(cut);
    }
    g_decos[channel] = {text, now};
    return text;
}

// The text of a SmolStr (tags 0..23 inline, 24 static, 25 Arc<str>), or false for another shape.
bool smol_text(const uint8_t* s, std::string& out) {
    uint8_t tag = s[0];
    if (tag <= 23) { out.assign((const char*)s + 1, tag); return true; }
    if (tag == 24 || tag == 25) {
        const char* p = *(const char* const*)(s + 8);
        size_t n = *(const size_t*)(s + 16);
        if (!p || n > 1000) return false;
        if (tag == 25) p += 16;
        out.assign(p, n);
        return true;
    }
    return false;
}

// A static SmolStr (tag 24) holding exactly `want`.
bool is_static(const uint8_t* key, const char* want, size_t n) {
    __try {
        if (key[0] != 24 || *(const u64*)(key + 16) != n) return false;
        return memcmp(*(const char* const*)(key + 8), want, n) == 0;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Replaces the name SmolStr at `slot` (owned by the caller's element) with "name  decoration".
void decorate(uint8_t* slot) {
    std::string deco = decoration_for(t_channel, t_user);
    if (deco.empty()) return;
    std::string name;
    if (!smol_text(slot, name)) return;
    name += "  ";
    name += deco;
    alignas(8) uint8_t fresh[24];
    if (!cinder_smolstr_make(fresh, name.data(), name.size())) return;
    std::string back;
    if (!smol_text(fresh, back) || back != name) {
        cinder_smolstr_drop(fresh);
        return;
    }
    cinder_smolstr_drop(slot);
    memcpy(slot, fresh, 24);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("dm row: decorators on a DM name (%zu bytes)", name.size());
}

u64 __fastcall text_hook(ARGS8) {
    if (t_channel && a2 > 0x10000 && is_static((const uint8_t*)a2 + kTextKey, "dm-name", 7)) decorate((uint8_t*)a2 + kTextName);
    return g_text_orig(PASS8);
}


bool read_ids(const uint8_t* view, u64* channel, u64* user) {
    __try {
        *channel = *(const u64*)(view + kViewChannel);
        *user = *(const u64*)(view + kViewUser);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall row_hook(ARGS8) {
    u64 channel = 0, user = 0;
    if (a2 < 0x10000 || !read_ids((const uint8_t*)a2, &channel, &user) || channel < (1ull << 32)) return g_row_orig(PASS8);
    u64 pc = t_channel, pu = t_user;
    t_channel = channel;
    t_user = user < (1ull << 32) ? 0 : user;
    u64 r = g_row_orig(PASS8);
    t_channel = pc;
    t_user = pu;
    return r;
}

uint8_t* find(uint8_t* exe, const char* sym, uintptr_t rva, const uint8_t (&head)[16]) {
    uint8_t* p = cinder_symbol_opt(sym);
    if (!p && memcmp(exe + rva, head, sizeof head) == 0) p = exe + rva;
    return p;
}

}  // namespace

bool dm_row_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* row = find(exe, "dm_row_render", kRowRva, kRowHead);
    uint8_t* text = find(exe, "dm_row_text", kTextRva, kTextHead);
    if (!row || !text) { vp_log("dm row: renderer not found on this build, DM decorators off"); return false; }
    MH_STATUS st = MH_CreateHook(text, (void*)&text_hook, (void**)&g_text_orig);
    if (st == MH_OK) st = MH_EnableHook(text);
    if (st == MH_OK) st = MH_CreateHook(row, (void*)&row_hook, (void**)&g_row_orig);
    if (st == MH_OK) st = MH_EnableHook(row);
    vp_log("dm row: hooks @ +%#llx / +%#llx: %s", (unsigned long long)(row - exe), (unsigned long long)(text - exe), MH_StatusToString(st));
    return st == MH_OK;
}
