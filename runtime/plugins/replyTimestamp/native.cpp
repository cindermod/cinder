// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ReplyTimestamp: the replied-to message's time on reply previews, "Name [6:39 PM]", as Vencord's. The name before it may
// be another plugin's (messageReplyName: EditUsers, ShowMeYourName), also while ReplyTimestamp is off.
//
// Phoenix (2.0.101321) builds a message's reply preview in reply_quote (0xad3f4b3)(out, props, ...), since canary 2.0.102307
// also in a second copy of it, reply_quote_b:
// out is the preview's props, written in full in one block before it is drawn (lazily, later).
// Checked live: out+0x00 1 when the author is known (0 for a deleted original), out+0x08 author
// id, out+0x18 the replied-to message id, out+0x110 the author name as Arc<str> {ptr, len};
// props is the replying Message, its id at +0x1e8. The two out fields come from fields.py
// (reply_ref_id, reply_author_name_len; the same on 2.0.101652). The message id has no anchor in
// reply_quote (its callers read it as `mov r8, [msg + 0x1e8]; mov rdx, [msg + 0x1f0]` on both
// builds), so it is only trusted when it fits: a snowflake newer than the replied-to message and
// not in the future; otherwise the time is formatted against now. After the original returns, the name Arc is swapped for
// "Name [time]" (Phoenix's allocator; the old reference released). Vencord puts the time in its own
// element after the name; here it sits inside the name, so it takes the name's colour.
//
// The time comes from the replied-to message id (a snowflake holds its creation time): "6:39 PM" when
// it is from the same day as the reply, otherwise moment's calendar format ("Yesterday at 6:39 PM",
// "Last Monday at 6:39 PM", "12/01/2026"), in Phoenix's 12/24 hour clock.
//
// Linux (2.0.101989 to 2.0.102204; scanner/src/finders/reply.rs) writes the same block. Its reference is
// an Option whose first word, right before the message id, is 1 when there is one; for none the id's
// place holds whatever was there before, so that word is asked too.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "ui/native_page.h"

#include "core/log.h"
#include "core/hook_batch.h"
int cinder_clock_hours();   // ui/message_header.cpp
bool cinder_js_message_reply_name(uint64_t answered_id, uint64_t author_id, uint64_t reply_id, const std::string& name, std::string& out);   // core/js.cpp

namespace {

using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);
fn_t g_orig = nullptr, g_orig_b = nullptr;
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
Dealloc g_dealloc = nullptr;


int64_t g_ref_id = -1, g_name = -1;   // fields: reply_ref_id, reply_author_name_len - 8
constexpr size_t kAuthorId = 8, kBaseId = 0x1e8;
constexpr u64 kEpoch = 1420070400000ull;

bool snowflake(u64 v) { return v > (1ull << 40) && v < 4000000000000000000ull; }

struct Name { u64 arc, len; };
// SEH-guarded reads (POD only).
bool read_ids(u64 out, u64 props, u64* ref, u64* base, u64* author, Name* name) {
    SEH_TRY {
        if (*(const u64*)out != 1) return false;   // author None: deleted / not loaded (checked live)
#ifdef __linux__
        if (*(const u64*)(out + g_ref_id - 8) != 1) return false;   // no reference
#endif
        *author = *(const u64*)(out + kAuthorId);
        *ref = *(const u64*)(out + g_ref_id);
        *base = props ? *(const u64*)(props + kBaseId) : 0;
        name->arc = *(const u64*)(out + g_name);
        name->len = *(const u64*)(out + g_name + 8);
        if (!snowflake(*ref) || name->arc < 0x10000 || name->len == 0 || name->len > 200) return false;
        // An Arc<str> nobody else holds a weak reference to (the swap below frees it by that size)
        u64 strong = *(const u64*)name->arc, weak = *(const u64*)(name->arc + 8);
        if (strong == 0 || strong > (1ull << 32) || weak != 1) return false;
        const uint8_t* b = (const uint8_t*)(name->arc + 16);
        for (u64 i = 0; i < name->len; i++) if (b[i] == 0) return false;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

SYSTEMTIME local_of(u64 ms) {
    ULARGE_INTEGER u;
    u.QuadPart = (ms + 11644473600000ull) * 10000ull;   // Unix ms -> FILETIME
    FILETIME ft{u.LowPart, u.HighPart}, lft;
    FileTimeToLocalFileTime(&ft, &lft);
    SYSTEMTIME st;
    FileTimeToSystemTime(&lft, &st);
    return st;
}
u64 day_number(const SYSTEMTIME& t) {   // local calendar day, for same-day / yesterday tests
    FILETIME ft;
    SYSTEMTIME d = t; d.wHour = d.wMinute = d.wSecond = d.wMilliseconds = 0;
    SystemTimeToFileTime(&d, &ft);
    return (((u64)ft.dwHighDateTime << 32) | ft.dwLowDateTime) / 864000000000ull;
}
std::string clock(const SYSTEMTIME& t) {
    char b[16];
    if (cinder_clock_hours() == 24) snprintf(b, sizeof b, "%02u:%02u", t.wHour, t.wMinute);
    else snprintf(b, sizeof b, "%u:%02u %s", t.wHour % 12 ? t.wHour % 12 : 12, t.wMinute, t.wHour < 12 ? "AM" : "PM");
    return b;
}
// Vencord: DateUtils.dateFormat(ts, "LT") on the reply's day, else DateUtils.calendarFormat(ts).
std::string format_time(u64 ref_ms, u64 base_ms) {
    static const char* days[] = {"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"};
    SYSTEMTIME r = local_of(ref_ms), b = local_of(base_ms);
    FILETIME nf; GetSystemTimeAsFileTime(&nf);
    u64 now_ms = ((((u64)nf.dwHighDateTime << 32) | nf.dwLowDateTime) / 10000ull) - 11644473600000ull;
    SYSTEMTIME n = local_of(now_ms);
    u64 rd = day_number(r);
    if (rd == day_number(b)) return clock(r);
    u64 nd = day_number(n);
    if (rd == nd) return "Today at " + clock(r);
    if (rd + 1 == nd) return "Yesterday at " + clock(r);
    if (rd < nd && nd - rd < 7) return std::string("Last ") + days[r.wDayOfWeek] + " at " + clock(r);
    char d[16];
    snprintf(d, sizeof d, "%02u/%02u/%04u", r.wMonth, r.wDay, r.wYear);
    return d;
}

std::atomic<int> g_logged{0};

// The plugins' name for the author. Phoenix's UI thread, which does not wait for JS: while that is busy, the answer before.
std::string name_of(u64 ref, u64 author, u64 base, const std::string& name) {
    static std::unordered_map<std::string, std::string> last;   // UI thread
    const std::string key = std::to_string(ref) + ":" + name;
    std::string ours;
    if (!cinder_js_message_reply_name(ref, author, base, name, ours)) {
        auto it = last.find(key);
        return it != last.end() ? it->second : name;
    }
    if (ours.empty()) { last.erase(key); return name; }
    if (last.size() >= 500) last.clear();
    return last[key] = ours;
}

// Phoenix has written the preview into a1, and answered r.
u64 written(u64 r, u64 a1, u64 a2) {
    if (!a1 || !g_dealloc) return r;
    u64 ref = 0, base = 0, author = 0;
    Name name;
    if (!read_ids(a1, a2, &ref, &base, &author, &name)) return r;   // not loaded / deleted / other layout
    u64 ref_ms = (ref >> 22) + kEpoch;
    FILETIME nf; GetSystemTimeAsFileTime(&nf);
    u64 now_ms = ((((u64)nf.dwHighDateTime << 32) | nf.dwLowDateTime) / 10000ull) - 11644473600000ull;
    u64 base_ms = snowflake(base) ? (base >> 22) + kEpoch : 0;
    if (base <= ref || base_ms > now_ms + 60000) base_ms = now_ms, base = 0;   // not the replying message's id
    const std::string was((const char*)(name.arc + 16), (size_t)name.len);
    std::string text = name_of(ref, snowflake(author) ? author : 0, base, was);
    const bool time = cinder_plugin_enabled("ReplyTimestamp", false);
    if (time) text += " [" + format_time(ref_ms, base_ms) + "]";
    if (text == was) return r;
    size_t size = (16 + text.size() + 7) & ~(size_t)7;   // ArcInner<str>: two counters, then the bytes
    uint8_t* arc = (uint8_t*)native_alloc(8, size);
    if (!arc) return r;
    ((u64*)arc)[0] = 1;
    ((u64*)arc)[1] = 1;
    memcpy(arc + 16, text.data(), text.size());
    *(u64*)(a1 + g_name) = (u64)arc;
    *(u64*)(a1 + g_name + 8) = text.size();
    if (InterlockedDecrement64((volatile LONG64*)name.arc) == 0 && InterlockedDecrement64((volatile LONG64*)(name.arc + 8)) == 0)
        g_dealloc((void*)name.arc, (16 + name.len + 7) & ~7ull, 8);
    if (g_logged.fetch_add(1) < 3) vp_log("ReplyTimestamp: a reply shows %s", time ? "the time" : "a plugin's name");
    return r;
}

u64 __fastcall hook(ARGS12) { return written(g_orig(PASS12), a1, a2); }
u64 __fastcall hook_b(ARGS12) { return written(g_orig_b(PASS12), a1, a2); }

void hook_at(uint8_t* p, const char* name, fn_t detour, fn_t* original) {
    MH_STATUS st = MH_CreateHook(p, (void*)detour, (void**)original);
    if (st == MH_OK) st = cinder_enable_hook(p, name);
    vp_log("ReplyTimestamp: hook %s", MH_StatusToString(st));
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    uint8_t* p = cinder_symbol_opt("reply_quote");
    if (!p || !g_dealloc) { vp_log("ReplyTimestamp: reply preview not found on this build"); return; }
    int64_t ref = cinder_field("reply_ref_id", 0x18), len = cinder_field("reply_author_name_len", 0x118);
    if (ref == kNoField || len == kNoField || len < 8) { vp_log("ReplyTimestamp: reply preview fields not found on this build"); return; }
    g_ref_id = ref;
    g_name = len - 8;
    hook_at(p, "reply_quote", &hook, &g_orig);
    if (uint8_t* b = cinder_symbol_opt("reply_quote_b")) hook_at(b, "reply_quote_b", &hook_b, &g_orig_b);
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Portable: every offset of out comes from fields (off without them), the message id is checked.
static NativePatch reg{"ReplyTimestamp", start, true, "text.replyName"};
