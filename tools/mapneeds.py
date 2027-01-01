"""What a patch map must have, by feature, so that Discord doesn't just start with Cinder but Cinder works.

    python tools/mapneeds.py MAP.json [MAP.json ...]      what is missing in these maps, and what people would lose

missing(m) is the function to import: {feature: Missing(loses, names, reason)} of what the map m lacks.

A symbol the finders don't find is only listed in a map's "missing", and the runtime turns that part off. That
is right for a detail, but not for Cinder's settings pages. So a map without a must-have isn't finished:
mappipeline.make_map calls it "experimental", and no tool signs it. The one way around is an entry in
map_exceptions.json: {"<channel>-<platform>-<arch>-<build>.json": {"<feature>": "why this map may go without it"}}.

NEEDS is taken from what the runtime asks for. test_mapneeds.py reads the runtime's sources and fails when they
ask for a symbol or a field that is neither here nor in NICE. Standard library only.
"""
import collections
import functools
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXCEPTIONS = os.path.join(HERE, "map_exceptions.json")
PREFIX = "a must-have is missing: "         # how checks.static of a map begins that lacks one
Missing = collections.namedtuple("Missing", "loses names reason")      # reason: of the exception, or None

# {feature: what people would lose, as the rest of "On Mac ..."}
LOSES = {
    "base": "Cinder's core would lack parts it can't do without",
    "settings": "Cinder would be missing in Discord's settings",
    "pages": "Cinder's settings pages would be empty",
    "plugins": "the plugin list would lack switches, dropdowns, the search box or text settings",
    "version": "Cinder's version line under the settings would be missing",
    "text": "icons and colours in text would be missing, so PlatformIndicators and others show words or nothing",
    "menu": "plugins would have no entries in the message menu",
    "toasts": "Cinder's short messages (toasts) would be missing",
    "notices": "Cinder's notice bar would be missing, or have no button",
    "modals": "Cinder's windows inside Discord (plugin settings, questions) would not open",
    "requests": "Cinder's own web requests would not work, or be wrong",
    "events": "what Cinder puts into Discord's live connection could break it",
}

# One need per word: a symbol, or #field. a|b: one of the two is enough. a+b: both together. a?b: b, when the map has a (a?a: an a that is there has to be one the runtime takes).
# Elements: ui/native_page.cpp native_page_init, what turns "native pages off" everywhere
ELEMENTS = "ui_div ui_gap ui_items_center ui_child_div ui_child_str ui_child_any ui_div_into_any"
WIDGETS = "ui_switch_new ui_button_new ui_child_button ui_select_new ui_select_label ui_select_options ui_select_value ui_select_into_any"
SWITCH_TEXTS = "ui_switch_label|ui_switch_inner_label ui_switch_description|ui_switch_inner_description"
SIZES = "#ui_switch_size #ui_switch_inner #ui_switch_slot #ui_button_size #ui_button_slot #ui_select_size #ui_select_slot #ui_select_option_size"
TEXT_FIELDS = ("ui_field_state_new ui_field_state_text ui_text_input_new ui_text_input_placeholder ui_child_text_input ui_entity_map_get "
               "ui_update_entity ui_field_set_value_call")
ENTRY = "settings_page_title settings_page_visible settings_category_header settings_page_icons settings_page_dispatch"
# core/rest.cpp and platform/mac/rest_mac.cpp build a request's options themselves, for these two layouts
REQUESTS = ("rest_request rest_future_poll rest_future_drop bytes_static_clone tokio_try_current tokio_enter rust_dealloc "
            "#rest_opts_size")
MODALS = "modal_open modal_close modal_opts_vtable_lea workspace_lookup smol_str_new"
EVENTS = "gateway_ws_next?#ws_message_tag"
NOTICES = "shown_notice_get shown_notice_set shown_notice_clear shown_notice_render_ret"

WIN = f"{ELEMENTS} ui_alloc_or_oom|rust_alloc #ui_style_box"           # flex and flex_col have stand-ins there
LINUX = f"{ELEMENTS} ui_flex ui_flex_col #ui_style_box {SIZES}"        # a missing size turns every element off
MAC = f"{ELEMENTS} ui_flex ui_flex_col rust_alloc #ui_style_box"
WIN_WIDGETS = f"{WIDGETS} ui_switch_row|ui_child_switch {SWITCH_TEXTS} ui_select_option_new {SIZES}"
LINUX_WIDGETS = f"{WIDGETS} ui_switch_row|ui_child_switch ui_switch_inner_label ui_switch_inner_description ui_select_option_new_str"
MAC_WIDGETS = f"{WIDGETS} ui_switch_row ui_switch_inner_label ui_switch_inner_description ui_select_option_new {SIZES}"

# {(platform, arch): {feature: needs}}: the systems that have a Cinder. No map of another one is looked at.
NEEDS = {
    ("win", "x64"): {
        # what patcher/cinder_symbols.py calls required: the patcher refuses a build without them, so signing does too
        "base": "gateway_peek gateway_parse_a gateway_parse_b gateway_decode gateway_on_message gateway_decode_text gateway_poll "
                "gateway_ws_next ws_buffer_frame_a ws_buffer_frame_b bytes_static_clone rest_request rest_encode_body rest_future_poll "
                "rest_future_drop text_paint wrapped_line_paint shaped_line_paint shaped_line_paint_runs rich_text_glyph_runs icon_names",
        "settings": f"{ENTRY}|settings_page_dispatch_closure settings_page_changed settings_sidebar #settings_page_off+#settings_prev_off|settings_set_page "
                    "settings_page_has_view?settings_page_has_view",
        "pages": f"{WIN} {WIN_WIDGETS}",
        "plugins": f"{WIN_WIDGETS} {TEXT_FIELDS} #ui_text_input_size",
        "version": f"ui_site_settings_footer {WIN}",
        "text": "text_paint wrapped_line_paint shaped_line_paint shaped_line_paint_runs rich_text_glyph_runs paint_svg #text_run_size",
        "menu": "message_menu_item+message_menu_next|message_menu_item+message_menu_collect|message_menu_entry_item+message_menu_collect|"
                "message_menu_entry_item+message_menu_collect_direct+#menu_item_label+#menu_item_id+#menu_item_icon+#menu_item_disabled+#menu_item_danger "
                "#menu_ctx_message",
        "toasts": "toast_show theme_current smolstr_new",
        "notices": f"{NOTICES} shown_notice_dismiss_click string_clone message_notice_new|global_banner_new smolstr_new",   # the last two: its button
        "modals": MODALS,
        "requests": REQUESTS,
        "events": EVENTS,
    },
    ("linux", "x64"): {
        # Discord's live connection, both ways, and the switch without which no hook goes in (core/vpcore.cpp session_hooks)
        "base": "crash_reports_gate_branch gateway_utf8_got gateway_utf8_ret_a gateway_utf8_ret_b gateway_on_message gateway_decode_text "
                "ws_buffer_frame_a ws_buffer_frame_b bytes_static_clone",
        # the staff pages are views since 2.0.102218, as the switch rows are gone: a map with the one and not the other lost it
        "settings": f"{ENTRY} settings_page_changed #settings_page_off #settings_prev_off #settings_category_table #settings_jump_table "
                    "ui_child_switch?settings_page_has_view",
        "pages": f"{LINUX} {LINUX_WIDGETS}",
        "plugins": f"{LINUX_WIDGETS} {TEXT_FIELDS} #ui_field_set_value_vtable #ui_text_input_size",
        "version": f"ui_site_settings_footer {LINUX}",
        "text": "paint_line paint_svg #text_run_size",
        "menu": "message_menu_entry_item+message_menu_collect|"
                "message_menu_entry_item+message_menu_collect_direct+#menu_item_label+#menu_item_id+#menu_item_icon+#menu_item_disabled+#menu_item_danger "
                "#menu_ctx_message",
        "toasts": "toast_show theme_current smol_str_new",
        "modals": f"{MODALS} window_request_frame rail_render_direct?rail_render_direct",
        # routes build their request themselves there, so its future's size stands for rest_request
        "requests": "rest_future_poll rest_future_drop bytes_static_clone tokio_enter #tokio_context #rest_future_size #rest_opts_size",
        "events": EVENTS,
    },
    ("osx", "arm64"): {
        "settings": f"{ENTRY} settings_set_page settings_category_table settings_page_dispatch_table #settings_page_off",
        "pages": f"{MAC} {MAC_WIDGETS}",
        "plugins": f"{MAC_WIDGETS} {TEXT_FIELDS} ui_field_set_value_vtable",
        "version": f"ui_site_settings_footer {MAC}",
        "text": "text_paint paint_svg rust_alloc rust_dealloc #text_run_size",
        "menu": "message_menu_item message_menu_collect #menu_ctx_message",
        "toasts": "toast_show theme_current smolstr_new",
        "notices": f"{NOTICES} shown_notice_dismiss rust_alloc",
        "requests": f"{REQUESTS} #rest_future_size",
        "events": EVENTS,
    },
}
# Features a system doesn't have yet, by the symbol that nothing looks for there. With a finder for it, the feature belongs in NEEDS.
NOT_YET = {("linux", "x64"): {"notices": "shown_notice_get"},
           ("osx", "arm64"): {"modals": "modal_open"}}
# A field can be there with a value that the runtime refuses: {field: the values it takes}, as it checks them. The upper
# limits of the sizes are the runtime's own buffers (win_dims and lx_dims in ui/native_page.cpp).
WIDGET_SIZES = {
    "ui_switch_size": range(1, 0x281), "ui_switch_inner": range(1, 0x201), "ui_switch_slot": range(1, 0x281),
    "ui_button_size": range(1, 0x401), "ui_button_slot": range(1, 0x401),
    "ui_select_size": range(1, 0x4a1), "ui_select_slot": range(1, 0x4a1), "ui_select_option_size": range(1, 0x1001),
}
REQUEST_SIZES = {"rest_opts_size": (0x2a0, 0x2b8)}
NEW_REQUEST_SIZES = {"rest_opts_size": REQUEST_SIZES["rest_opts_size"] + (0x2e0,)}       # core/request_opts.h
TAKES = {
    ("win", "x64"): NEW_REQUEST_SIZES | WIDGET_SIZES | {
        "ui_style_box": range(0x100, 0x1000, 8), "text_run_size": range(0x20, 0x81, 8),
        "ui_text_input_size": (0x310, 0x328),     # the proven TextInputs; 0 = the finder couldn't prove it
    },
    ("linux", "x64"): NEW_REQUEST_SIZES | WIDGET_SIZES | {"ui_text_input_size": (0x310, 0x328)},
    ("osx", "arm64"): REQUEST_SIZES,
}
# Values that only newer Cinders take: {(field, value): the first Cinder that does}. A map with one has to have that
# cinder_min or a later one, so that no older Cinder uses it. None: that Cinder's number isn't known yet, so no map may
# have it. After the change landed, python tools/version.py at that commit of main has to say the number that is here.
SINCE = {("win", "x64"): {("rest_opts_size", 0x2e0): "0.96.0",
                           # an older Cinder takes every TextInput for 0x310 bytes
                           ("ui_text_input_size", 0x328): "0.96.0"}
         # an older Cinder has room for a Button of 0x360 bytes, and turns its pages off for a larger one
         | {("ui_button_size", size): "1.0.1" for size in range(0x361, 0x401)},
         # the first Cinder for Linux
         ("linux", "x64"): {("rest_opts_size", 0x2e0): "1.2.0"}}
# The same for symbols: a function in a form that only newer Cinders hook has a name of its own.
SINCE_SYMBOL = {("win", "x64"): {"settings_page_dispatch_closure": "1.0.1",
                                  # the staff pages are views of their own: older Cinders have no settings there
                                  "settings_page_has_view": "1.2.0",
                                  # the message menu's builder gets ctx, not &ctx: older Cinders have no plugin entries there
                                  "message_menu_collect_direct": "1.2.0",
                                  # the only design of the notice bar there: older Cinders' notices are red and without a button
                                  "global_banner_new": "1.0.1",
                                  # without ui_switch_row, an older Cinder turns its settings pages off
                                  "ui_child_switch": "1.0.1"},
                ("linux", "x64"): {"message_menu_collect_direct": "1.2.0",
                                    # the server list's render has other arguments: older Cinders' windows wait for the first chat
                                    "rail_render_direct": "1.2.0"}}
# (part, bytes, whole): the part and that many bytes have to fit into the whole
FITS = dict.fromkeys((("win", "x64"), ("linux", "x64")), (
    ("ui_switch_inner", 0, "ui_switch_size"), ("ui_switch_slot", 16, "ui_switch_size"),
    ("ui_button_slot", 16, "ui_button_size"), ("ui_select_slot", 16, "ui_select_size")))
# Needed, although the runtime doesn't ask for them yet: it uses fixed values on the Mac, which are wrong since 2.0.101989.
AHEAD = {("osx", "arm64"): f"#ui_style_box {SIZES} #text_run_size #rest_opts_size #ws_message_tag"}

# What the same source files ask for and can do without: names -> what is lost
NICE = {
    "settings_body settings_body_background": "a theme's own background for the settings",
    "chat_column": "a theme's own background for channels and direct messages",
    "friends_page": "a theme's own background for the Friends page",
    "chat_column_background": "a theme's own background for channels, direct messages and the Friends page",
    "paint_quad": "a theme's pictures behind pages",
    "tile_paint tile_paint_5": "a theme's picture on the Home button, when a map has neither",
    "ui_flex ui_flex_col": "nothing on Windows: the runtime has stand-ins",
    "ui_spacing": "spacing in steps of 4 pixels",
    "ui_deferred_into_any": "zIndex",
    "look_avatar_new look_avatar_into_any look_pictures #look_avatar_size": "moving avatars and decorations: they stand still",
    "look_name_new look_name_into_any #look_name_size": "Discord's fonts and effects on names: they have their colours only",
    "ui_gpui_wndproc #ui_redraw_msg #ui_redraw_token ui_app_notify": "pages and toasts redraw a little late",
    "#ui_element_id #ui_window_viewport": "long parts of pages don't scroll by themselves",
    "ui_field_state_new_multi ui_text_area_new ui_text_area_placeholder ui_child_text_area #ui_text_area_rows": "text settings of several lines are edited in one line",
    "#ui_scroll_handle scroll_handle_new": "scrollbars in Cinder's and plugins' windows",
    "#ui_button_variant #ui_button_scale #ui_button_icon": "buttons have text only, or one look",
    "#style_text_white_space #style_text_font_weight #style_text_font_size #style_text_color #style_padding #style_margin #style_size "
    "#style_max_size #style_min_size #style_background #style_corner_radii #style_justify_content #style_align_items #style_mouse_cursor "
    "#style_overflow #style_position #style_inset #style_cursor_pointing_hand #style_flex_grow #style_flex_shrink #style_flex_basis "
    "#style_border_widths #style_border_color #interactivity_element_id": "a plainer look of plugins' own elements",
    "#settings_keep_page": "which of the staff pages stays",
    "settings_page_has_view": "Cinder's settings, but only where the staff pages are views of their own: other builds don't have it",
    "#menu_item_label #menu_item_id #menu_item_icon #menu_item_icon_2 #menu_item_disabled #menu_item_danger":
        "entries in the user and channel menus, but only where the items have a size the runtime doesn't know: other builds don't have them",
    "#menu_record_label #menu_record_id #menu_record_icon #menu_record_icon_2 #menu_record_disabled #menu_record_danger":
        "entries in the server menu and the emoji picker's, but only where its records have a size the runtime doesn't know: other builds don't have them",
    "#menu_chain_item #menu_chain_slot #menu_chain_menu #menu_chain_icon_2":
        "entries in the emoji picker's menu, but only where it is a chain of a size the runtime doesn't know: other builds don't have them",
    "settings_page_subnav": "two of Discord's own entries show under Cinder's Themes page",
    "icon_names": "icons at menu entries and settings pages",
    "footer_copy_text footer_text_into_any footer_text_new footer_version_child footer_version_child_call #footer_copy_field #footer_row_bytes "
    "#footer_text_bytes #footer_text_colour #footer_text_colour_off #footer_text_loc #footer_text_variant #footer_text_size":
        "the version line stands lower or has another colour",
    "text_align_x": "icons in text that isn't left-aligned",
    "paint_image #render_image_shift": "pictures in plugins' windows, cards and pages, and in text",
    "asset_embedded_get": "a theme's background on the login page, and plugins' pictures in place of Discord's own",
    "#text_paint_app": "nothing: the runtime has another way",
    "message_notice_new": "the notice bar's colour and button, on the Mac",
    "app_refresh_windows": "a setting changed in a window shows late",
    "#request_frame_force": "pages redraw a little late on Linux",
    "ui_task_post #ui_task_run #ui_task_location #ui_task_time": "toasts, windows and redraws wait for Discord's next frame on Linux",
    "app_update_end #app_pending_updates": "toasts and redraws come a little late on Wayland",
    "#a11y_label #a11y_role": "the names of plugins' buttons for screen readers",
    # other parts of Cinder in the same files, each off by itself
    "ui_site_chatbar_apps ui_site_chatbar_emoji ui_site_chatbar_gif ui_site_chatbar_gift ui_site_chatbar_send ui_site_chatbar_sticker":
        "plugins' buttons next to the message box",
    "rest_encode_body": "plugins that change what Discord sends",
    "rail_render rail_remeasure #rail_list": "a plugin's part below the Home button lies over the first server, and Cinder's windows wait for the first chat",
    "ui_site_rail_item #rail_items": "plugins' parts in the server list, and tooltips",
    "ui_site_typing": "plugins' parts next to the typing line",
    "ui_site_channel_toolbar": "plugins' buttons in the channel header",
    "member_list_child_call": "the place above the member list",
    "member_list_child": "the place above the member list",
    "settings_sidebar": "nothing on the Mac: only a test build asks for it",
    "rich_text_glyph_runs": "on Linux, icons in the middle of formatted text",
    "ui_site_account_panel": "the place above the account panel on older versions",
    "user_panels_child_call": "the place above the account panel",
    "member_list_child_node_call member_list_child_node": "the place above the member list on newer versions",
    "user_panels_child_node_call user_panels_child_node": "the place above the account panel on newer versions",
    "entity_read_rich_text rich_text_set_text entity_handle_clone entity_weak_drop #pane_composer": "plugins that read or write the message box",
    "click_hitbox_is_hovered click_row_render #app_propagate #listeners_mouse_down #listeners_mouse_move #row_message_id":
        "clicks on plugins' parts and on messages",
    "dm_row_render header_author_name header_time_build member_row_a member_row_b member_row_c": "plugins' parts next to names",
}


def _value(m, field):
    fields = m.get("fields")
    return fields.get(field) if isinstance(fields, dict) else None


def _version(text):
    """(1, 2, 3) of "1.2.3", or None."""
    return tuple(map(int, text.split("."))) if isinstance(text, str) and re.fullmatch(r"[0-9]{1,4}(\.[0-9]{1,4}){2}", text) else None


def _hex(value):
    return hex(value) if type(value) is int else repr(value)[:40]


def _has(m, name):
    part = m.get("fields" if name.startswith("#") else "symbols")
    return isinstance(part, dict) and part.get(name.lstrip("#")) is not None


def _too_new(m, name, since, value=None):
    """What is wrong when Cinders that m is for don't know this value of a field, or this symbol; else None."""
    least, kind, it = m.get("cinder_min"), "a field: " if value else "", value or "it"
    if since is None:
        return f"{name} ({kind}no released Cinder takes {it} yet)"
    if _version(least) is None or _version(least) < _version(since):
        return f"{name} ({kind}only Cinder {since} and later take {it}, and the map's cinder_min is {str(least)[:20]})"
    return None


def _wrong(m, name):
    """None when m has the name, and a value the runtime takes; else how to say what is wrong with it."""
    if not name.startswith("#"):
        since = SINCE_SYMBOL.get(_where(m)[0], {})
        return name if not _has(m, name) else _too_new(m, name, since[name]) if name in since else None
    name = name[1:]
    value, system = _value(m, name), _where(m)[0]
    if value is None:
        return f"{name} (a field)"
    takes = TAKES.get(system, {}).get(name)
    if takes is not None and (type(value) is not int or value not in takes):
        if isinstance(takes, range) and type(value) is int and value >= takes.stop:
            return f"{name} (a field: {_hex(value)} is more than the {_hex(takes[-1])} the runtime has room for, so the runtime has to change)"
        return f"{name} (a field: the runtime doesn't take {_hex(value)}" + ("" if isinstance(takes, range) else
                                                                           f", it knows {' and '.join(map(hex, takes))}") + ")"
    if type(value) is int and (name, value) in SINCE.get(system, {}):
        said = _too_new(m, name, SINCE[system][name, value], _hex(value))
        if said:
            return said
    for part, more, whole in FITS.get(system, ()):
        size = _value(m, whole)
        if part == name and type(size) is int and value + more > size:
            return f"{name} (a field: {_hex(value)} doesn't fit into {whole}, {_hex(size)})"
    return None


def lacks(m, needs):
    """The needs that m doesn't meet, as names. Of alternatives, the one the least is missing of; of equals one that m
    has and can't use, then the first."""
    out = []
    for need in needs.split():
        only_with, _, need = need.rpartition("?")
        if only_with and not _has(m, only_with):
            continue
        ways = [([w for w in (_wrong(m, n) for n in way.split("+")) if w], all(_has(m, n) for n in way.split("+")))
                for way in need.split("|")]
        out += [w for w in min(ways, key=lambda way: (len(way[0]), not way[1]))[0] if w not in out]
    return out


@functools.lru_cache(maxsize=1)
def _all_exceptions():
    try:
        with open(EXCEPTIONS, encoding="utf-8") as f:
            said = json.load(f)
    except (OSError, ValueError) as e:
        return {}, f"map_exceptions.json can't be read, so it allows nothing: {type(e).__name__}"
    return (said, None) if isinstance(said, dict) else ({}, "map_exceptions.json isn't a list of maps, so it allows nothing")


def exceptions(name):
    """({feature: reason}, [what is wrong]) of map_exceptions.json for the map of this name. An entry that isn't right
    allows nothing, and it stops no other map."""
    said, wrong = _all_exceptions()
    if wrong or name not in said:
        return {}, [wrong] if wrong else []
    features = said[name]
    system = next((NEEDS[p, a] for p, a in NEEDS if f"-{p}-{a}-" in name and name.endswith(".json")), {})
    if not isinstance(features, dict) or not features:
        return {}, [f"The entry of {name} in map_exceptions.json has no features, so it allows nothing"]
    good = {f: why for f, why in features.items() if f in system and isinstance(why, str) and len(why.split()) >= 3}
    return good, [f"{f!r} in map_exceptions.json isn't a feature of {name}, or has no reason, so it allows nothing" for f in features if f not in good]


def _where(m):
    d = m.get("discord") if isinstance(m, dict) else None
    d = d if isinstance(d, dict) else {}
    return (str(d.get("platform")), str(d.get("arch"))), "-".join(str(d.get(k)) for k in ("channel", "platform", "arch", "build")) + ".json"


def known(m):
    """Whether there is a list for the system of the map m."""
    return _where(m)[0] in NEEDS


def missing(m):
    """{feature: Missing(what people would lose, the names of what is missing, the reason of the exception or None)}
    of what the map m lacks; {} when it has everything, or for a system without a Cinder."""
    system, name = _where(m)
    if system not in NEEDS:
        return {}
    (allowed, _), out = exceptions(name), {}
    for feature, needs in NEEDS[system].items():
        gone = lacks(m, needs)
        if gone:
            out[feature] = Missing(LOSES[feature], gone, allowed.get(feature))
    return out


def version():
    """Changes with this list and the exceptions, so that a map refused by the old ones is looked at again."""
    h = hashlib.sha256()
    for path in (os.path.abspath(__file__), EXCEPTIONS):
        with open(path, encoding="utf-8") as f:
            h.update(f.read().encode())
    return h.hexdigest()


SYSTEMS = {"win": "Windows", "linux": "Linux", "osx": "Mac"}


def _sentence(m, items):
    return f"on {SYSTEMS[_where(m)[0][0]]}, " + "; ".join(f"{x.loses} (missing: {', '.join(x.names)})" for x in items)


def why_not(m):
    """Why the map m isn't good enough, in one sentence, or None. An exception with a reason counts."""
    items = [x for x in missing(m).values() if not x.reason]
    return _sentence(m, items) if items else None


def excepted(m):
    """The exceptions of the map m as sentences: those it uses, those it doesn't need any more, and what is wrong with them."""
    if not known(m):
        return []
    gone, (_, name) = missing(m), _where(m)
    allowed, wrong = exceptions(name)
    return wrong + [f"EXCEPTION, {_sentence(m, [gone[f]])}. Allowed because: {why}" if f in gone else
            f"The exception for {f!r} isn't needed any more: take it out of tools/map_exceptions.json" for f, why in allowed.items()]


def main(argv=None):
    bad = 0
    for path in argv if argv is not None else sys.argv[1:]:
        with open(path, encoding="utf-8") as f:
            m = json.load(f)
        why = why_not(m)
        bad += bool(why)
        print(f"{os.path.basename(path)}: {why or ('has every must-have' if known(m) else 'no Cinder for this system, so nothing to check')}")
        for line in excepted(m):
            print(f"  {line}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
