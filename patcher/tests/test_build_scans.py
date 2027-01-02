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
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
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
_VOICE_ROW = {"voice_row_user": 0xe0, "voice_row_channel": 0xd8, "voice_row_speaking": 0x10f}
EXPECTED = {
    "101321": {
        "symbols": {
            "display_name_paint": 0xd147d3b, "display_name_glyphs": 0xd146b64, "paint_glyph": 0x9bbb8c0, "paint_glyph_plain": 0x9bbb500,
            "menu_guild_build": 0x740398b, "menu_gdm_build": 0x2f63540, "menu_channel_build": 0x40485e5,
            "ui_deferred_into_any": 0x9e47dc0,
            "masked_link_domain_trusted": 0xf132833, "masked_link_domain_trusted_ret": 0xf125a73,
            "masked_link_download_warning": 0xaec3480, "masked_link_download_ret": 0xf1258eb,
            "masked_link_download_attachment_ret": 0xf1262d8,
            "dm_list_heights": 0x161a5d7,
            "char_counter_render": 0x670234f, "dm_order_update": 0xaac8790, "profile_roles_section": 0x12033fd, "profile_roles_count": 0xcb11fce,
            "rtc_panel_text": 0x82506fe, "spotify_auto_pause_poll": 0xf8c0c20,
            "menu_user_collect": 0x152dd21, "menu_profile_actions_build": 0x151bde0,
            "gif_picker_new": 0x365d0ab, "gif_picker_view_store": 0x365fd37, "gif_picker_chat_pick": 0x6e14c0e,
            "tray_icon_load": 0x806e4f8,
            "msg_image_link_hide": 0xf2cf090, "msg_image_link_reply": 0xf2cf1c0,
            # found here too, unused: the account_panel site wraps the whole panel
            "user_panels_child_call": 0x660f599,
        },
        # the user menu of item kinds is 2.0.101989's
        "absent": ["display_name_paint_40", "dm_list_keys", "message_menu_entry_item", "menu_user_kind_build", "menu_user_build_guild", "menu_user_build_members",
                   "gif_tab_new", "gif_tab_view_store", "gif_tab_load_favorites",
                   "masked_link_domain_trusted_ret2"],
        "derived": {
            "window_content_masks": None,
            "idle_timer_ms": 0, "spotify_poll_state": 0x330, "window_modifiers": 0x413e, "listeners_mouse_down": 0x198,
            "content_props_message_id": 0x1f8,
            "listeners_mouse_move": 0x1e0, "app_propagate": 0x5f0, "settings_page_off": 0x65c,
            "settings_prev_off": 0x1d0, "ui_button_size": 0x330, "ui_button_slot": 0x2c0,
            "ui_style_box": 0x410, "ui_element_id": 0x390, "menu_user_by_kind": 0,
            "ui_redraw_msg": 0x405, "ui_redraw_token": 0x1ac8, "render_image_shift": 0,
            "picker_state": 0x7d0, "picker_index": 0x878, "picker_kind": 0x880,
            # 2.0.101321's Switch, Select and Button styles have no finder: the runtime's defaults
            "ui_switch_size": None, "ui_switch_inner": None, "ui_switch_slot": None, "ui_select_size": None,
            "ui_select_slot": None, "ui_select_option_size": None, "ui_button_icon": None,
        },
        "fields": dict(_PLUGINS_SAME),
    },
    "101652": {
        "symbols": {
            "display_name_paint": 0xd5ea797, "display_name_glyphs": 0xd5e9144, "paint_glyph": 0xa926390, "paint_glyph_plain": 0xa925fe0,
            "ui_deferred_into_any": 0xaa7bc40,
            "masked_link_domain_trusted": 0x109ba5a8, "masked_link_domain_trusted_ret": 0x109ac3bc,
            "masked_link_download_warning": 0xe2d5b80, "masked_link_download_ret": 0x109ac24a,
            "masked_link_download_attachment_ret": 0x109acec2,
            "dm_list_heights": 0x18946b6,
            "char_counter_render": 0x6bb2d3b, "dm_order_update": 0xb98b4e0, "profile_roles_section": 0x13e9601,
            "rtc_panel_text": 0x8f0a58d, "spotify_auto_pause_poll": 0x1125bc30,
            "ui_switch_new": 0xde9be1b, "ui_button_new": 0x9036a07, "ui_select_new": 0xd48ae97,
            "menu_user_collect": 0x179c243, "menu_profile_actions_build": 0x178aa00,
            "gif_picker_new": 0x3867213, "gif_picker_view_store": 0x386a787, "gif_picker_chat_pick": 0x724cb40,
            "tray_icon_load": 0x8c2f408,
            "msg_image_link_hide": 0xbf9d150, "msg_image_link_reply": 0xbf9d280,
            "user_panels_child_call": 0x77d341d,
        },
        # absent by design: inlined since 2.0.101652 (nav_menus.cpp pushes with menu_items_grow and
        # menu_guild_items_grow, makes items with menu_item_new_inner and allocates with ui_alloc_or_oom)
        "absent": ["display_name_paint_40", "dm_list_keys", "message_menu_entry_item", "menu_user_kind_build", "menu_user_build_guild", "menu_user_build_members",
                   "menu_item_new_u64", "menu_items_push", "menu_guild_items_push", "rc_alloc",
                   "gif_tab_new", "gif_tab_view_store", "gif_tab_load_favorites",
                   "masked_link_domain_trusted_ret2"],
        "derived": {
            "window_content_masks": 0x2cd0,
            "idle_timer_ms": 0, "spotify_poll_state": 0x330, "window_modifiers": 0x413e, "listeners_mouse_down": 0x198,
            "content_props_message_id": 0x1f8,
            "listeners_mouse_move": 0x1e0, "app_propagate": 0x5f0, "settings_page_off": 0x614,
            "settings_prev_off": 0x1c0, "ui_style_box": 0x410, "ui_element_id": 0x390, "menu_user_by_kind": 0,
            "ui_redraw_msg": 0x405, "ui_redraw_token": 0x1ac8, "render_image_shift": 0,
            "picker_state": 0x7d0, "picker_index": 0x878, "picker_kind": 0x880,
            "ui_switch_size": 0x258, "ui_switch_inner": 0x1e8, "ui_switch_slot": 0x240,
            "ui_button_size": 0x330, "ui_button_slot": 0x2c0, "ui_button_icon": 0x312, "ui_button_scale": 0x325,
            "ui_button_variant": 0x32c, "ui_select_size": 0x470, "ui_select_slot": 0x398,
            "ui_select_option_size": 0x138,
        },
        "fields": dict(_PLUGINS_SAME),
    },
    "101989": {
        "symbols": {
            "display_name_paint_40": 0xa4303f3, "display_name_glyphs": 0xa42eb58, "paint_glyph": 0xb958150, "paint_glyph_plain": 0xb957df0,
            "rust_alloc": 0x69901c0,
            "menu_guild_build": 0x122eef57, "menu_gdm_build": 0x2b8c900, "menu_channel_build": 0x3c82a2d,
            # its pattern no longer fits here: found by its scan (the hover tooltips' bubble layer)
            "ui_deferred_into_any": 0xb10ed10,
            "masked_link_domain_trusted": 0x10c2b619, "masked_link_domain_trusted_ret": 0x10c2c39e,
            "masked_link_domain_trusted_ret2": 0x10c2c413,
            "masked_link_download_warning": 0xe8325d0, "masked_link_download_ret": 0x10c2bd1a,
            "masked_link_download_attachment_ret": 0x10c2b79b,
            "dm_list_heights": 0x1594ecd, "dm_list_keys": 0x159522b,
            "char_counter_render": 0x11f3ca32, "dm_order_update": 0xbe12da0, "profile_roles_section": 0x116921c, "profile_roles_count": 0x8f7e51d,
            "rtc_panel_text": 0xa2da2d9, "spotify_auto_pause_poll": 0x11d3e4e0,
            "ringtone_secret_roll": 0x9b7d045,
            "theme_current": 0xb6d8f80, "theme_resolve": 0xb6d8410, "theme_rebuild_derived": 0xb72d7c0,
            "app_refresh_windows": 0xb9268b0, "theme_builtin": 0xd3b1002,
            "forum_default_layout": 0xcd90610, "forum_default_sort": 0xcd919f0,
            "ui_switch_new": 0xf52a588, "ui_button_new": 0xe7896cf, "ui_select_new": 0xf5133f2,
            "gif_picker_new": 0x2f2e4f7, "gif_picker_view_store": 0x2f31a1b, "gif_picker_chat_pick": 0x615c592,
            "gif_tab_new": 0x11fe47f1, "gif_tab_view_store": 0x1201811a, "gif_tab_load_favorites": 0x11fe2fc0,
            "message_menu_entry_item": 0x6241d72, "message_menu_collect": 0x6527edd,
            "voice_call_idle_check": 0xc4e2197,
            "member_row_a": 0xddd0640, "member_row_b": 0xddd6181, "member_row_c": 0x124ad8cd,
            "menu_user_build": 0x1264bc0, "menu_user_collect": 0xa0587cd, "menu_user_kind_build": 0x1260b26,
            "tray_icon_load": 0x9b5e0c4, "jump_rejection_for_message": 0xcd73120,
            "picker_enter": 0x614828e, "picker_move": 0x614793e,
            "experiment_eval_bool": 0xc2859f0,
            "menu_user_build_guild": 0x1265530, "menu_user_build_members": 0x1265cd2,
            "menu_profile_actions_build": 0x14d54b0,
            "spoiler_is_open": 0xa007393,
            "channel_list_click": 0x3c14e66, "channel_list_label": 0x3be9db6,
            "menu_emoji_open": 0x11faacc1, "menu_emoji_click": 0x11fb8670, "menu_emoji_build": 0x7bcb25d,
            "composer_sticker_draft": 0x79b2ccc,
            "msg_text_build": 0x7e68cfc,
            "sound_play": 0x9b7c214, "sound_send": 0x9b7cc9d,
            "voice_sound_play": 0x9b7d674, "voice_sound_loop": 0x9b7bafc,
            "msg_image_link_hide": 0xe83e700, "msg_image_link_reply": 0xe83e830,
            "user_panels_child_call": 0x8d5ae01,
            "voice_user_row": 0x4890dfe, "voice_name_leaf": 0x45a063e, "role_text_color": 0xb522ca0,
            "pending_friends_row": 0xcb8f8b0, "pending_home_total": 0xccecba0, "message_requests_count": 0xcbc2280,
            "slider_new": 0xaa0c520, "volume_to_slider_position": 0xa2d92a4, "volume_slider_call_ret": 0x456ffcf,
        },
        # absent by design as on 2.0.101652
        # the account panel is a frame region: its cards go in through user_panels_child_call
        "absent": ["display_name_paint", "message_menu_item", "menu_item_new_u64", "menu_items_push", "menu_guild_items_push", "rc_alloc",
                   "ui_site_account_panel"],
        "derived": {
            "window_content_masks": 0x2e68,
            "idle_timer_ms": 0x20, "spotify_poll_state": 0x3f0, "window_modifiers": 0x43c8, "listeners_mouse_down": 0x198,
            "content_props_message_id": 0x1f8,
            "listeners_mouse_move": 0x1e0, "app_propagate": 0x5f8, "settings_page_off": 0x3e8,
            "settings_prev_off": 0x1e0, "ui_style_box": 0x448, "theme_def_id": 0xc24, "ui_element_id": 0x3c8, "menu_user_by_kind": 1,
            "ui_redraw_msg": 0x404, "ui_redraw_token": 0x1b20, "render_image_shift": 8,
            "picker_state": 0x980, "picker_index": 0xa28, "picker_kind": 0xa30,
            "ui_switch_size": 0x260, "ui_switch_inner": 0x1f0, "ui_switch_slot": 0x248,
            "ui_button_size": 0x360, "ui_button_slot": 0x2e8, "ui_button_icon": 0x33a, "ui_button_scale": 0x350,
            "ui_button_variant": 0x357, "ui_select_size": 0x478, "ui_select_slot": 0x3a0,
            "ui_select_option_size": 0x138,
        },
        # menu_ctx_message: read in message_menu_entry_item through fields.FUNC_ALIASES
        "fields": dict(_PLUGINS_SAME, menu_ctx_message=0x40),
    },
    # only what was found first on these: the voice list's other row
    "102170": {
        "symbols": {"voice_user_row": 0x4890dfe, "voice_name_leaf": 0x45a063e, "voice_row": 0x122f800c, "voice_row_text_color": 0x6da5371},
        "absent": [], "derived": dict(_VOICE_ROW, voice_row_name_1=0xff9, voice_row_name_2=0x16a3), "fields": {},
    },
    "102348": {
        "symbols": {"voice_row": 0x5f039b5, "voice_row_text_color": 0x60bd865},
        "absent": [], "derived": dict(_VOICE_ROW, voice_row_name_1=0xe79, voice_row_name_2=0x1633), "fields": {},
    },
}


# AlwaysTrust's hooks answer only at these return addresses: each must follow its owner's own
# direct call of the hooked function (getOnClick's, or the attachment link classifier's). The domain hook must also not be on the trusted-protocol
# check (getOnClick asks that one only for links that aren't http(s); integ15's live run).
CALL_RULES = [("masked_link_domain_trusted_ret", "masked_link_domain_trusted", "getOnClick"),
              ("masked_link_domain_trusted_ret2", "masked_link_domain_trusted", "getOnClick"),
              ("masked_link_download_ret", "masked_link_download_warning", "getOnClick"),
              ("masked_link_download_attachment_ret", "masked_link_download_warning", "the attachment classifier")]


def check_calls(P, img, build, syms):
    bad = []
    owners = {"getOnClick": P._get_on_click, "the attachment classifier": P._attachment_classifier}
    for ret, fn, owner in CALL_RULES:
        if ret not in syms or fn not in syms:
            continue
        a, f, o = syms[ret]["rva"], syms[fn]["rva"], owners[owner](img)
        prev = [i for i in img.disasm(*img.func_of(a - 1)) if i.address + i.size == a]
        if img.func_of(a - 1)[0] != o:
            bad.append(f"{build} call {ret}: not in {owner} ({o:#x})")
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
            except P.Refused:
                pass
            except P.PatchError:
                # Not refused: symbols() then tries the anchor rules, which must not find it either.
                got, _ = P._anchor(img, name)
                if got is not None:
                    bad.append(f"{build} {name}: its anchor rules find {got:#x}, want none")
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
        n = sum(len(EXPECTED[build][k]) for k in ('symbols', 'absent', 'derived', 'fields')) + len(CALL_RULES) + 1
        print(f"{build}: {n} checks, "
              f"{len(got)} failed")
        bad += got
    assert not bad, "\n".join(bad)


if __name__ == "__main__":
    test_build_scans()
    print("ok")
