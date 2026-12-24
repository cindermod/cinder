"""One-line notes for the commented debug copy of a patch map (<name>.debug.jsonc).

Only tools/patchmap.py reads this; the installer and the runtime never do. Sources:
docs/phoenix-binary-analysis.md (patches), docs/discord-updates.md,
fields.py and phxpatch.py (fields), progress_text.DESCRIPTIONS (symbols).
"""
import os
import re

try:
    from progress_text import describe
except ImportError:                                  # imported as patcher.map_notes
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
    "channel_item_id": "channel list sidebar item: offset of the channel id",
    "channel_item_name": "channel list sidebar item: offset of the channel name (SmolStr)",
    "row_message_id": "message row render: offset of the row's message id",
    "rail_items": "RailView (server list): offset of its item slice (pointer; length follows)",
    "pane_composer": "chat pane: offset of the composer's Entity<RichTextState>",
    "content_props_message_id": "MessageContentProps: offset of the message id",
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
    "composer_plus_bounds": "chat pane view: offset of the Rc cell with the '+' button's bounds",
    "ws_message_tag": "gateway stream: the Ready(Message) enum tag the runtime writes when it injects "
                      "a message (a value, not an offset)",
    "rest_opts_size": "sizeof(RequestOpts) for REST calls (core/rest.cpp knows 0x2a0, 0x2b8 and 0x2e0)",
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
    "ui_select_slot": "leyline Select: offset of the on_change Rc slot",
    "ui_select_option_size": "leyline Select: size of one SelectOption",
    "ui_text_input_size": "leyline TextInput: size of a TextInput (0: not proven, text fields off)",
    "ui_style_box": "gpui Interactivity: offset of its boxed style (Div's style())",
    "ui_element_id": "gpui Interactivity: offset of its element id (Option<ElementId>, 0xff: None; for scrolling)",
    "theme_def_id": "mana ThemeDef: offset of the built-in theme's id, right behind its colour table",
    "picker_state": "ChatPaneView: offset of the message box's picker, u32 2: closed",
    "picker_index": "ChatPaneView: offset of the picker's highlighted row",
    "picker_kind": "ChatPaneView: offset of the character that opened the picker ('/': commands)",
    "ui_redraw_msg": "the window message that only draws (a value, not an offset)",
    "ui_redraw_token": "window RcBox: offset of the token the redraw handler compares first",
    "listeners_mouse_down": "gpui Window: offset of the mouse-down listener Vec",
    "listeners_mouse_move": "gpui Window: offset of the mouse-move listener Vec",
    "app_propagate": "gpui App: offset of the propagate-event byte",
    "window_modifiers": "gpui Window: offset of the keyboard modifiers (Shift is bit 0x10)",
    "window_content_masks": "gpui Window: offset of the content mask stack's pointer (its length is 8 after it)",
    "spotify_poll_state": "Spotify auto-pause poll future: offset of its state byte",
    "text_run_size": "sizeof(ShapedRun) in a LineLayout",
    "text_paint_app": "text_paint: 0 when it has no App argument (Cinder passes the App it captured)",
    "render_image_shift": "RenderImage: how far its fields moved (a new leading Arc; 0 before)",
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
               "(a symbol neither here nor in symbols wasn't looked for)",
    "made": "when the map was made (seconds since 1970): a client never takes an older map over a newer one",
    "checks": "who checked this map, and how",
    "signature": "Ed25519 over the map without this key; null until signed",
}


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
