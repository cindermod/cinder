// AlwaysTrust: links open without the "Leaving Discord" dialog, and links a user clicks to a file
// type that can run code open without the "Potential Dangerous Download" warning, as Vencord's
// makes `isTrustedDomain` answer true and the suspicious download check answer null.
//
// Phoenix (all found by the patcher, all optional: a build without one keeps Phoenix's dialog or
// warning on that path):
// - masked_link_domain_trusted: the trusted-domain check getOnClick asks for an http(s) link
//   (a no means the "Leaving Discord" dialog). check(ctx, url, url_len) -> al on 2.0.101321
//   (0xf132833) and 2.0.101652 (0x109ba5a8), called once by getOnClick; on 2.0.101989 (0x10c2b619)
//   check(ctx, url, url_len, key) -> al, a lookup taking the key function, called twice. Its other
//   caller is the dialog's domain save ("Trust example.com links from now on"), which saves the
//   domain unless the check says it is already there. While `domain` is on, the hook answers yes
//   only to getOnClick's calls (masked_link_domain_trusted_ret, _ret2 on 2.0.101989), so getOnClick
//   acts as if every domain were in the user's trusted list; the save keeps Phoenix's answer, so a
//   domain trusted from the dialog is still saved. Without a return address the hook is not
//   installed. (getOnClick's other trust check, for links whose scheme isn't http(s), is the
//   trusted-protocol one, which Vencord leaves alone, and so does this plugin.)
// - masked_link_download_warning (0xaec3480 / 0xe2d5b80 / 0xe8325d0), check(out, url, url_len)
//   -> out: writes Some(the warning, 24 bytes) to *out for a link to a file that can run code,
//   None (-1 in the first qword) otherwise. It decides from the url alone. While `file` is on, the
//   hook writes a full None (-1, 0, 0) only for a link a user clicked in chat:
//   - getOnClick's call (masked_link_download_ret: chat links, embeds, link buttons, menus), and
//     only when the chat link click is above it on the stack (masked_link_click_classify_ret; 2
//     frames up on each build, through getOnClick's one caller, the classifier). getOnClick
//     is also asked by the link warning modal (0x8d2bae3 on 2.0.101989), which other paths hand a
//     link to: the workspace's open-URL handler does on a suspicious link, and Activities' link
//     requests may. Those reach getOnClick without the click on the stack, so they keep the
//     warning.
//   - the attachment link classifier's call (masked_link_download_attachment_ret), only when the
//     attachment link's click is above it (masked_link_attachment_click_ret; 1 frame up): the click acts on
//     its own classifier call. Markup's attachment link rule, which classifies at layout, keeps
//     Phoenix's answer.
//   The stack is walked (10 frames) only on those two return addresses, and the click is looked
//   for among the frames above, not at the exact distance; a stack that can't be walked that far
//   keeps the warning. patcher/tests/test_build_scans.py (FRAME_RULES) checks the call chains on
//   each build.
//   Every other caller gets Phoenix's own answer: Activities' RPC link requests (0x123b5c93) take
//   their own suspicious-link branch, the video player's tile action (0xe40bc03) declines the
//   link, and the workspace's open-URL handler sends it to the modal. This is a deliberate
//   difference from Vencord's, which drops the check everywhere: an embedded app opening an .exe
//   link without a warning is not worth the parity.
// Neither hook skips anything that records state: trusting a domain from the dialog, and its
// analytics, are in the dialog's own handlers, which keep Phoenix's answers.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/log.h"

namespace {

#ifdef _WIN32
using trusted_t = bool(__fastcall*)(void*, const char*, uintptr_t, void*);
using download_t = void*(__fastcall*)(void*, const char*, uintptr_t);
trusted_t g_orig_trusted = nullptr;
download_t g_orig_download = nullptr;
uint8_t* g_domain_ret = nullptr;               // getOnClick's call of the domain check
uint8_t* g_domain_ret2 = nullptr;              // its second call (2.0.101989), or none
uint8_t* g_download_ret = nullptr;             // getOnClick's call of the download check
uint8_t* g_click_classify_ret = nullptr;       // the chat link click's call of getOnClick's caller
uint8_t* g_download_attachment_ret = nullptr;  // the attachment link classifier's
uint8_t* g_attachment_click_ret = nullptr;     // the attachment link click's call of the classifier
std::atomic<bool> g_logged_domain{false}, g_logged_domain_off{false}, g_logged_other{false};
std::atomic<bool> g_logged_file{false}, g_logged_kept{false}, g_logged_stack{false};

// One log line per session for each of these events, so a live check can see what happened.
void log_once(std::atomic<bool>& done, const char* fmt, uint8_t* at) {
    if (done.exchange(true)) return;
    uint8_t* exe = cinder_exe_base();
    vp_log(fmt, (unsigned long long)(at && exe ? at - exe : 0));
}

// The settings, read again only when they change: the attachment classifier runs at layout.
enum : unsigned { kDomain = 1, kFile = 2 };
unsigned settings() {
    static std::atomic<unsigned> gen{~0u}, cached{0};
    unsigned g = cinder_settings_generation();
    if (gen.load(std::memory_order_acquire) != g) {
        unsigned v = 0;
        if (cinder_plugin_enabled("AlwaysTrust", false)) {
            if (cinder_setting_bool("AlwaysTrust", "domain", true)) v |= kDomain;
            if (cinder_setting_bool("AlwaysTrust", "file", true)) v |= kFile;
        }
        cached.store(v, std::memory_order_relaxed);
        gen.store(g, std::memory_order_release);
    }
    return cached.load(std::memory_order_relaxed);
}

// The key argument is 2.0.101989's (the function making the lookup's key); on the builds whose
// check takes three arguments, r9 is passed through unread.
bool __fastcall trusted_hook(void* ctx, const char* url, uintptr_t url_len, void* key) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    if (from == g_domain_ret || (g_domain_ret2 && from == g_domain_ret2)) {
        if (settings() & kDomain) {
            log_once(g_logged_domain, "AlwaysTrust: domain: getOnClick's trusted domain check answered yes (+%#llx; once)",
                     from);
            return true;
        }
        log_once(g_logged_domain_off, "AlwaysTrust: domain: getOnClick asked (+%#llx), domain or the plugin off", from);
    } else {
        log_once(g_logged_other, "AlwaysTrust: domain: trusted domain check asked from +%#llx, Phoenix answers", from);
    }
    return g_orig_trusted(ctx, url, url_len, key);
}

// Whether `want` is among the frames above the one returning to `ret`: the chat link click above
// getOnClick's call (2 frames up on each build, through getOnClick's one caller), the attachment
// link click above the classifier's (1 up). Searched within the frames captured rather than at
// the exact distance, so a shim frame between them doesn't turn it off; it is still only the
// click's own dynamic extent. 10 frames are captured: this helper, the hook, then Phoenix's. A
// stack that can't be walked that far answers no, and the warning stays. The first time, the
// captured frames are logged (exe RVAs, or "-" for a frame outside Discord.exe).
__declspec(noinline) bool frame_above(uint8_t* ret, uint8_t* want) {
    void* frames[10];
    USHORT n = RtlCaptureStackBackTrace(0, 10, frames, nullptr);
    if (!g_logged_stack.exchange(true)) {
        uint8_t* exe = cinder_exe_base();
        char line[256];
        int len = snprintf(line, sizeof line, "AlwaysTrust: file: stack at +%#llx (%u frames):",
                           (unsigned long long)(ret - exe), (unsigned)n);
        for (USHORT i = 0; i < n && len > 0 && len < (int)sizeof line - 20; i++) {
            uint8_t* f = (uint8_t*)frames[i];
            len += f >= exe && f < exe + 0x20000000
                       ? snprintf(line + len, sizeof line - len, " +%#llx", (unsigned long long)(f - exe))
                       : snprintf(line + len, sizeof line - len, " -");
        }
        vp_log("%s", line);
    }
    for (USHORT i = 0; i < n; i++) {
        if ((uint8_t*)frames[i] != ret) continue;
        for (USHORT j = i + 1; j < n; j++)
            if ((uint8_t*)frames[j] == want) return true;
        return false;
    }
    return false;
}

void* __fastcall download_hook(void* out, const char* url, uintptr_t url_len) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    bool chat = from == g_download_ret && g_click_classify_ret;
    bool attachment = from == g_download_attachment_ret && g_attachment_click_ret;
    if ((chat || attachment) && (settings() & kFile)) {
        bool clicked = frame_above(from, chat ? g_click_classify_ret : g_attachment_click_ret);
        if (clicked) {
            log_once(g_logged_file, "AlwaysTrust: file: a clicked link's download warning skipped (+%#llx; once)", from);
            uint64_t* o = (uint64_t*)out;  // a full None: -1, and no stale pointer or length after it
            o[0] = ~0ull;
            o[1] = 0;
            o[2] = 0;
            return out;
        }
        log_once(g_logged_kept, "AlwaysTrust: file: not from a click (+%#llx), the warning stays (once)", from);
    }
    return g_orig_download(out, url, url_len);
}

void start() {
    if (!cinder_exe_base()) return;
    g_domain_ret = cinder_symbol_opt("masked_link_domain_trusted_ret");
    g_domain_ret2 = cinder_symbol_opt("masked_link_domain_trusted_ret2");
    if (g_domain_ret)
        cinder_hook("masked_link_domain_trusted", (void*)&trusted_hook, (void**)&g_orig_trusted);
    else
        vp_log("AlwaysTrust: where a link asks if its domain is trusted is not found on this build");
    g_download_ret = cinder_symbol_opt("masked_link_download_ret");
    g_click_classify_ret = cinder_symbol_opt("masked_link_click_classify_ret");
    g_download_attachment_ret = cinder_symbol_opt("masked_link_download_attachment_ret");
    g_attachment_click_ret = cinder_symbol_opt("masked_link_attachment_click_ret");
    if (!g_download_ret || !g_click_classify_ret)
        vp_log("AlwaysTrust: a chat link's download warning call is not found; chat links keep the warning");
    if (!g_download_attachment_ret || !g_attachment_click_ret)
        vp_log("AlwaysTrust: an attachment's download warning call is not found; attachment links keep the warning");
    if ((g_download_ret && g_click_classify_ret) || (g_download_attachment_ret && g_attachment_click_ret))
        cinder_hook("masked_link_download_warning", (void*)&download_hook, (void**)&g_orig_download);
}
#else
void start() { vp_log("AlwaysTrust: Windows only for now, off on this platform"); }
#endif

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: the checks' arguments, the bool result and the Option's None (-1 in its first qword).
// Compared on 2.0.101321, 2.0.101652 and 2.0.101989: the same code and callers.
static NativePatch reg{"AlwaysTrust", start, true};
