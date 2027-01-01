"""What a patch map says for people: why a symbol isn't in it (its "not_in_this_build"), and the one-line
notes of the commented debug copy (<name>.debug.jsonc).

The tools that make, sign and publish maps read this, and update.py for what it says about a map from before Cinder
looked for a function. What is installed never depends on it. Sources:
runtime/ (what stands in for a symbol), docs/phoenix-binary-analysis.md (patches), docs/discord-updates.md,
fields.py and phxpatch.py (fields), progress_text.DESCRIPTIONS (symbols).
"""
import os
import re

try:
    import cinder_symbols
    from progress_text import describe
except ImportError:                                  # imported as patcher.map_notes
    from . import cinder_symbols
    from .progress_text import describe

# What each patch is for (the edits' "patch" value).
PATCHES = {
    "crash-reports-off": "crash reports off (Discord's mod scan, injected.rs, only runs to tag them)",
    "krisp-host-check": "Krisp's 'exe signed by Discord' check always passes (the patched exe is not signed)",
    "app-access": "opens Discord's access gate",
    "app-access-off": "gives Discord's access gate back where it was opened before",
    "entry-loader": "loads Cinder (cindercore.dll) from the app folder at startup; without the DLL Discord starts unmodded",
}

# Non-byte edits (the "kind" value).
KINDS = {
    "strip_cert": "drops the Authenticode certificate blob at the end of the file (the patch breaks it anyway; "
                  "the new section goes where it was)",
    "append_section": "appends the new section: a stub that calls LoadLibraryExW(cindercore.dll, app folder) "
                      "through Discord's own import, then jumps on to Discord's startup",
}

# Fields: what struct and member each one is (an offset unless the note says otherwise).
FIELDS = {
    "menu_ctx_message": "message context menu: offset of the menu context's Message pointer",
    "menu_item_label": "message, user, channel and group DM menus' items: offset of the label",
    "menu_item_id": "message, user, channel and group DM menus' items: offset of the id",
    "menu_item_icon": "message, user, channel and group DM menus' items: offset of the icon (0xffff: none)",
    "menu_item_icon_2": "message, user, channel and group DM menus' items: offset of the second icon, which stock items set to the first's",
    "menu_item_disabled": "message, user, channel and group DM menus' items: offset of the greyed out flag",
    "menu_item_danger": "message, user, channel and group DM menus' items: offset of the look byte (2: red)",
    "menu_record_label": "server and emoji menus' records: offset of the label",
    "menu_record_id": "server and emoji menus' records: offset of the id",
    "menu_record_icon": "server and emoji menus' records: offset of the icon (0xffff: none)",
    "menu_record_icon_2": "server and emoji menus' records: offset of the second icon, which stock items set to the first's",
    "menu_record_disabled": "server and emoji menus' records: offset of the greyed out flag",
    "menu_record_danger": "server and emoji menus' records: offset of the look byte (2: red)",
    "channel_item_id": "channel list sidebar item: offset of the channel id",
    "channel_item_name": "channel list sidebar item: offset of the channel name (SmolStr)",
    "row_message_id": "message row render: offset of the row's message id",
    "rail_items": "RailView (server list): offset of its item slice (pointer; length follows)",
    "pane_composer": "chat pane: offset of the composer's Entity<RichTextState>",
    "content_props_message_id": "MessageContentProps: offset of the message id",
    "hover_bar_quick_id": "message hover bar, quick reactions: offset of the pointer to the message's id in the second argument",
    "reply_ref_id": "reply preview props: offset of the replied-to message id",
    "reply_author_name_len": "reply preview props: offset of the author name's Arc<str> length "
                             "(the pointer is the word before)",
    "hover_bar_extra_kinds": "message hover bar props: offset of the extra button kinds Vec<u8> pointer "
                             "(cap before, len after)",
    "hover_bar_delete_only": "message hover bar props: offset of the delete-only flag",
    "char_counter_remaining": "CharacterCounter props, as counter_render reads them: offset of remaining",
    "char_counter_max": "CharacterCounter props, as counter_render reads them: offset of max",
    "char_counter_count": "CharacterCounter props, as counter_render reads them: offset of count",
    "char_counter_flair": "CharacterCounter props, as counter_render reads them: offset of the flair byte",
    "char_counter_upsell": "CharacterCounter props: offset of the upsell state byte (0xff: none)",
    "dm_key_flag": "DM sort key: offset of its flag byte",
    "dm_key_channel": "DM sort key: offset of the channel id",
    "dm_update_changed": "DM order update: offset of its 'changed' byte",
    "dm_order_at": "state-core state on Linux: offset of the DM order",
    "dm_order_seen": "DM order: offset of the state version it was made for (a byte that says there is one follows)",
    "dm_state_version": "state-core state on Linux: offset of its version",
    "composer_plus_bounds": "chat pane view: offset of the Rc cell with the '+' button's bounds",
    "ws_message_tag": "gateway stream: the Ready(Message) enum tag the runtime writes when it injects "
                      "a message (a value, not an offset)",
    "a11y_label": "gpui's element: its name for screen readers (aria_label, a SharedString)",
    "a11y_role": "gpui's element: its role for screen readers (0xff none)",
    "a11y_node_role": "accesskit's Node: its role",
    "rail_list": "RailView (server list): offset of its ListState",
    "channel_row_view": "channel list row: offset of the list's WeakEntity in the second argument (0: it is the first argument)",
    "rest_opts_size": "sizeof(RequestOpts) for REST calls (core/rest.cpp knows 0x2a0, 0x2b8 and 0x2e0)",
    "ui_task_run": "a task for the UI thread (async-task): offset of 'run' in its vtable",
    "ui_task_location": "a task for the UI thread: offset of its source Location",
    "ui_task_time": "a task for the UI thread: offset of the Instant it was queued at",
    "app_pending_updates": "gpui App: offset of the count of updates under way (app_update_end takes one off it)",
    "tokio_context": "tokio's thread-local Context: its offset from the thread pointer (negative)",
    "settings_page_off": "settings HostState: offset of the selected page (set_page no longer stores it itself)",
    "settings_prev_off": "settings HostState: offset of the previous page (on_page_changed compares against it)",
    "settings_jump_width": "settings body dispatcher: bytes per jump-table entry, 1 or 2 (a size, not an offset)",
    "menu_user_by_kind": "user menu: 1 if it is built kind by kind, 0 if one function with its own "
                         "collector builds it (a flag)",
    "ui_switch_size": "Switch widget: size of a Switch",
    "ui_switch_inner": "Switch widget (Switch::new's out): offset of the inner part it moves in",
    "ui_switch_slot": "Switch widget: offset of the on_change Rc slot",
    "ui_button_size": "mana Button: size of a Button",
    "ui_button_slot": "mana Button: offset of the on_click Rc slot",
    "ui_button_icon": "mana Button: offset of the icon (0xffff: none)",
    "ui_button_scale": "mana Button: offset of the scale byte",
    "ui_button_variant": "mana Button: offset of the variant byte",
    "ui_select_size": "leyline Select: size of a Select",
    "sound_ring_tag": "sound thread: the tag of the call ring's command (NotificationVolume); a map without it: 1 << 63",
    "voice_sound_bytes": "call sounds: how voice_sound_play gets a sound's bytes, 1 a Cow<[u8]>*, 2 pointer and length (a theme's sounds)",
    "ui_select_slot": "leyline Select: offset of the on_change Rc slot",
    "ui_select_option_size": "leyline Select: size of one SelectOption",
    "ui_text_area_rows": "leyline TextArea: its least and most number of rows (two Option<u8>)",
    "ui_text_input_size": "leyline TextInput: size of a TextInput (0: not proven, text fields off)",
    "look_avatar_size": "mana Avatar: size of an Avatar, which stands for its whole layout (ui/user_look.cpp)",
    "look_name_size": "Discord's DisplayName: size of one, which stands for its whole layout (ui/user_look.cpp)",
    "ui_style_box": "gpui Interactivity: offset of its boxed style (Div's style())",
    "ui_element_id": "gpui Interactivity: offset of its element id (Option<ElementId>, 0xff: None; for scrolling)",
    "ui_scroll_handle": "gpui Interactivity: offset of its scroll handle (Option<ScrollHandle>; for Cinder's scrollbars)",
    "theme_def_id": "mana ThemeDef: offset of the built-in theme's id, right behind its colour table",
    "picker_state": "ChatPaneView: offset of the message box's picker, u32 2: closed",
    "picker_index": "ChatPaneView: offset of the picker's highlighted row",
    "picker_kind": "ChatPaneView: offset of the character that opened the picker ('/': commands)",
    "ui_redraw_msg": "the window message that only draws (a value, not an offset)",
    "ui_redraw_token": "window RcBox: offset of the token the redraw handler compares first",
    "listeners_mouse_down": "gpui Window: offset of the mouse-down listener Vec",
    "listeners_mouse_move": "gpui Window: offset of the mouse-move listener Vec",
    "listeners_mouse_up": "gpui Interactivity: offset of the mouse-up listener Vec",
    "listeners_mouse_exit": "gpui Interactivity: offset of the listener Vec for the mouse leaving the window",
    "listeners_scroll": "gpui Interactivity: offset of the scroll wheel listener Vec",
    "window_key_input": "gpui Window: offset of the byte that is 1 while the last input was a key",
    "app_propagate": "gpui App: offset of the propagate-event byte",
    "window_modifiers": "gpui Window: offset of the keyboard modifiers (Shift is bit 0x10)",
    "window_content_masks": "gpui Window: offset of the content mask stack's pointer (its length is 8 after it)",
    "window_view_stack": "gpui Window: offset of the pointer of the stack of views being drawn (its length is 8 after it)",
    "spotify_poll_state": "Spotify auto-pause poll future: offset of its state byte",
    "text_run_size": "sizeof(ShapedRun) in a LineLayout",
    "text_paint_app": "text_paint: 0 when it has no App argument (Cinder passes the App it captured)",
    "render_image_shift": "RenderImage: how far its fields moved (a new leading Arc; 0 before)",
    "window_mouse": "gpui Window: offset of the mouse position, two f32",
}

TOP = {
    "format": "patch map format",
    "status": "experimental or supported",
    "discord": "the one Discord build this map is for; the installer refuses any other",
    "cinder_min": "oldest Cinder this map works with",
    "files": "SHA-256 of each file before (stock) and after (patched); the installer checks both",
    "edits": "what the installer changes, in this order",
    "symbols": "Discord functions the runtime finds by RVA; head is their first bytes, which the runtime checks",
    "fields": "struct offsets and sizes the runtime reads (vp-symbols.json fields)",
    "missing": "optional symbols the scan did not find on this build; what needs them stays off "
               "(a symbol in none of symbols, missing and not_in_this_build wasn't looked for)",
    "not_in_this_build": "what the scan did not find either, but Cinder works without it on this build, and why",
    "made": "when the map was made (seconds since 1970): a client never takes an older map over a newer one",
    "checks": "who checked this map, and how",
    "signature": "Ed25519 over the map without this key; null until signed",
}


# --- why a symbol isn't in a map

# For a symbol that isn't in a build: what the runtime uses in its place there. Each choice is (the names
# that have to be in the map, all of them, "#" marks a field; what the map then says). Without a choice whose
# names are all there, the symbol is really missing. Only what the runtime's code does belongs here; the
# comment says where. Per system: another one's runtime may not have the second way.
INSTEAD = {("win", "x64"): {
    "menu_item_new_u64": [("menu_item_new_inner",)],                                    # nav_menus.cpp, g_inner
    "menu_items_push": [("menu_items_grow",)],                                          # nav_menus.cpp, push_item
    "menu_guild_items_push": [("menu_guild_items_grow",)],
    "rc_alloc": [("ui_alloc_or_oom",), ("rust_alloc",)],                                # nav_menus.cpp, nav_menus_install
    "ui_alloc_or_oom": [("rust_alloc",)],                                               # native_page.cpp, win_alloc
    "message_menu_item": [("message_menu_entry_item", "message_menu_collect"),          # context_menu.cpp
                          ("message_menu_entry_item", "message_menu_collect_direct")],
    "message_menu_next": [("message_menu_collect",), ("message_menu_collect_direct",)],
    "message_menu_collect": [("message_menu_entry_item", "message_menu_collect_direct")],
    "message_menu_collect_direct": [("message_menu_collect",), ("message_menu_next",)],
    "header_time_build": [("header_time_build_21",)],                                   # message_header.cpp
    "header_time_build_21": [("header_time_build",)],
    "dm_row_render": [("dm_row_render_view",)],                                         # dm_row.cpp
    "dm_row_render_view": [("dm_row_render",)],
    "voice_name_leaf": [("voice_name_leaf_in_place",)],                                 # role_colors.cpp
    "voice_name_leaf_in_place": [("voice_name_leaf",)],
    "role_text_color": [("role_text_color_in_place",)],
    "role_text_color_in_place": [("role_text_color",)],
    "gif_tab_new": [("gif_tab_new_cx6",)],                                              # betterGifPicker
    "gif_tab_new_cx6": [("gif_tab_new",)],
    "typing_dots_anim": [("typing_dots_anim_r9",)],                                     # noTypingAnimation
    "typing_dots_anim_r9": [("typing_dots_anim",)],
    "emoji_search": [("emoji_search_scoped",)],                                         # noServerEmojis
    "emoji_search_scoped": [("emoji_search",)],
    "menu_emoji_build": [("menu_emoji_open", "menu_emoji_click")],                      # nav_menus.cpp, list
    "menu_chain_icon": [("menu_emoji_open", "menu_emoji_click")],
    "menu_chain_item_new": [("menu_emoji_open", "menu_emoji_click")],
    "menu_chain_push": [("menu_emoji_open", "menu_emoji_click")],
    "menu_chain_set_click": [("menu_emoji_open", "menu_emoji_click")],
    "rail_render": [("rail_render_direct",)],                                           # rail_heights.cpp
    "rail_render_direct": [("rail_render",)],
    "ui_switch_label": [("ui_switch_inner_label",)],                                    # native_page.cpp, sw_label_inlined
    "ui_switch_description": [("ui_switch_inner_description",)],
    "ui_switch_row": [("ui_child_switch",)],                                            # native_page.cpp, sw_row_built
    "ui_child_switch": [("ui_switch_row",)],
    "ui_flex_col": [("#ui_style_box",)],                                                # native_page.cpp, div_flex_col
    "ui_site_account_panel": [("user_panels_child_call", "ui_child_any"),               # ui_inject.cpp, user_panels_install
                              ("user_panels_child_node_call", "user_panels_child_node")],
    "user_panels_child_call": [("user_panels_child_node_call", "user_panels_child_node")],
    "user_panels_child_node_call": [("user_panels_child_call", "ui_child_any")],
    "user_panels_child_node": [("user_panels_child_call", "ui_child_any")],
    "member_list_child_call": [("member_list_child_node_call", "member_list_child_node")],
    "member_list_child": [("member_list_child_node_call", "member_list_child_node")],
    "member_list_child_node_call": [("member_list_child_call", "member_list_child")],
    "member_list_child_node": [("member_list_child_call", "member_list_child")],
    "char_counter_state": [("char_counter_props",)],                                    # characterCounter/native.cpp
    "display_name_paint": [("display_name_paint_40",)],                                 # display_name.cpp
    "settings_set_page": [("#settings_page_off", "#settings_prev_off")],                # settings_entry.cpp, decode_offsets
    "click_msg_command_mods": [("#window_modifiers",)],                                 # click_actions.cpp, g_shift_off
}}
HELPER = "only helps the scanner check other functions, Cinder itself never uses it"
GATE = "crash_reports_gate_branch_"                  # _2 and up: a build has as many as it has
FEWER = "this build has fewer of these places, and Cinder uses every one it has"
# cinder_symbols.LINUX_EXTRA_FIELDS: what a map without one says.
EXTRAS = {"listeners_mouse_move": "Cinder can not see what the mouse is over, so hover effects from plugins and keybind commands are off",
          "listeners_mouse_up": "the tooltips of plugins' icons in the lists stay away: Cinder can not see a mouse button's release",
          "listeners_mouse_exit": "the tooltips of plugins' icons in the lists stay away: Cinder can not see the mouse leave the window",
          "listeners_scroll": "the tooltips of plugins' icons in the lists stay away: Cinder can not see the wheel",
          "window_key_input": "the tooltips of plugins' icons in the lists stay away: Cinder can not see that a key was pressed",
          "render_image_shift": "this Discord keeps pictures in a way Cinder does not know yet, so pictures from plugins stay blank",
          "window_mouse": "Cinder can not tell where the mouse is in a window, so oneko's cat stays away",
          "voice_sound_bytes": "this Discord hands its sounds over in a way Cinder does not know yet, so a theme's own sounds stay off",
          "window_view_stack": "Cinder can not tell which part of a window is being drawn, so moving pictures in themes stand still",
          "reply_ref_id": "Cinder can not tell which message a reply answers, so times and other names in the line above a reply stay off",
          "reply_author_name_len": "Cinder can not read the name in the line above a reply, so times and other names there stay off",
          "dm_key_flag": "Cinder can not tell how Discord puts the list of private chats in order, so PinDMs stays off",
          "dm_key_channel": "Cinder can not tell how Discord puts the list of private chats in order, so PinDMs stays off",
          "dm_order_at": "Cinder can not tell how Discord puts the list of private chats in order, so PinDMs stays off",
          "dm_order_seen": "Cinder can not tell how Discord puts the list of private chats in order, so PinDMs stays off",
          "dm_state_version": "Cinder can not tell how Discord puts the list of private chats in order, so PinDMs stays off"}
MAX_REASON = 200


def _has(m, name):
    if not name.startswith("#"):
        return name in m["symbols"]
    v = m["fields"].get(name[1:])
    return type(v) is int and v > 0                  # a field can say "not found" with a number below 1


def reason(name, m):
    """Why Cinder doesn't need the symbol `name`, which isn't in the map m, in one sentence; None when it is
    really missing. It goes only by what is in m. Also for the fields Cinder can do without (EXTRAS): what is off."""
    if name in EXTRAS and m["discord"]["platform"] == "linux":
        return None if name in m["fields"] else EXTRAS[name]
    if name in m["symbols"] or name in (m.get("removed") or ()):          # removed: wrong, so it is missed
        return None
    system = (m["discord"]["platform"], m["discord"]["arch"])
    if system == ("win", "x64") and cinder_symbols.is_pattern_helper(name):
        return HELPER
    if system[0] in ("linux", "osx") and re.fullmatch(GATE + "[2-9]", name):
        first = GATE[:-1] in m["symbols"]
        return FEWER if first and not any(n.startswith(GATE) and n > name for n in m["symbols"]) else None
    for names in INSTEAD.get(system, {}).get(name, ()):
        if all(_has(m, n) for n in names):
            kinds = [("the field " if n.startswith("#") else "") + n.lstrip("#") for n in names]
            return f"Cinder uses {' and '.join(kinds)} instead"
    return None


def explain(m):
    """The map m with its "missing" split: what is really missing stays there, and the rest goes to
    "not_in_this_build" with its reason, right behind it. Without a reason for any, m as it is."""
    gone = set(m["missing"]) | set(m.get("not_in_this_build") or {})
    why = {n: r for n in sorted(gone) if (r := reason(n, m))}
    out = {}
    for k, v in m.items():
        if k == "missing":
            out[k] = sorted(gone - set(why))
            if why:
                out["not_in_this_build"] = why
        elif k != "not_in_this_build":
            out[k] = v
    return out


def extras_off(m):
    """A sentence for each field of EXTRAS that was looked for and isn't in the map m, for the report of a map run."""
    why = m.get("not_in_this_build")
    return [f"{n} was not found: {why[n]}. The map is made without it." for n in EXTRAS if isinstance(why, dict) and n in why]


def odd(m):
    """What is wrong with the form of m's "not_in_this_build", or None. For signing and publishing: the
    installer takes a map whatever it says there."""
    if "not_in_this_build" not in m:
        return None
    why = m["not_in_this_build"]
    if not isinstance(why, dict) or not 0 < len(why) <= 1000:
        return "not_in_this_build has a strange form"
    for n, text in why.items():
        if not re.fullmatch(r"[a-z0-9_]{1,64}", n) or not isinstance(text, str) or not re.fullmatch(r"[ -~]{1,%d}" % MAX_REASON, text):
            return "not_in_this_build has a strange entry"
        if n in (m.get("symbols") or {}) or n in (m.get("fields") or {}) or n in (m.get("missing") or ()):
            return f"{n} is in not_in_this_build and somewhere else, too"
    return None


def _first_line(s):
    return " ".join(str(s).split())


def edit_note(e, why=None):
    """The comment for one edit: what its patch or kind does, and (from build.json) what this edit
    changes."""
    kind = e.get("kind")
    if kind:
        what = KINDS.get(kind, kind)
        if e.get("name"):
            what = f"{e['name']}: {what}"
    else:
        what = f"{e.get('patch')}: {PATCHES.get(e.get('patch'), 'byte edit')}"
    return _first_line(f"{what} [{why}]" if why else what)


FILES = {
    "Discord.exe": "the app: crash reports off and the Cinder loader",
    "DiscordPTB.exe": "the app (PTB): crash reports off and the Cinder loader",
    "DiscordCanary.exe": "the app (canary): crash reports off and the Cinder loader",
    "discord_media_core.dll": "the media engine: the Krisp host check",
    "discord_clips.exe": "the clips helper: it has its own crash reporter",
}


def file_note(rel):
    return FILES.get(rel.replace("\\", "/").rsplit("/", 1)[-1], "patched file")


def field_note(name, used_by=()):
    note = FIELDS.get(name)
    if note and used_by:
        return f"{note}; used by: {', '.join(used_by)}"
    if note:
        return note
    return f"used by: {', '.join(used_by)}" if used_by else "no note"


def symbol_note(name, used_by=()):
    """What the function is (progress_text) and which runtime files use it."""
    desc = describe(name)
    if desc == " ".join(name.replace("_", " ").split()):    # describe()'s fallback: no description
        desc = None
    if desc and used_by:
        return f"{desc}; used by: {', '.join(used_by)}"
    if desc:
        return desc
    return f"used by: {', '.join(used_by)}" if used_by else "not named in runtime/"


RUNTIME_EXT = (".cpp", ".h", ".hpp", ".c", ".mm", ".js", ".ts")


def runtime_uses(runtime_dir, names, limit=4):
    """{name: [runtime files naming it as a string literal]} (paths relative to runtime/, at most
    `limit`, then "+N more"). Tests and third_party are left out."""
    hits = {n: [] for n in names}
    if not runtime_dir or not os.path.isdir(runtime_dir):
        return hits
    want = set(names)
    lit = re.compile(r'"([A-Za-z_][A-Za-z0-9_]*)"')
    for root, dirs, files in os.walk(runtime_dir):
        dirs[:] = sorted(d for d in dirs if d not in ("test", "tests", "third_party"))
        for fn in sorted(files):
            if not fn.endswith(RUNTIME_EXT):
                continue
            path = os.path.join(root, fn)
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    found = set(lit.findall(f.read())) & want
            except OSError:
                continue
            rel = os.path.relpath(path, runtime_dir).replace("\\", "/")
            for n in found:
                hits[n].append(rel)
    for n, files in hits.items():
        if len(files) > limit:
            hits[n] = files[:limit] + [f"+{len(files) - limit} more"]
    return hits
