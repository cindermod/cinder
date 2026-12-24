// Inline decorations on macOS: the counterparts of ui/message_header.cpp (MessageDecorations: text
// after a message header's time), ui/member_row.cpp (MemberListDecorators and ForceOwnerCrown) and
// core/inline_icons.cpp (the <svg> icons in that text, e.g. PlatformIndicators). See
// docs/mac-ui-abi.md, "Inline decorations".
//
// The hooks run before Phoenix's function and change its arguments in place (pre-hooks): an entry
// stub saves x0..x8 and q0..q7, calls the C side with the saved registers and the caller's stack
// arguments, restores them and branches to the original. So sret (x8), float and stack arguments
// pass through untouched, whatever the function's full signature is.
//
// Symbols (patcher/mac_ui_symbols.py):
//   header_time_build(x0 = message id, ..., stack[1] = &String visible time (moved), ...): the
//     header builder with 19 arguments; argument 10 (the 2nd on the stack) is the time.
//   member_row_a/b/c(x0 = &MemberRowProps, ...; x8 = out): +0x08 guild id, +0x240 name (SmolStr),
//     +0x270 user id, +0x29e is_owner, as on Windows (all three read +0x240, +0x270 and +0x29e).
//   dm_row_render(x0 = &DmRowView: +0x18 DM channel id, x1 = &row: +0x48 name Arc<str> {ArcInner*,
//     len} (owned by the render, which drops it), x2 = Window*, x3 = Context; x8 = out).
//   text_paint(x0 = TextLayout state, w1 = pass, x2 = Window*, x3 = App*).
//   paint_svg(x0 = Window*, x1 = &Bounds<f32>, x2 = &SharedString path (moved), x3 = svg bytes or
//     NULL, x4 = len, x5 = &[f32; 6] transform, x6 = &Hsla, x7 = App*) -> anyhow::Error* or NULL.
// Phoenix's memory is read with mac_safe_read where the layout is not one the hooked code itself
// was seen to use (these hooks run on Phoenix's threads, where the fault guard cannot be armed).
#include "core/session_marker.h"
#include "core/inline_icons.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "platform/mac/guard_mac.h"
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <ctime>
#include <functional>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include "core/log.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
bool cinder_js_message_decoration(uint64_t message_id, std::string& out);   // core/js.cpp
bool cinder_js_member_decoration(unsigned long long guild, unsigned long long user, bool is_owner, std::string& out);
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner);
bool cinder_js_dm_decoration(unsigned long long channel, unsigned long long user, std::string& out);
bool cinder_js_message_author_name(uint64_t message_id, const std::string& name, std::string& out);
void colors_mac_text_state(uint64_t st);   // platform/mac/colors_mac.cpp
void colors_mac_install();

// ---- pre-hook entries ---------------------------------------------------------------------------
using PreFn = void (*)(uint64_t* regs /* x0..x8 */, uint64_t* stack /* the caller's stack arguments */);
extern "C" {
__attribute__((used)) void* cinder_pre_c[16];
__attribute__((used)) void* cinder_pre_orig[16];
void cinder_pre_entries();
void cinder_pre_entries_end();
}

asm(R"(
.text
.p2align 4
.globl _cinder_pre_entries
_cinder_pre_entries:
.irp k, 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15
    sub sp, sp, #0xe0
    stp x29, x30, [sp, #0xd0]
    add x29, sp, #0xd0
    stp x0, x1, [sp]
    stp x2, x3, [sp, #0x10]
    stp x4, x5, [sp, #0x20]
    stp x6, x7, [sp, #0x30]
    str x8, [sp, #0x40]
    stp q0, q1, [sp, #0x50]
    stp q2, q3, [sp, #0x70]
    stp q4, q5, [sp, #0x90]
    stp q6, q7, [sp, #0xb0]
    mov x0, sp
    add x1, sp, #0xe0
    adrp x16, _cinder_pre_c@PAGE
    add x16, x16, _cinder_pre_c@PAGEOFF
    ldr x16, [x16, #(\k * 8)]
    blr x16
    ldp q0, q1, [sp, #0x50]
    ldp q2, q3, [sp, #0x70]
    ldp q4, q5, [sp, #0x90]
    ldp q6, q7, [sp, #0xb0]
    ldp x0, x1, [sp]
    ldp x2, x3, [sp, #0x10]
    ldp x4, x5, [sp, #0x20]
    ldp x6, x7, [sp, #0x30]
    ldr x8, [sp, #0x40]
    ldp x29, x30, [sp, #0xd0]
    add sp, sp, #0xe0
    adrp x16, _cinder_pre_orig@PAGE
    add x16, x16, _cinder_pre_orig@PAGEOFF
    ldr x16, [x16, #(\k * 8)]
    br x16
.endr
.globl _cinder_pre_entries_end
_cinder_pre_entries_end:
)");

namespace {
int g_pre_used = 0;

// Hooks `name` with fn running before it. False if the symbol is missing or the hook failed.
bool pre_hook(const char* name, PreFn fn) {
    if (g_pre_used >= 16) { vp_log("decor: no pre-hook entry left for %s", name); return false; }
    if (!cinder_symbol_opt(name)) { vp_log("decor: %s not in the symbol map", name); return false; }
    size_t step = ((uint8_t*)(void*)&cinder_pre_entries_end - (uint8_t*)(void*)&cinder_pre_entries) / 16;
    int k = g_pre_used;
    cinder_pre_c[k] = (void*)fn;
    void* entry = (uint8_t*)(void*)&cinder_pre_entries + step * k;
    if (!cinder_hook(name, entry, &cinder_pre_orig[k])) { vp_log("decor: hooking %s failed", name); return false; }
    g_pre_used++;
    return true;
}

uint64_t now_ms() {
    return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

template <class T> bool rd(T* out, uint64_t addr) { return addr >= 0x10000 && mac_safe_read(out, (void*)addr, sizeof(T)); }

using Dealloc = void (*)(void* ptr, size_t size, size_t align);
using Alloc = void* (*)(size_t size, size_t align);
Dealloc g_dealloc = nullptr;
Alloc g_alloc = nullptr;

struct Entry { std::string text; uint64_t at = 0; uint32_t gen = 0; };
constexpr uint64_t kTtlMs = 3000;
constexpr size_t kMaxCache = 4000;

// ================================================================================ message header
std::mutex g_hdr_mu;
std::unordered_map<uint64_t, Entry> g_hdr;
std::atomic<bool> g_hdr_failed{false};

std::string message_decoration(uint64_t id) {
    uint64_t now = now_ms();
    {
        std::lock_guard<std::mutex> lk(g_hdr_mu);
        auto it = g_hdr.find(id);
        if (it != g_hdr.end() && now - it->second.at < kTtlMs && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_message_decoration(id, text);
    std::lock_guard<std::mutex> lk(g_hdr_mu);
    if (text == "\x01") return std::string();   // author not known yet: ask again next time
    if (!asked) {
        auto it = g_hdr.find(id);
        return it != g_hdr.end() ? it->second.text : std::string();
    }
    if (g_hdr.size() >= kMaxCache) g_hdr.clear();
    g_hdr[id] = {text, now, gen};
    return text;
}

struct RString { uint64_t cap; char* ptr; uint64_t len; };

bool snowflake_like(uint64_t id) {
    const uint64_t ms = id >> 22;
    const uint64_t now = (uint64_t)time(nullptr) * 1000 - 1420070400000ull;
    return ms > 0 && ms < now + 86400000ull;
}

// Plugins' tooltips (Vencord's Tooltip around a decoration) go under the full date in the time's
// own tooltip, as in ui/message_header.cpp: argument 17, a SmolStr the builder takes over (its
// pointer in a stack slot). Apple's arm64 ABI packs small stack arguments, so the slot is found once:
// the Windows numbering's slot 8 first, then the others, taking the one whose SmolStr holds the
// visible time's "h:mm" and is longer (the full date). It is replaced by one from Phoenix's
// SmolStr::new and the old one released. Anything else turns plugin tooltips in headers off (logged).
std::atomic<int> g_tip_slot{-1};
std::atomic<bool> g_tip_failed{false};

// "h:mm" (or "hh:mm") in a time text, empty if none.
std::string clock_of(const char* text, size_t len) {
    auto dig = [&](size_t i) { return text[i] >= '0' && text[i] <= '9'; };
    for (size_t i = 1; i + 2 < len; i++) {
        if (text[i] != ':' || !dig(i - 1) || !dig(i + 1) || !dig(i + 2)) continue;
        size_t start = i - 1;
        if (start > 0 && dig(start - 1)) start--;
        return std::string(text + start, i + 3 - start);
    }
    return std::string();
}

// A SmolStr's text through mac_safe_read: tag 0..23 inline, 24 static {ptr, len}, 25 Arc<str>.
bool read_smol_safe(uint64_t p, std::string& out) {
    uint8_t b[24];
    if (p < 0x10000 || (p & 7) || !mac_safe_read(b, (void*)p, sizeof b)) return false;
    if (b[0] < 24) { out.assign((const char*)b + 1, b[0]); return true; }
    if (b[0] != 24 && b[0] != 25) return false;
    uint64_t ptr = *(const uint64_t*)(b + 8), len = *(const uint64_t*)(b + 16);
    if (ptr < 0x10000 || len > 512) return false;
    if (b[0] == 25) {
        uint64_t strong = 0;
        if (!mac_safe_read(&strong, (void*)ptr, 8) || strong == 0 || strong > (1ull << 40)) return false;
        ptr += 16;
    }
    out.resize(len);
    return len == 0 || mac_safe_read(&out[0], (void*)ptr, len);
}

void add_tooltip(uint64_t* stack, const std::string& clock, const std::string& tips) {
    if (g_tip_failed.load(std::memory_order_relaxed) || clock.empty()) return;
    std::string tip;
    auto holds_date = [&](int slot) {
        std::string t;
        if (!read_smol_safe(stack[slot], t) || t.size() <= clock.size() + 4 || t.find(clock) == std::string::npos) return false;
        tip = t;
        return true;
    };
    int slot = g_tip_slot.load(std::memory_order_relaxed);
    if (slot < 0) {
        static const int order[] = {8, 7, 9, 6, 10, 5, 4, 3, 2};
        for (int s : order) if (holds_date(s)) { slot = s; break; }
        if (slot < 0) {
            g_tip_failed = true;
            vp_log("header: no argument holds the time's full date, plugin tooltips in message headers off");
            return;
        }
        g_tip_slot = slot;
        vp_log("header: the time's tooltip is stack slot %d", slot);
    } else if (!holds_date(slot)) {
        g_tip_failed = true;
        vp_log("header: the time's tooltip is not in stack slot %d any more, plugin tooltips in message headers off", slot);
        return;
    }
    std::string full = tip + "\n" + utf8_cut(tips, 1000);
    alignas(8) uint8_t ours[24] = {};
    if (!cinder_smolstr_make(ours, full.data(), full.size())) return;
    uint8_t* live = (uint8_t*)stack[slot];
    alignas(8) uint8_t old[24];
    memcpy(old, live, 24);
    memcpy(live, ours, 24);
    cinder_smolstr_drop(old);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("header: plugin tooltip line(s) added to the time's tooltip");
}

// The visible time, argument 10 (stack[1]): a String the builder takes over and frees. Replaced by
// "time  ·  decoration" from Phoenix's allocator; the old buffer is freed with Phoenix's dealloc.
void time_pre(uint64_t* regs, uint64_t* stack) {
    if (g_hdr_failed.load(std::memory_order_relaxed)) return;
    uint64_t id = regs[0];
    if (!snowflake_like(id)) return;
    std::string extra = message_decoration(id);
    if (extra.empty()) return;
    std::string tips;
    if (size_t sep = extra.find('\x1e'); sep != std::string::npos) { tips = extra.substr(sep + 1); extra.resize(sep); }
    uint64_t p = stack[1];
    RString old;
    char time_text[65];
    if (p < 0x10000 || !mac_safe_read(&old, (void*)p, sizeof old) || !old.ptr || old.len == 0 || old.len > 64 ||
        old.len > old.cap || !mac_safe_read(time_text, old.ptr, old.len)) {
        g_hdr_failed = true;
        vp_log("header: unexpected time text layout, message decorations off");
        return;
    }
    bool digit = false;
    for (uint64_t i = 0; i < old.len; i++) digit |= time_text[i] >= '0' && time_text[i] <= '9';
    if (!digit) {   // a time always has digits ("2:41 PM", "14:41", "Today at 2:41 PM")
        g_hdr_failed = true;
        vp_log("header: argument 10 is not a time (%u bytes), message decorations off", (unsigned)old.len);
        return;
    }
    if (!tips.empty()) add_tooltip(stack, clock_of(time_text, old.len), tips);
    if (extra.empty()) return;
    std::string full = std::string(time_text, old.len) + "  \xc2\xb7  " + extra;   // U+00B7 middle dot
    char* buf = (char*)g_alloc(full.size(), 1);
    if (!buf) return;
    memcpy(buf, full.data(), full.size());
    RString ours{full.size(), buf, full.size()};
    memcpy((void*)p, &ours, sizeof ours);
    if (old.cap) g_dealloc(old.ptr, old.cap, 1);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("header: message %llu: %zu bytes added to the time", (unsigned long long)id, full.size() - (size_t)old.len);
}

// ================================================================================ author name
// As ui/message_header.cpp's name hook (ShowMeYourName): header_author_name(x0 = message id, x1 =
// the author name's ArcInner<str>, x2 = its length, both moved in; 10 arguments). A plugin's name
// goes in as a new Arc<str> from Phoenix's allocator (counts 1/1; the producer releases it like
// its own) and the caller's reference to Phoenix's name is released here, as the producer would.
std::mutex g_name_mu;
std::unordered_map<std::string, Entry> g_names;
std::atomic<bool> g_name_failed{false};

std::string author_name_for(uint64_t id, const std::string& name) {
    std::string key = std::to_string(id) + ":" + name;
    uint64_t now = now_ms();
    {
        std::lock_guard<std::mutex> lk(g_name_mu);
        auto it = g_names.find(key);
        if (it != g_names.end() && now - it->second.at < kTtlMs && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_message_author_name(id, name, text);
    std::lock_guard<std::mutex> lk(g_name_mu);
    if (text == "\x01") return std::string();   // author not known yet: ask again next time
    if (!asked) {
        auto it = g_names.find(key);
        return it != g_names.end() ? it->second.text : std::string();
    }
    if (g_names.size() >= kMaxCache) g_names.clear();
    g_names[key] = {text, now, gen};
    return text;
}

void name_pre(uint64_t* regs, uint64_t*) {
    if (g_name_failed.load(std::memory_order_relaxed)) return;
    uint64_t id = regs[0], arc = regs[1], len = regs[2];
    // The producer has a second caller: anything without a message id is left alone.
    if (!snowflake_like(id) || arc < 0x10000 || !len || len > 512) return;
    uint64_t counts[2];
    if (!rd(&counts, arc) || counts[0] == 0 || counts[0] > (1ull << 32) || counts[1] == 0 || counts[1] > (1ull << 32)) {
        g_name_failed = true;
        vp_log("header: unexpected author name layout, plugin author names off");
        return;
    }
    std::string name(len, '\0');
    if (!mac_safe_read(&name[0], (void*)(arc + 16), len)) return;
    std::string ours = author_name_for(id, name);
    if (ours.empty() || ours == name) return;
    size_t size = (16 + ours.size() + 7) & ~(size_t)7;   // ArcInner<str>: two counts, then the bytes
    uint8_t* fresh = (uint8_t*)g_alloc(size, 8);
    if (!fresh) return;
    ((uint64_t*)fresh)[0] = 1;
    ((uint64_t*)fresh)[1] = 1;
    memcpy(fresh + 16, ours.data(), ours.size());
    regs[1] = (uint64_t)fresh;
    regs[2] = ours.size();
    int64_t* old = (int64_t*)arc;
    if (__atomic_sub_fetch(old, 1, __ATOMIC_ACQ_REL) == 0 && __atomic_sub_fetch(old + 1, 1, __ATOMIC_ACQ_REL) == 0)
        g_dealloc(old, (16 + len + 7) & ~7ull, 8);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("header: author name of %llu replaced (%zu bytes)", (unsigned long long)id, ours.size());
}

// ================================================================================ member rows
constexpr size_t kGuild = 0x08, kName = 0x240, kUser = 0x270, kIsOwner = 0x29e, kPropsRead = 0x2a0;

bool snowflake(uint64_t v) { return v > (1ull << 32) && v < (1ull << 62); }

struct Owner { uint64_t id; uint64_t at; };
std::mutex g_owner_mu;
std::unordered_map<uint64_t, Owner> g_owners;

uint64_t owner_of(uint64_t guild) {
    uint64_t now = now_ms();
    std::lock_guard<std::mutex> lk(g_owner_mu);
    auto it = g_owners.find(guild);
    if (it != g_owners.end() && it->second.id && now - it->second.at < 60000) return it->second.id;
    unsigned long long o = 0;
    if (cinder_js_guild_owner(guild, o) && o) g_owners[guild] = {o, now};
    return o ? o : (it != g_owners.end() ? it->second.id : 0);
}

std::mutex g_deco_mu;
std::unordered_map<uint64_t, Entry> g_decos;

std::string member_decoration(uint64_t guild, uint64_t user, bool owner) {
    uint64_t now = now_ms();
    uint64_t k = guild * 1000003ull ^ user;
    {
        std::lock_guard<std::mutex> lk(g_deco_mu);
        auto it = g_decos.find(k);
        if (it != g_decos.end() && now - it->second.at < kTtlMs && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_member_decoration(guild, user, owner, text);
    std::lock_guard<std::mutex> lk(g_deco_mu);
    if (!asked) { auto it = g_decos.find(k); return it != g_decos.end() ? it->second.text : std::string(); }
    if (g_decos.size() > kMaxCache) g_decos.clear();
    if (text.size() > 200) {   // cut on a UTF-8 character boundary
        size_t cut = 200;
        while (cut > 0 && (uint8_t(text[cut]) & 0xc0) == 0x80) cut--;
        text.resize(cut);
    }
    g_decos[k] = {text, now, gen};
    return text;
}

// A SmolStr's text: tag 0..23 inline, 24 static {ptr, len}, 25 Arc<str> {ArcInner*, len}.
bool smol_text(const uint8_t* s, std::string& out) {
    uint8_t tag = s[0];
    if (tag <= 23) { out.assign((const char*)s + 1, tag); return true; }
    if (tag != 24 && tag != 25) return false;
    const char* p = *(const char* const*)(s + 8);
    size_t n = *(const size_t*)(s + 16);
    if (!p || n > 1000) return false;
    if (tag == 25) p += 16;
    out.resize(n);
    return n == 0 || mac_safe_read(&out[0], p, n);
}

std::atomic<bool> g_rows_failed{false};

void row_pre(int which, uint64_t props) {
    if (g_rows_failed.load(std::memory_order_relaxed) || props < 0x10000) return;
    alignas(8) uint8_t p[kPropsRead];
    if (!mac_safe_read(p, (void*)props, sizeof p)) return;
    uint64_t guild = *(const uint64_t*)(p + kGuild), user = *(const uint64_t*)(p + kUser);
    if (!snowflake(guild) || !snowflake(user) || p[kIsOwner] > 1) return;
    static std::atomic<bool> seen[3];
    if (!seen[which].exchange(true)) vp_log("member row: variant %c drawn", "abc"[which]);
    // As on Windows, only b (the server member list) is changed: a and c were not seen drawn, so
    // their guild id at +0x08 is unchecked.
    if (which != 1) return;
    uint8_t* live = (uint8_t*)props;
    if (cinder_plugin_enabled("ForceOwnerCrown", false)) {
        uint64_t owner = owner_of(guild);
        if (owner) live[kIsOwner] = owner == user;
    }
    std::string text = member_decoration(guild, user, live[kIsOwner] == 1);
    if (text.empty()) return;
    std::string name;
    if (!smol_text(p + kName, name)) return;
    name += "  ";
    name += text;
    alignas(8) uint8_t fresh[24];
    if (!cinder_smolstr_make(fresh, name.data(), name.size())) return;
    std::string back;
    if (!smol_text(fresh, back) || back != name) {   // not the layout read above: leave rows alone
        g_rows_failed = true;
        vp_log("member row: unexpected SmolStr (tag %u), decorators off", fresh[0]);
        cinder_smolstr_drop(fresh);
        return;
    }
    cinder_smolstr_drop(live + kName);
    memcpy(live + kName, fresh, 24);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("member row: decorated a row of variant %c (%zu bytes)", "abc"[which], name.size());
}

void row_a(uint64_t* r, uint64_t*) { row_pre(0, r[0]); }
void row_b(uint64_t* r, uint64_t*) { row_pre(1, r[0]); }
void row_c(uint64_t* r, uint64_t*) { row_pre(2, r[0]); }

// ================================================================================ DM list rows
// As ui/dm_row.cpp: the row's name Arc<str> becomes "name  decoration" (a new Arc<str> from
// Phoenix's allocator, counts 1/1; the render drops it with the row) and Phoenix's reference is
// released here. The user id is left to JS (the channel's recipient), so only the channel id is read
// from the view; a wrong id finds no channel and gives no decoration.
std::mutex g_dm_mu;
std::unordered_map<uint64_t, Entry> g_dm;
std::atomic<bool> g_dm_failed{false};

std::string dm_decoration(uint64_t channel) {
    uint64_t now = now_ms();
    {
        std::lock_guard<std::mutex> lk(g_dm_mu);
        auto it = g_dm.find(channel);
        if (it != g_dm.end() && now - it->second.at < kTtlMs && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_dm_decoration(channel, 0, text);
    std::lock_guard<std::mutex> lk(g_dm_mu);
    if (!asked) { auto it = g_dm.find(channel); return it != g_dm.end() ? it->second.text : std::string(); }
    if (g_dm.size() > 2000) g_dm.clear();
    if (text.size() > 200) {
        size_t cut = 200;
        while (cut > 0 && (uint8_t(text[cut]) & 0xc0) == 0x80) cut--;
        text.resize(cut);
    }
    g_dm[channel] = {text, now, gen};
    return text;
}

void dm_pre(uint64_t* regs, uint64_t*) {
    if (g_dm_failed.load(std::memory_order_relaxed)) return;
    uint64_t view = regs[0], row = regs[1], channel = 0;
    if (!rd(&channel, view + 0x18) || !snowflake(channel)) return;
    std::string deco = dm_decoration(channel);
    if (deco.empty()) return;
    uint64_t nm[2], counts[2];
    if (!rd(&nm, row + 0x48) || nm[0] < 0x10000 || nm[1] > 512 || !rd(&counts, nm[0]) ||
        counts[0] == 0 || counts[0] > (1ull << 32) || counts[1] == 0 || counts[1] > (1ull << 32)) {
        g_dm_failed = true;
        vp_log("dm row: unexpected row layout, DM decorators off");
        return;
    }
    std::string name(nm[1], '\0');
    if (nm[1] && !mac_safe_read(&name[0], (void*)(nm[0] + 16), nm[1])) return;
    std::string ours = name + "  " + deco;
    size_t size = (16 + ours.size() + 7) & ~(size_t)7;   // ArcInner<str>: two counts, then the bytes
    uint8_t* arc = (uint8_t*)g_alloc(size, 8);
    if (!arc) return;
    ((uint64_t*)arc)[0] = 1;
    ((uint64_t*)arc)[1] = 1;
    memcpy(arc + 16, ours.data(), ours.size());
    uint64_t* live = (uint64_t*)(row + 0x48);
    live[0] = (uint64_t)arc;
    live[1] = ours.size();
    int64_t* old = (int64_t*)nm[0];   // release Phoenix's reference, as the render would have
    if (__atomic_sub_fetch(old, 1, __ATOMIC_ACQ_REL) == 0 && __atomic_sub_fetch(old + 1, 1, __ATOMIC_ACQ_REL) == 0)
        g_dealloc(old, (16 + nm[1] + 7) & ~7ull, 8);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("dm row: decorators on a DM name (%zu bytes)", ours.size());
}

// ================================================================================ inline icons
// As core/inline_icons.cpp: a decorator's icon is the marker U+2003 EM SPACE, U+E0100+slot, session tag, U+2009
// THIN SPACE in its text; when a TextLayout paints a line holding one, the slot's SVG is painted
// over the marker's room with Window::paint_svg, tinted like the text around it. Images
// (inline_image_marker) are not ported.
using PaintSvg = void* (*)(void* window, const float* bounds, void* path, const uint8_t* svg, size_t len,
                           const float* transform, const float* hsla, void* app);
PaintSvg g_paint = nullptr;

constexpr int kSlots = 240;
struct Slot {
    std::string key, path, svg;
    float hsla[4];
    float size;
};
Slot* g_slots[kSlots];
std::atomic<int> g_count{0};
std::mutex g_icon_mu;
std::atomic<int> g_errors{0}, g_painted{0}, g_bad{0};

void rgb_to_hsla(uint32_t rgba, float out[4]) {
    float r = ((rgba >> 24) & 0xff) / 255.f, g = ((rgba >> 16) & 0xff) / 255.f, b = ((rgba >> 8) & 0xff) / 255.f;
    float a = (rgba & 0xff) / 255.f;
    float mx = fmaxf(r, fmaxf(g, b)), mn = fminf(r, fminf(g, b)), l = (mx + mn) / 2, h = 0, s = 0;
    if (mx != mn) {
        float d = mx - mn;
        s = l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx == r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (mx == g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
    }
    out[0] = h; out[1] = s; out[2] = l; out[3] = a;
}

int marker_at(const uint8_t* t, size_t n, size_t i, size_t* len) {
    if (i + 7 > n || t[i] != 0xE2 || t[i + 1] != 0x80 || t[i + 2] != 0x83) return -1;
    const uint8_t* v = t + i + 3;
    if (v[0] != 0xF3 || v[1] != 0xA0 || v[2] < 0x84 || v[2] > 0x87) return -1;
    uint32_t cp = ((v[0] & 0x07u) << 18) | ((v[1] & 0x3Fu) << 12) | ((v[2] & 0x3Fu) << 6) | (v[3] & 0x3Fu);
    if (cp < 0xE0100 || cp >= 0xE0100 + kSlots) return -1;
    if (!session_marker::matches(t, n, i + 7, session_marker::Icon)) return -1;
    *len = 7 + session_marker::tag(session_marker::Icon).size();
    size_t e = i + *len;
    if (e + 3 <= n && t[e] == 0xE2 && t[e + 1] == 0x80 && t[e + 2] == 0x89) *len += 3;
    return (int)(cp - 0xE0100);
}

struct Draw { float b[4]; int slot; float hsla[4]; };

// Colour of the decoration run (0x5c bytes: +0x48 length, +0x4c Hsla) covering byte `at` of a line.
bool run_color(const uint8_t* line, size_t at, float out[4]) {
    uint64_t runs = *(const uint64_t*)(line + 0x08), nr = *(const uint64_t*)(line + 0x10), pos = 0;
    if (!runs || nr > 4096) return false;
    for (uint64_t k = 0; k < nr; k++) {
        uint8_t r[0x5c];
        if (!mac_safe_read(r, (void*)(runs + k * 0x5c), sizeof r)) return false;
        pos += *(uint32_t*)(r + 0x48);
        if (at < pos) { memcpy(out, r + 0x4c, 16); return true; }
    }
    return false;
}

// Line (0x38): +0x08 runs, +0x10 runs len, +0x18 text SmolStr, +0x30 Arc<WrappedLineLayout>:
// +0x18 Arc<LineLayout> (data at +0x10: +0x08 runs, +0x10 len (0x20 each: +0x08 glyphs, +0x10 len),
// +0x24 width), +0x20 wrap boundaries SmallVec (capacity at +0x30). Glyph 0x18: +0 x, +8 byte index.
int collect_line(const uint8_t* line, float x, float y, float lh, Draw* out, int cap, size_t* rows) {
    *rows = 1;
    uint64_t wl = *(const uint64_t*)(line + 0x30);
    uint8_t w[0x38];
    if (!wl || !mac_safe_read(w, (void*)wl, sizeof w)) return 0;
    uint64_t wcap = *(uint64_t*)(w + 0x30);
    uint64_t nwraps = wcap < 2 ? wcap : *(uint64_t*)(w + 0x28);
    if (nwraps > 4096) return 0;
    *rows = nwraps + 1;
    std::string text;
    if (!smol_text(line + 0x18, text) || text.size() < 7 || text.find("\xE2\x80\x83") == std::string::npos) return 0;
    const uint8_t* t = (const uint8_t*)text.data();
    size_t n = text.size();
    uint64_t ll = *(uint64_t*)(w + 0x18);
    uint8_t l[0x28];
    if (!rd(&l, ll + 0x10)) return 0;
    uint64_t runs = *(uint64_t*)(l + 0x08), nruns = *(uint64_t*)(l + 0x10);
    float width = *(float*)(l + 0x24);
    if (!runs || nruns > 4096) return 0;
    std::vector<uint64_t> wraps(nwraps * 2);
    if (nwraps) {
        uint64_t wp = wcap < 2 ? wl + 0x20 : *(uint64_t*)(w + 0x20);
        if (!mac_safe_read(wraps.data(), (void*)wp, nwraps * 16)) return 0;
    }
    int got = 0;
    for (size_t i = 0; i + 7 <= n && got < cap; i++) {
        size_t mlen;
        int slot = marker_at(t, n, i, &mlen);
        if (slot < 0) continue;
        if (slot >= g_count.load(std::memory_order_acquire)) { i += mlen - 1; continue; }
        float x0 = -1, x1 = -1, row_x = 0;
        size_t row = 0;
        for (uint64_t r = 0; r < nruns && x1 < 0; r++) {
            uint64_t rr[4];
            if (!mac_safe_read(rr, (void*)(runs + r * 0x20), sizeof rr)) return got;
            uint64_t g = rr[1], ng = rr[2];
            if (!g || ng > 100000) return got;
            std::vector<uint8_t> gl(ng * 0x18);
            if (ng && !mac_safe_read(gl.data(), (void*)g, gl.size())) return got;
            for (uint64_t k = 0; k < ng; k++) {
                float gx = *(const float*)&gl[k * 0x18];
                uint64_t idx = *(const uint64_t*)&gl[k * 0x18 + 8];
                if (x0 < 0) {
                    while (row < nwraps && (wraps[row * 2] < r || (wraps[row * 2] == r && wraps[row * 2 + 1] <= k))) {
                        row_x = gx;
                        row++;
                    }
                    if (idx == i) x0 = gx;
                } else if (idx >= i + mlen) { x1 = gx; break; }
            }
        }
        if (x0 < 0) { i += mlen - 1; continue; }
        if (x1 < 0 || x1 < x0) x1 = width;
        float adv = x1 - x0;
        Slot* s = g_slots[slot];
        float size = fminf(adv * 1.12f, lh * 1.08f);   // as core/inline_icons.cpp (kIconOverAdv/Line)
        if (s->size > 0) size = fminf(size, s->size);
        if (!(size >= 4 && size < 200)) { i += mlen - 1; continue; }
        Draw& d = out[got];
        d.b[0] = x + (x0 - row_x) + (adv - size) / 2;
        d.b[1] = y + row * lh + (lh - size) / 2;
        d.b[2] = d.b[3] = size;
        d.slot = slot;
        memcpy(d.hsla, s->hsla, 16);
        if (d.hsla[3] == 0 && !run_color(line, i, d.hsla)) { d.hsla[0] = 0; d.hsla[1] = 0; d.hsla[2] = 0.8f; d.hsla[3] = 1; }
        got++;
        i += mlen - 1;
    }
    return got;
}

// The state's header (+0x30 line count, +0x38 lines inline (count < 2) or {ptr, len}, +0x7c bounds
// valid, +0x80 bounds, +0x90 line height) is what text_paint itself reads (see mac-ui-abi.md).
// The rows a line takes: 1 + its wrap boundaries (read only for lines with a marker, see below).
size_t line_rows(const uint8_t* line) {
    uint64_t wl = *(const uint64_t*)(line + 0x30);
    uint8_t w[0x38];
    if (!wl || !mac_safe_read(w, (void*)wl, sizeof w)) return 1;
    uint64_t wcap = *(uint64_t*)(w + 0x30);
    uint64_t n = wcap < 2 ? wcap : *(uint64_t*)(w + 0x28);
    return n > 4096 ? 1 : n + 1;
}

// Whether a line's text may hold a marker (the EM SPACE it starts with), read in place: the text
// is what text_paint shaped (inline, or {ptr, len} with the bytes 16 further for an Arc<str>).
bool may_hold_marker(const uint8_t* line) {
    uint8_t tag = line[0x18];
    if (tag <= 23) return tag >= 7 && memmem(line + 0x19, tag, "\xE2\x80\x83", 3);
    if (tag != 24 && tag != 25) return false;
    const uint8_t* p = *(const uint8_t* const*)(line + 0x20);
    size_t n = *(const size_t*)(line + 0x28);
    if ((uintptr_t)p < 0x10000 || n < 7 || n > 100000) return false;
    return memmem(tag == 25 ? p + 16 : p, n, "\xE2\x80\x83", 3) != nullptr;
}

// The state and its lines are read directly: text_paint reads the same fields right after (the
// state header at +0x30..+0x90 and the 0x38-byte lines, see mac-ui-abi.md).
int collect(uint64_t st, Draw* out, int cap) {
    uint8_t h[0x98];
    memcpy(h, (const void*)st, sizeof h);
    // text_paint leaves a state whose +0x18 is 2 before reading its lines (0x9fad784), and one
    // without valid bounds (+0x7c bit 0).
    if (*(uint32_t*)(h + 0x18) == 2 || !(*(uint32_t*)(h + 0x7c) & 1)) return 0;
    float x = *(float*)(h + 0x80), y = *(float*)(h + 0x84), lh = *(float*)(h + 0x90);
    if (!(lh > 1 && lh < 500)) return 0;
    uint64_t count = *(uint64_t*)(h + 0x30), lines, n;
    if (count < 2) { lines = st + 0x38; n = count; }
    else { lines = *(uint64_t*)(h + 0x38); n = *(uint64_t*)(h + 0x40); }
    if (n > 1000) return 0;
    int got = 0;
    // Lines before the first marker line need their row count (for y): only multi-line layouts
    // pay for it, and only once a later line turns out to hold a marker.
    int first = -1;
    for (uint64_t i = 0; i < n; i++)
        if (may_hold_marker((const uint8_t*)(lines + i * 0x38))) { first = (int)i; break; }
    if (first < 0) return 0;
    for (int i = 0; i < first; i++) y += (float)line_rows((const uint8_t*)(lines + i * 0x38)) * lh;
    for (uint64_t i = first; i < n && got < cap; i++) {
        const uint8_t* line = (const uint8_t*)(lines + i * 0x38);
        size_t rows = 1;
        got += collect_line(line, x, y, lh, out + got, cap - got, &rows);
        y += (float)rows * lh;
    }
    return got;
}

void text_pre(uint64_t* regs, uint64_t*) {
    if (regs[0] >= 0x10000) colors_mac_text_state(regs[0]);   // name colours, before the icon gates
    if (g_count.load(std::memory_order_relaxed) == 0 || !g_paint) return;
    uint64_t st = regs[0];
    uint8_t pass = (uint8_t)regs[1];
    void* window = (void*)regs[2];
    void* app = (void*)regs[3];
    if (pass == 1 || !window || !app || st < 0x10000) return;
    Draw draws[32];
    int n = collect(st, draws, 32);
    static const float kIdentity[6] = {1, 0, 0, 1, 0, 0};
    for (int i = 0; i < n; i++) {
        Slot* s = g_slots[draws[i].slot];
        uint8_t path[24] = {};
        path[0] = 0x18;   // &'static str: Phoenix keeps the pointer, so the slot's string is never freed
        *(const char**)(path + 8) = s->path.data();
        *(size_t*)(path + 16) = s->path.size();
        void* err = g_paint(window, draws[i].b, path, s->svg.empty() ? nullptr : (const uint8_t*)s->svg.data(),
                            s->svg.size(), kIdentity, draws[i].hsla, app);
        if (err) {
            if (g_errors.fetch_add(1) < 3) vp_log("inline icons: could not draw an icon (%s)", s->svg.empty() ? "Discord's" : "a plugin's");
            (*(void (**)(void*))*(void**)err)(err);   // anyhow::Error: drop through its vtable
        } else if (g_painted.fetch_add(1) == 0) {
            vp_log("inline icons: first icon drawn (%.0fpx at %.0f,%.0f)", draws[i].b[2],
                   draws[i].b[0], draws[i].b[1]);
        }
    }
}
}  // namespace

// core/inline_icons.h
bool inline_icons_available() { return g_paint != nullptr; }

std::string inline_icon_marker(const std::string& path, const std::string& svg, uint32_t rgba, float size) {
    if (!g_paint || (path.empty() && svg.empty())) return "";
    std::string key = path + '\n' + svg + '\n' + std::to_string(rgba) + '\n' + std::to_string((int)(size * 4));
    int slot = -1;
    {
        std::lock_guard<std::mutex> lk(g_icon_mu);
        int n = g_count.load();
        for (int i = 0; i < n; i++) if (g_slots[i]->key == key) { slot = i; break; }
        if (slot < 0) {
            if (n >= kSlots) {
                static bool warned = false;
                if (!warned) { warned = true; vp_log("inline icons: all %d icon slots used, further icons are not drawn", kSlots); }
                return "";
            }
            Slot* s = new Slot();
            s->key = key;
            s->svg = svg;
            s->path = !path.empty() ? path : "cinder/svg/" + std::to_string(std::hash<std::string>{}(svg)) + ".svg";
            if (rgba & 0xff) rgb_to_hsla(rgba, s->hsla);
            else memset(s->hsla, 0, sizeof s->hsla);
            s->size = size;
            g_slots[n] = s;
            g_count.store(n + 1, std::memory_order_release);
            slot = n;
        }
    }
    uint32_t cp = 0xE0100 + slot;
    char m[10] = {'\xE2', '\x80', '\x83',
                  (char)0xF3, (char)(0x80 | ((cp >> 12) & 0x3F)), (char)(0x80 | ((cp >> 6) & 0x3F)), (char)(0x80 | (cp & 0x3F)),
                  '\xE2', '\x80', '\x89'};
    return std::string(m, 7) + session_marker::tag(session_marker::Icon) + std::string(m + 7, 3);
}

void decor_mac_install() {
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    g_alloc = (Alloc)cinder_symbol_opt("rust_alloc");
    if (!g_dealloc || !g_alloc) { vp_log("decor: rust_alloc/rust_dealloc not found, inline decorations off"); return; }
    g_paint = (PaintSvg)cinder_symbol_opt("paint_svg");
    if (!pre_hook("text_paint", &text_pre)) g_paint = nullptr;   // icons and name colours
    vp_log("inline icons: %s", g_paint ? "ready" : "paint_svg or text_paint missing, icons in text are left blank");
    bool hdr = pre_hook("header_time_build", &time_pre);
    vp_log("header: message decorations %s", hdr ? "ready" : "off (header_time_build missing)");
    vp_log("header: plugin author names %s", pre_hook("header_author_name", &name_pre) ? "ready" : "off (header_author_name missing)");
    int rows = pre_hook("member_row_a", &row_a) + pre_hook("member_row_b", &row_b) + pre_hook("member_row_c", &row_c);
    vp_log("member row: %d/3 hooks", rows);
    vp_log("dm row: DM decorators %s", pre_hook("dm_row_render", &dm_pre) ? "ready" : "off (dm_row_render missing)");
    colors_mac_install();
}

// For colors_mac.cpp: the same pre-hook entries (16 in all).
bool decor_pre_hook(const char* name, PreFn fn) { return pre_hook(name, fn); }
