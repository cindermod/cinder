// AlwaysTrust: links open without the "Leaving Discord" dialog, and links to a file type that can
// run code open without the "Potential Dangerous Download" warning, as Vencord's makes
// `isTrustedDomain` answer true and the suspicious download check answer null.
//
// Phoenix (both found by the patcher, both optional: a build without one keeps Phoenix's dialog):
// - masked_link_trusted (0xf132af3 on 2.0.101321, 0x109ba8f2 on 2.0.101652, 0x1121867c on
//   2.0.101989), trusted(ctx, url, url_len) -> bool (al): the MaskedLinkStore's trusted-domain
//   lookup. It only reads the store. Two callers: getOnClick, which sorts a clicked link (open, or
//   the dialog first), and the dialog's own "trust this domain", which adds the domain to the set
//   unless it is already there. While `domain` is on, the hook answers true to getOnClick only (its
//   call's return address is masked_link_trusted_ret); the dialog's caller keeps Phoenix's answer,
//   so a domain trusted from the dialog is still saved. Without the return address the hook is not
//   installed.
// - masked_link_download_warning (0xaec3480 / 0xe2d5b80 / 0xe8325d0), check(out, url, url_len):
//   writes Some(the warning) to *out for a link to a file that can run code, None (-1 in the first
//   qword) otherwise, and returns out. It decides from the url alone. Its six callers each read
//   that first qword for None. While `file` is on, the hook writes None only for the two a user's
//   click makes: getOnClick's (masked_link_download_ret: chat links, embeds, link buttons, menus)
//   and the attachment link classifier's (masked_link_download_attachment_ret: the attachment
//   link's click and markup's attachment link rule). The others get Phoenix's own answer and act
//   on it themselves: Activities' RPC link requests (0x123b5c93 on 2.0.101989) take their own
//   suspicious-link branch, the video player's tile action (0xe40bc03) declines the link, and the
//   workspace's link opening keeps its own handling. Neither of the first two reaches getOnClick or
//   the classifier through direct calls. This is a deliberate difference from Vencord's, which drops the check
//   everywhere: an embedded app opening an .exe link without a warning is not worth the parity. A
//   return address not found on a build leaves the check on that path; with neither, the hook is
//   not installed.
// Neither hook skips anything that records state: trusting a domain from the dialog, and its
// analytics, are in the dialog's own handlers, which keep Phoenix's answers.
#include <windows.h>
#include <intrin.h>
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
uint8_t* g_trusted_ret = nullptr;  // getOnClick's call: the one caller answered
uint8_t* g_download_ret = nullptr;             // getOnClick's call of the download check
uint8_t* g_download_attachment_ret = nullptr;  // the attachment link classifier's

bool on(const char* key) {
    return cinder_plugin_enabled("AlwaysTrust", false) && cinder_setting_bool("AlwaysTrust", key, true);
}

bool __fastcall trusted_hook(void* ctx, const char* url, uintptr_t url_len) {
    if ((uint8_t*)_ReturnAddress() == g_trusted_ret && on("domain")) return true;
    return g_orig_trusted(ctx, url, url_len);
}

void* __fastcall download_hook(void* out, const char* url, uintptr_t url_len) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    if ((from == g_download_ret || from == g_download_attachment_ret) && on("file")) {
        *(uint64_t*)out = ~0ull;  // None
        return out;
    }
    return g_orig_download(out, url, url_len);
}

void hook(uint8_t* exe, const char* sym, const char* what, void* detour, void** orig) {
    uint8_t* fn = cinder_symbol_opt(sym);
    if (!fn) { vp_log("AlwaysTrust: %s is not found on this build", what); return; }
    MH_STATUS st = MH_CreateHook(fn, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("AlwaysTrust: %s hook @ +%#llx: %s", what, (unsigned long long)(fn - exe), MH_StatusToString(st));
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    g_trusted_ret = cinder_symbol_opt("masked_link_trusted_ret");
    if (g_trusted_ret)
        hook(exe, "masked_link_trusted", "the trusted domain check", (void*)&trusted_hook, (void**)&g_orig_trusted);
    else
        vp_log("AlwaysTrust: where a link asks if it is trusted is not found on this build");
    g_download_ret = cinder_symbol_opt("masked_link_download_ret");
    g_download_attachment_ret = cinder_symbol_opt("masked_link_download_attachment_ret");
    if (!g_download_ret) vp_log("AlwaysTrust: a link's download warning call is not found; links keep the warning");
    if (!g_download_attachment_ret)
        vp_log("AlwaysTrust: an attachment's download warning call is not found; attachment links keep the warning");
    if (g_download_ret || g_download_attachment_ret)
        hook(exe, "masked_link_download_warning", "the suspicious download check", (void*)&download_hook,
             (void**)&g_orig_download);
}
#else
void start() { vp_log("AlwaysTrust: Windows only for now, off on this platform"); }
#endif

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: the checks' arguments, the bool result and the Option's None (-1 in its first qword).
// Compared on 2.0.101321, 2.0.101652 and 2.0.101989: the same code and callers.
static NativePatch reg{"AlwaysTrust", start, true};
