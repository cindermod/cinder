"""The finders' code scans against real Phoenix builds, where they are available.

Each scan (NATIVE_FALLBACKS in phxpatch.py, or the symbol's own finder) must find the same
function on every build it was checked on, whether or not that build's pattern still fits; the
fields derived from code (DERIVED_FIELDS) and the instruction-window fields the plugins read must
come out as the runtime expects; and where a finder must find nothing (a field the runtime takes
its default for, a symbol of a later layout) it must raise.

The Discord.exe files are not in the repo. Name them in CINDER_TEST_PHOENIX, as build=path pairs
separated by os.pathsep (";" on Windows), e.g.

    CINDER_TEST_PHOENIX=101652=C:/phoenix-2.0.101652/Discord.exe;101989=D:/989/Discord.exe

Builds not named there are skipped. One image is loaded at a time (each is ~300 MB). Run with
`python -m pytest patcher/tests/test_build_scans.py` or `python patcher/tests/test_build_scans.py`.
"""
import gc, os, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)

# Per build:
#   symbols  name -> rva, from its scan and from the symbol's resolver (pattern first)
#   absent   symbols whose finder must raise on this build
#   derived  DERIVED_FIELDS name -> value, or None: the finder must raise (the runtime's default)
#   fields   instruction-window fields (FIELDS, then ALT_WINDOWS) -> value, read in the function
#            found above
_PLUGINS_SAME = {"char_counter_remaining": 8, "char_counter_max": 0x30, "char_counter_count": 0x38,
                 "char_counter_flair": 0x40, "dm_update_changed": 0x18}
EXPECTED = {
    "101321": {
        "symbols": {
            "masked_link_domain_trusted": 0xf132833, "masked_link_domain_trusted_ret": 0xf125a73,
            "masked_link_download_warning": 0xaec3480, "masked_link_download_ret": 0xf1258eb,
            "masked_link_download_attachment_ret": 0xf1262d8,
            "masked_link_click_classify_ret": 0x6da6fe7, "masked_link_attachment_click_ret": 0x6efc6fc,
            "char_counter_render": 0x670234f, "dm_order_update": 0xaac8790, "profile_roles_section": 0x12033fd,
            "rtc_panel_text": 0x82506fe, "spotify_auto_pause_poll": 0xf8c0c20,
            "menu_user_collect": 0x152dd21, "menu_profile_actions_build": 0x151bde0,
        },
        # the user menu of item kinds is 2.0.101989's
        "absent": ["message_menu_entry_item", "menu_user_kind_build", "menu_user_build_guild", "menu_user_build_members",
                   "masked_link_domain_trusted_ret2"],
        "derived": {
            "spotify_poll_state": 0x330, "window_modifiers": 0x413e, "listeners_mouse_down": 0x198,
            "listeners_mouse_move": 0x1e0, "app_propagate": 0x5f0, "settings_page_off": 0x65c,
            "settings_prev_off": 0x1d0, "ui_button_size": 0x330, "ui_button_slot": 0x2c0,
            "ui_style_box": 0x410, "ui_element_id": 0x390, "menu_user_by_kind": 0,
            "ui_redraw_msg": 0x405, "ui_redraw_token": 0x1ac8,
            # 2.0.101321's Switch, Select and Button styles have no finder: the runtime's defaults
            "ui_switch_size": None, "ui_switch_inner": None, "ui_switch_slot": None, "ui_select_size": None,
            "ui_select_slot": None, "ui_select_option_size": None, "ui_button_icon": None,
        },
        "fields": dict(_PLUGINS_SAME),
    },
    "101652": {
        "symbols": {
            "masked_link_domain_trusted": 0x109ba5a8, "masked_link_domain_trusted_ret": 0x109ac3bc,
            "masked_link_download_warning": 0xe2d5b80, "masked_link_download_ret": 0x109ac24a,
            "masked_link_download_attachment_ret": 0x109acec2,
            "masked_link_click_classify_ret": 0x71e9344, "masked_link_attachment_click_ret": 0x73248d6,
            "char_counter_render": 0x6bb2d3b, "dm_order_update": 0xb98b4e0, "profile_roles_section": 0x13e9601,
            "rtc_panel_text": 0x8f0a58d, "spotify_auto_pause_poll": 0x1125bc30,
            "ui_switch_new": 0xde9be1b, "ui_button_new": 0x9036a07, "ui_select_new": 0xd48ae97,
            "menu_user_collect": 0x179c243, "menu_profile_actions_build": 0x178aa00,
        },
        # absent by design: inlined since 2.0.101652 (nav_menus.cpp pushes with menu_items_grow and
        # menu_guild_items_grow, makes items with menu_item_new_inner and allocates with ui_alloc_or_oom)
        "absent": ["message_menu_entry_item", "menu_user_kind_build", "menu_user_build_guild", "menu_user_build_members",
                   "menu_item_new_u64", "menu_items_push", "menu_guild_items_push", "rc_alloc",
                   "masked_link_domain_trusted_ret2"],
        "derived": {
            "spotify_poll_state": 0x330, "window_modifiers": 0x413e, "listeners_mouse_down": 0x198,
            "listeners_mouse_move": 0x1e0, "app_propagate": 0x5f0, "settings_page_off": 0x614,
            "settings_prev_off": 0x1c0, "ui_style_box": 0x410, "ui_element_id": 0x390, "menu_user_by_kind": 0,
            "ui_redraw_msg": 0x405, "ui_redraw_token": 0x1ac8,
            "ui_switch_size": 0x258, "ui_switch_inner": 0x1e8, "ui_switch_slot": 0x240,
            "ui_button_size": 0x330, "ui_button_slot": 0x2c0, "ui_button_icon": 0x312, "ui_button_scale": 0x325,
            "ui_button_variant": 0x32c, "ui_select_size": 0x470, "ui_select_slot": 0x398,
            "ui_select_option_size": 0x138,
        },
        "fields": dict(_PLUGINS_SAME),
    },
    "101989": {
        "symbols": {
            "masked_link_domain_trusted": 0x10c2b619, "masked_link_domain_trusted_ret": 0x10c2c39e,
            "masked_link_domain_trusted_ret2": 0x10c2c413,
            "masked_link_download_warning": 0xe8325d0, "masked_link_download_ret": 0x10c2bd1a,
            "masked_link_download_attachment_ret": 0x10c2b79b,
            "masked_link_click_classify_ret": 0x610ce4b, "masked_link_attachment_click_ret": 0x6233596,
            "char_counter_render": 0x11f3ca32, "dm_order_update": 0xbe12da0, "profile_roles_section": 0x116921c,
            "rtc_panel_text": 0xa2da2d9, "spotify_auto_pause_poll": 0x11d3e4e0,
            "ui_switch_new": 0xf52a588, "ui_button_new": 0xe7896cf, "ui_select_new": 0xf5133f2,
            "message_menu_entry_item": 0x6241d72, "message_menu_collect": 0x6527edd,
            "menu_user_build": 0x1264bc0, "menu_user_collect": 0xa0587cd, "menu_user_kind_build": 0x1260b26,
            "menu_user_build_guild": 0x1265530, "menu_user_build_members": 0x1265cd2,
            "menu_profile_actions_build": 0x14d54b0,
        },
        # absent by design as on 2.0.101652
        "absent": ["message_menu_item", "menu_item_new_u64", "menu_items_push", "menu_guild_items_push", "rc_alloc"],
        "derived": {
            "spotify_poll_state": 0x3f0, "window_modifiers": 0x43c8, "listeners_mouse_down": 0x198,
            "listeners_mouse_move": 0x1e0, "app_propagate": 0x5f8, "settings_page_off": 0x3e8,
            "settings_prev_off": 0x1e0, "ui_style_box": 0x448, "ui_element_id": 0x3c8, "menu_user_by_kind": 1,
            "ui_redraw_msg": 0x404, "ui_redraw_token": 0x1b20,
            "ui_switch_size": 0x260, "ui_switch_inner": 0x1f0, "ui_switch_slot": 0x248,
            "ui_button_size": 0x360, "ui_button_slot": 0x2e8, "ui_button_icon": 0x33a, "ui_button_scale": 0x350,
            "ui_button_variant": 0x357, "ui_select_size": 0x478, "ui_select_slot": 0x3a0,
            "ui_select_option_size": 0x138,
        },
        # menu_ctx_message: read in message_menu_entry_item through fields.FUNC_ALIASES
        "fields": dict(_PLUGINS_SAME, menu_ctx_message=0x40),
    },
}


# Frame rules: (inner, up, outer). AlwaysTrust's download hook answers the call that returns to
# `inner` only when the stack walk finds `outer` exactly `up` frames above it. So on each build:
# `inner` follows a direct call, in a function F0; F0..F(up-1) each have one direct caller with one
# `call` site (no other caller, no tail jump in), and `outer` follows that last function's call.
FRAME_RULES = [("masked_link_download_ret", 2, "masked_link_click_classify_ret"),
               ("masked_link_download_attachment_ret", 1, "masked_link_attachment_click_ret")]


def check_frames(P, img, build, syms):
    bad = []
    for inner, up, outer in FRAME_RULES:
        if inner not in syms or outer not in syms:
            continue
        a, b = syms[inner]["rva"], syms[outer]["rva"]
        fn = img.func_of(a - 1)[0]
        prev = [i for i in img.disasm(*img.func_of(a - 1)) if i.address + i.size == a]
        if not prev or prev[0].mnemonic != "call":
            bad.append(f"{build} frames {inner}: not after a call")
            continue
        for _ in range(up - 1):
            callers = set(P._callers(img, fn))
            sites = [i for c in callers for i in img.disasm(*img.func_of(c))
                     if i.mnemonic in ("call", "jmp") and i.op_str == f"{fn:#x}"]
            if len(callers) != 1 or len(sites) != 1 or sites[0].mnemonic != "call":
                bad.append(f"{build} frames {inner}: {fn:#x} has {len(callers)} callers, {len(sites)} sites")
                break
            fn = callers.pop()
        else:
            prev = [i for i in img.disasm(*img.func_of(b - 1)) if i.address + i.size == b]
            if not prev or (prev[0].mnemonic, prev[0].op_str) != ("call", f"{fn:#x}"):
                bad.append(f"{build} frames {inner}: {outer} does not follow a call of {fn:#x}")
    return bad


# AlwaysTrust's hooks answer only at these return addresses: each must follow getOnClick's own
# direct call of the hooked function. The domain hook must also not be on the trusted-protocol
# check (getOnClick asks that one only for links that aren't http(s); integ15's live run).
CALL_RULES = [("masked_link_domain_trusted_ret", "masked_link_domain_trusted"),
              ("masked_link_domain_trusted_ret2", "masked_link_domain_trusted"),
              ("masked_link_download_ret", "masked_link_download_warning")]


def check_calls(P, img, build, syms):
    bad = []
    goc = P._get_on_click(img)
    for ret, fn in CALL_RULES:
        if ret not in syms or fn not in syms:
            continue
        a, f = syms[ret]["rva"], syms[fn]["rva"]
        prev = [i for i in img.disasm(*img.func_of(a - 1)) if i.address + i.size == a]
        if img.func_of(a - 1)[0] != goc:
            bad.append(f"{build} call {ret}: not in getOnClick ({goc:#x})")
        elif not prev or (prev[0].mnemonic, prev[0].op_str) != ("call", f"{f:#x}"):
            bad.append(f"{build} call {ret}: does not follow a call of {fn} ({f:#x})")
    if "masked_link_domain_trusted" in syms and \
            syms["masked_link_domain_trusted"]["rva"] == P._masked_link_trusted(img)["fn"]:
        bad.append(f"{build} call masked_link_domain_trusted: the trusted-protocol check")
    return bad


def _exes():
    out = {}
    for item in os.environ.get("CINDER_TEST_PHOENIX", "").split(os.pathsep):
        build, _, path = item.partition("=")
        if path and os.path.isfile(path):
            out[build.strip()] = path
    return out


def check_build(build, path):
    import phxpatch as P
    import fields as F
    from native_fields import FIELDS as WINDOWS
    want = EXPECTED[build]
    resolvers = dict((n, f) for n, f, _ in P.SYMBOLS)
    img = P.Image(path)
    try:
        bad, syms = [], {}
        for name, rva in want["symbols"].items():
            routes = [("symbol", resolvers[name])]
            if name in P.NATIVE_FALLBACKS:
                routes.insert(0, ("scan", P.NATIVE_FALLBACKS[name]))
            for how, fn in routes:
                try:
                    got = fn(img)
                except P.PatchError as e:
                    bad.append(f"{build} {name} ({how}): {e}")
                    continue
                if got != rva:
                    bad.append(f"{build} {name} ({how}): {got:#x}, want {rva:#x}")
            syms[name] = {"rva": rva}
        for name in want["absent"]:
            try:
                got = resolvers[name](img)
                bad.append(f"{build} {name}: found {got:#x}, want none")
            except P.PatchError:
                pass
        for name, value in want["derived"].items():
            try:
                got = P.DERIVED_FIELDS[name](img)
            except P.PatchError as e:
                if value is not None:
                    bad.append(f"{build} {name}: {e}")
                continue
            if value is None:
                bad.append(f"{build} {name}: {got:#x}, want none (the runtime's default)")
            elif got != value:
                bad.append(f"{build} {name}: {got:#x}, want {value:#x}")
        for name, value in want["fields"].items():
            spec = WINDOWS[name]
            func = syms.get(spec["func"]) or syms.get(F.FUNC_ALIASES.get(spec["func"], ""))
            if not func:
                bad.append(f"{build} field {name}: its function {spec['func']} is not in the expectations")
                continue
            got, why = None, None
            for sp in [spec] + F.ALT_WINDOWS.get(name, []):
                try:
                    got = F.find(img, P, func["rva"], sp)
                    break
                except P.PatchError as e:
                    why = why or str(e)
            if got != value:
                bad.append(f"{build} field {name}: {why if got is None else hex(got)}, want {value:#x}")
        bad += check_frames(P, img, build, syms)
        bad += check_calls(P, img, build, syms)
        return bad
    finally:
        del img
        gc.collect()


def test_build_scans():
    exes = _exes()
    known = {b: p for b, p in exes.items() if b in EXPECTED}
    if not known:
        try:
            import pytest
            pytest.skip("no Phoenix builds named in CINDER_TEST_PHOENIX")
        except ImportError:
            print("skipped: no Phoenix builds named in CINDER_TEST_PHOENIX")
            return
    bad = []
    for build in sorted(known):
        got = check_build(build, known[build])
        n = sum(len(EXPECTED[build][k]) for k in ('symbols', 'absent', 'derived', 'fields')) + len(FRAME_RULES) + len(CALL_RULES) + 1
        print(f"{build}: {n} checks, "
              f"{len(got)} failed")
        bad += got
    assert not bad, "\n".join(bad)


if __name__ == "__main__":
    test_build_scans()
    print("ok")
