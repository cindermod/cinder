// AlwaysTrust: links open without the "Leaving Discord" dialog, and links a user clicks to a file
// type that can run code open without the "Potential Dangerous Download" warning, as Vencord's
// makes `isTrustedDomain` answer true and the suspicious download check answer null.
//
// Phoenix (all found by the patcher, all optional: a build without one keeps Phoenix's dialog or
// warning on that path):
// - masked_link_trusted (0xf132af3 on 2.0.101321, 0x109ba8f2 on 2.0.101652, 0x1121867c on
//   2.0.101989), trusted(ctx, url, url_len) -> bool (al): the MaskedLinkStore's trusted-domain
//   lookup. It only reads the store. Two callers: getOnClick, which sorts a link (open, or the
//   dialog first), and the dialog's own "trust this domain", which adds the domain to the set
//   unless it is already there. While `domain` is on, the hook answers true to getOnClick only (its
//   call's return address is masked_link_trusted_ret), so getOnClick acts as if every domain were
//   in the user's trusted list; the dialog's caller keeps Phoenix's answer, so a domain trusted
//   from the dialog is still saved. Without the return address the hook is not installed.
// - masked_link_download_warning (0xaec3480 / 0xe2d5b80 / 0xe8325d0), check(out, url, url_len)
//   -> out: writes Some(the warning, 24 bytes) to *out for a link to a file that can run code,
//   None (-1 in the first qword) otherwise. It decides from the url alone. While `file` is on, the
//   hook writes a full None (-1, 0, 0) only for a link a user clicked in chat:
//   - getOnClick's call (masked_link_download_ret: chat links, embeds, link buttons, menus), and
//     only when the chat link click is two frames up (masked_link_click_classify_ret). getOnClick
//     is also asked by the link warning modal (0x8d2bae3 on 2.0.101989), which other paths hand a
//     link to: the workspace's open-URL handler does on a suspicious link, and Activities' link
//     requests may. Those reach getOnClick without the click on the stack, so they keep the
//     warning.
//   - the attachment link classifier's call (masked_link_download_attachment_ret), only when the
//     attachment link's click is one frame up (masked_link_attachment_click_ret): the click acts on
//     its own classifier call. Markup's attachment link rule, which classifies at layout, keeps
//     Phoenix's answer.
//   The stack is walked (8 frames) only on those two return addresses, and a stack that can't be
//   walked that far keeps the warning. patcher/tests/test_build_scans.py (FRAME_RULES) checks the
//   frame distances on each build.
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
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/log.h"

namespace {

#ifdef _WIN32
using trusted_t = bool(__fastcall*)(void*, const char*, uintptr_t);
using download_t = void*(__fastcall*)(void*, const char*, uintptr_t);
trusted_t g_orig_trusted = nullptr;
download_t g_orig_download = nullptr;
uint8_t* g_trusted_ret = nullptr;              // getOnClick's call: the one caller answered
uint8_t* g_download_ret = nullptr;             // getOnClick's call of the download check
uint8_t* g_click_classify_ret = nullptr;       // the chat link click's call of getOnClick's caller
uint8_t* g_download_attachment_ret = nullptr;  // the attachment link classifier's
uint8_t* g_attachment_click_ret = nullptr;     // the attachment link click's call of the classifier
std::atomic<bool> g_logged_domain{false}, g_logged_domain_off{false}, g_logged_other{false};
std::atomic<bool> g_logged_file{false}, g_logged_kept{false};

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

bool __fastcall trusted_hook(void* ctx, const char* url, uintptr_t url_len) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    if (from == g_trusted_ret) {
        if (settings() & kDomain) {
            log_once(g_logged_domain, "AlwaysTrust: domain: getOnClick's trusted check answered yes (+%#llx; once)",
                     from);
            return true;
        }
        log_once(g_logged_domain_off, "AlwaysTrust: domain: getOnClick asked (+%#llx), domain or the plugin off", from);
    } else {
        log_once(g_logged_other, "AlwaysTrust: domain: trusted check asked from +%#llx, Phoenix answers", from);
    }
    return g_orig_trusted(ctx, url, url_len);
}

// Whether the frame `up` above the one returning to `ret` returns to `want`: for getOnClick's call
// (up 2: getOnClick's caller, the classifier, then the chat link click) and the attachment
// classifier's (up 1: the attachment link click). 8 frames are captured: this helper, the hook,
// then Phoenix's. A stack that can't be walked that far answers no, and the warning stays.
__declspec(noinline) bool frame_above(uint8_t* ret, int up, uint8_t* want) {
    void* frames[8];
    USHORT n = RtlCaptureStackBackTrace(0, 8, frames, nullptr);
    for (USHORT i = 0; i + up < n; i++)
        if ((uint8_t*)frames[i] == ret) return (uint8_t*)frames[i + up] == want;
    return false;
}

void* __fastcall download_hook(void* out, const char* url, uintptr_t url_len) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    bool chat = from == g_download_ret && g_click_classify_ret;
    bool attachment = from == g_download_attachment_ret && g_attachment_click_ret;
    if ((chat || attachment) && (settings() & kFile)) {
        bool clicked = chat ? frame_above(from, 2, g_click_classify_ret) : frame_above(from, 1, g_attachment_click_ret);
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
    g_trusted_ret = cinder_symbol_opt("masked_link_trusted_ret");
    if (g_trusted_ret)
        cinder_hook("masked_link_trusted", (void*)&trusted_hook, (void**)&g_orig_trusted);
    else
        vp_log("AlwaysTrust: where a link asks if it is trusted is not found on this build");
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
