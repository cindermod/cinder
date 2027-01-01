"""What the build progress window says, in plain words. Plain data (standard library only): the
Windows patcher (update.py) and the mac launcher (cinder_mac.py) both read it.

DESCRIPTIONS names, for every symbol declared in cinder_symbols.py, the part of Discord its finder
locates; the window shows "Locating <description> (i of n)". PATCHES does the same for the binary
patches ("Patching: <text>"). Both windows are narrow: the mac step label is ~390 px of 13 pt text
(it cuts a longer line with "..."), the Windows one (launcher/cinder.py) 52 widths of "0", which
holds about 56 characters of ordinary text and cuts the rest off. So a whole line stays within
MAX_LINE characters: keep a description to 34 at most. patcher/tests/test_progress_text.py checks that every declared symbol has
one and that every line fits.

A name with no entry still shows: the generated pattern helpers (cinder_symbols.is_pattern_helper)
get a generic text, anything else its id with spaces for underscores.

The scan also has a second channel for the installers' live list (ScanReport below): one record per
line in progress-detail.txt next to progress.txt, which keeps its one "<percent>\t<text>" line for
the narrow windows. GROUPS sorts the symbols into the parts of Discord a headline names.
"""
import os

MAX_LINE = 56

DESCRIPTIONS = {
    # Startup safety
    "crash_reports_gate_branch": "the crash report switch",
    "crash_reports_gate_branch_2": "the crash report switch, part 2",
    "crash_reports_gate_branch_3": "the crash report switch, part 3",
    "crash_reports_gate_branch_4": "the crash report switch, part 4",
    "gateway_peek": "the reader for live Discord events",
    "gateway_parse_a": "the live event parser, part 1",
    "gateway_parse_b": "the live event parser, part 2",
    # Gateway: decoding and the event stream
    "gateway_decode": "the live event decoder",
    "gateway_on_message": "the handler for incoming events",
    "gateway_decode_text": "the live event text decoder",
    "gateway_poll": "the live connection's main loop",
    "gateway_ws_next": "the live connection's next message",
    "gateway_utf8_got": "the live event text check, part 1",
    "gateway_utf8_ret_a": "the live event text check, part 2",
    "gateway_utf8_ret_b": "the live event text check, part 3",
    "ws_buffer_frame_a": "the outgoing data buffer, part 1",
    "ws_buffer_frame_b": "the outgoing data buffer, part 2",
    "bytes_static_clone": "a data copying helper",
    # REST and async
    "rest_request": "the request to Discord's servers",
    "rest_encode_body": "the server request packer",
    "rest_future_poll": "the wait for server replies",
    "rest_future_drop": "the server request cleanup",
    "tokio_try_current": "the background task runner",
    "tokio_enter": "the background task entry point",
    "rust_dealloc": "the memory release function",
    "rust_alloc": "the memory allocation function",
    # Text paint
    "text_paint": "the code that draws text",
    "wrapped_line_paint": "the code that draws wrapped lines",
    "shaped_line_paint": "the code that draws a line of text",
    "shaped_line_paint_runs": "the code that draws styled text",
    "rich_text_glyph_runs": "the formatted text painter",
    "icon_names": "Discord's list of icons",
    # Message context menu
    "message_menu_item": "the message right-click menu",
    "message_menu_entry_item": "the message right-click menu",
    "message_menu_next": "the message menu's item list",
    "message_menu_collect": "the message menu builder",
    "message_menu_collect_direct": "the message menu builder",
    # Settings
    "settings_sidebar": "the settings sidebar",
    "settings_page_vec": "the list of settings pages",
    "settings_page_icons": "the settings page icons",
    "settings_page_title": "the settings page titles",
    "settings_set_page": "the settings page switcher",
    "settings_page_changed": "the settings page-change handler",
    "settings_page_visible": "the settings page visibility check",
    "settings_category_header": "the settings category headings",
    "settings_page_dispatch": "the settings page loader",
    "settings_page_dispatch_closure": "the settings page loader",
    "settings_page_has_view": "the settings pages' views",
    "settings_page_subnav": "the entries under a settings page",
    "settings_category_table": "the settings category table",
    "settings_page_dispatch_table": "the settings page loader table",
    "settings_page_dispatch_base": "the settings page loader start",
    # Native pages: the widgets Cinder's own settings pages are built from
    "ui_div": "Discord's basic box widget",
    "ui_flex": "the row layout",
    "ui_flex_col": "the column layout",
    "ui_gap": "the gap between widgets",
    "ui_spacing": "the spacer widget",
    "ui_style_mut": "the widget style editor",
    "ui_items_center": "the centring layout",
    "ui_child_div": "the add-a-box helper",
    "ui_child_str": "the add-text helper",
    "ui_child_any": "the add-a-widget helper",
    "ui_child_button": "the add-a-button helper",
    "ui_child_text_input": "the add-a-text-box helper",
    "ui_child_switch": "the add-a-switch helper",
    "ui_div_into_any": "the box-to-widget converter",
    "ui_select_into_any": "the dropdown-to-widget converter",
    "ui_deferred_into_any": "the delayed-widget converter",
    "look_avatar_new": "the avatar widget",
    "look_avatar_into_any": "the avatar-to-widget converter",
    "look_pictures": "the moving-picture helper",
    "look_name_new": "the display name widget",
    "look_name_into_any": "the name-to-widget converter",
    "ui_switch_new": "the on/off switch widget",
    "ui_switch_label": "the on/off switch label",
    "ui_switch_description": "the on/off switch description",
    "ui_switch_inner_label": "the on/off switch label (built in)",
    "ui_switch_inner_description": "the switch description (built in)",
    "ui_switch_row": "the on/off switch row",
    "ui_button_new": "the button widget",
    "ui_select_new": "the dropdown widget",
    "ui_select_label": "the dropdown label",
    "ui_select_value": "the dropdown's chosen value",
    "ui_select_options": "the dropdown's options",
    "ui_select_option_new": "the dropdown option maker",
    "ui_select_option_new_str": "the dropdown option maker (text)",
    "ui_field_state_new": "the form field memory",
    "ui_field_state_new_multi": "the memory of a large text box",
    "ui_text_area_new": "the large text box",
    "ui_text_area_placeholder": "the large text box placeholder",
    "ui_child_text_area": "the add-a-large-text-box helper",
    "ui_field_state_text": "the form field's text",
    "ui_text_input_new": "the text box widget",
    "ui_text_input_placeholder": "the text box placeholder",
    "ui_entity_map_get": "the widget state lookup",
    "ui_update_entity": "the widget state updater",
    "ui_field_set_value_call": "the form field value setter",
    "ui_field_set_value_vtable": "the form field value setter table",
    "ui_alloc_or_oom": "the widget memory allocator",
    "ui_gpui_wndproc": "the window message handler",
    "ui_app_notify": "the screen refresh request",
    "scroll_handle_new": "the scroll area maker",
    # Modals and redraws
    "modal_open": "the pop-up window opener",
    "modal_close": "the pop-up window closer",
    "modal_opts_vtable_lea": "the pop-up window options",
    "workspace_lookup": "the main window lookup",
    "smol_str_new": "the short-text helper",
    "window_request_frame": "the window redraw request",
    "ui_task_post": "the task queue of Discord's window",
    "app_update_end": "the end of a change to the window",
    "app_refresh_windows": "the refresh of all windows",
    # Themes and toasts
    "theme_current": "the current theme",
    "theme_resolve": "the theme colour lookup",
    "theme_rebuild_derived": "the theme rebuilder",
    "theme_builtin": "the built-in themes",
    "settings_body": "the page of the settings",
    "settings_body_background": "the background of the settings",
    "chat_column": "the area beside the channel list",
    "chat_column_background": "the background of the chat area",
    "friends_page": "the friends page",
    "theme_tokens_json": "the theme colour list",
    "toast_show": "the pop-up notice (toast)",
    "smolstr_new": "the short-text helper (toasts)",
    # Plugin element sites: where plugins add things to Discord's UI
    "ui_site_rail_item": "the server list sidebar",
    "ui_site_account_panel": "the account panel (bottom left)",
    "user_panels_child_call": "the account panel's cards",
    "ui_site_typing": "the typing indicator",
    "ui_site_channel_toolbar": "the channel header's buttons",
    "ui_site_chatbar_gift": "the chat bar's gift button",
    "ui_site_chatbar_gif": "the chat bar's GIF button",
    "ui_site_chatbar_sticker": "the chat bar's sticker button",
    "ui_site_chatbar_emoji": "the chat bar's emoji button",
    "ui_site_chatbar_apps": "the chat bar's apps button",
    "ui_site_chatbar_send": "the chat bar's send button",
    "kv_store_set": "where the open channel is recorded",
    "a11y_node_set": "what a screen reader is told",
    "rail_render": "the server list",
    "rail_render_direct": "the server list",
    "rail_remeasure": "the server list's row heights",
    "ui_site_settings_footer": "the settings footer",
    "footer_copy_text": "the footer's copied version text",
    "footer_version_child_call": "the footer version line, part 1",
    "footer_version_child": "the footer version line, part 2",
    "footer_text_new": "the footer text maker",
    "footer_text_into_any": "the footer text converter",
    "clipboard_write": "the clipboard writer",
    "clipboard_item_new": "the clipboard text builder",
    "open_url": "the link opener",
    "entity_read_rich_text": "the chat box text reader",
    "rich_text_set_text": "the chat box text setter",
    "entity_handle_clone": "the chat box handle copier",
    "entity_weak_drop": "the chat box handle release",
    "reset_composer": "the chat box reset",
    # Plugin element clicks and message rows
    "click_row_render": "the chat message renderer",
    "click_hitbox_is_hovered": "the mouse-hover check",
    "click_msg_command_mods": "the message click key check",
    "deep_link_open": "the discord:// link handler",
    "click_msg_edit_handler": "the edit-message action",
    "click_msg_reply_handler": "the reply-to-message action",
    "chat_pane_type_id": "the chat pane's type tag",
    # Above the message text
    "msg_text_build": "the message text builder",
    "ui_node_new_node": "the layout node maker",
    "ui_node_add_cached": "the cached layout node helper",
    "ui_node_keyed_element": "the keyed layout element helper",
    # Inline decorations
    "header_time_build": "the message timestamp",
    "header_time_build_21": "the message timestamp",
    "header_author_name": "the message author's name",
    "member_list_view": "the member list",
    "member_list_rows": "the member list's rows",
    "member_list_child_call": "the place above the member list",
    "member_list_child": "the place above the member list",
    "user_panels_child_node_call": "the account panel's cards",
    "user_panels_child_node": "the account panel's cards",
    "member_list_child_node_call": "the place above the member list",
    "member_list_child_node": "the place above the member list",
    "channel_list_row": "the channel list's rows",
    "member_row_a": "the member list row, part 1",
    "member_row_b": "the member list row, part 2",
    "member_row_c": "the member list row, part 3",
    "dm_row_render": "the direct message list row",
    "dm_row_render_view": "the direct message list row",
    "dm_list_keys": "the DM list's row keys",
    "dm_list_heights": "the DM list's row heights",
    "paint_svg": "the icon painter",
    "paint_svg_inner": "the icon painter",
    "paint_line": "the code that draws a text line",
    "text_align_x": "the text alignment",
    "paint_image": "the image painter",
    "paint_quad": "the rectangle painter",
    "div_element_paint": "the painter of a box",
    "window_draw_roots": "the code that draws a whole window",
    "window_dispatch_event": "the code that gets mouse events",
    "display_name_paint": "the styled name painter",
    "display_name_paint_40": "the styled name painter",
    "display_name_glyphs": "the styled name's letters",
    "paint_glyph": "the letter painter",
    "paint_glyph_plain": "the plain letter painter",
    # Name colours
    "voice_user_row": "the voice channel user row",
    "voice_name_leaf": "the voice channel user name",
    "role_text_color": "the role colour of names",
    "voice_name_leaf_in_place": "the voice channel user name",
    "role_text_color_in_place": "the role colour of names",
    # Notices
    "shown_notice_get": "the notice bar reader",
    "shown_notice_set": "the notice bar setter",
    "shown_notice_clear": "the notice bar clearer",
    "shown_notice_dismiss": "the notice bar's close button",
    "shown_notice_dismiss_click": "the notice bar's close click",
    "shown_notice_render_ret": "the notice bar drawing",
    "message_notice_new": "the notice bar message",
    "global_banner_new": "the new notice bar",
    "string_clone": "a text copying helper",
    # Composer
    "submit_classify": "the code that sends your message",
    "autocomplete_enter": "Enter in the autocomplete list",
    "picker_enter": "Enter in the command picker",
    "picker_move": "arrow keys in the command picker",
    "composer_sticker_draft": "the picked sticker's check",
    "staged_files": "the files of your message",
    "staged_files_drop": "the end of that list of files",
    "quick_reactions_list": "the quick reactions",
    "quick_reactions_take": "how many quick reactions show",
    "quick_reactions_ret": "the hover bar's quick reactions",
    "typing_dots_anim": "the typing dots",
    "typing_dots_anim_r9": "the typing dots",
    "typing_dots_anim_ret": "the typing dots' animation check",
    "typing_dots_leaf_ret": "the drawn typing dots' animation",
    "msg_image_link_hide": "the hiding of lone image links",
    "msg_image_link_reply": "the reply quote's image link check",
    "ringtone_secret_roll": "the pick of the call ringtone",
    "sound_play": "the app sounds player",
    "sound_send": "the incoming call ring",
    "voice_sound_play": "the join and leave sounds",
    "voice_sound_loop": "the looped call sounds",
    "masked_link_paste": "pasting a link over selected text",
    "masked_link_domain_trusted": "the trusted link domains check",
    "masked_link_domain_trusted_ret": "where a link asks if it's trusted",
    "masked_link_domain_trusted_ret2": "where a link asks again if trusted",
    "masked_link_download_warning": "the suspicious download warning",
    "masked_link_download_ret": "a link's download warning call",
    "masked_link_download_attachment_ret": "an attachment's download warning",
    "pending_friends_row": "the friend requests badge count",
    "pending_home_total": "the friend and DM requests total",
    "message_requests_count": "the message requests count",
    "message_requests_badge_ret": "the message requests badge",
    "tray_icon_load": "the tray icon",
    "app_badge_sum": "the count on the app's icon",
    "jump_rejection_for_message": "the unblock-to-jump check",
    "message_deleted_remove": "the removal of a deleted message",
    "experiment_eval_bool": "the experiment check",
    "idle_timer_poll": "the idle timer",
    "idle_state_set": "going idle and coming back",
    "loading_tip_text": "the connecting screen's tip",
    "asset_embedded_get": "the built-in icons and animations",
    "boost_peek_lottie": "the character on a boost message",
    "boost_row_lottie": "the animation of the boost row",
    # Navigation menus
    "menu_user_build": "the user right-click menu",
    "menu_user_collect": "the user menu's item list",
    "menu_user_kind_build": "the user menu's item kinds",
    "menu_user_build_guild": "the user menu in a server",
    "menu_user_build_members": "the members page's user menu",
    "menu_channel_build": "the channel right-click menu",
    "menu_gdm_build": "the group DM right-click menu",
    "menu_finish": "the menu finisher",
    "rc_alloc": "a shared memory helper",
    "menu_item_new_u64": "the menu item maker",
    "menu_items_push": "the add-a-menu-item helper",
    "menu_items_grow": "the menu list growth helper",
    "menu_item_new_inner": "the menu item maker (inner)",
    "menu_guild_build": "the server right-click menu",
    "menu_guild_finish": "the server menu finisher",
    "menu_guild_click": "the server menu click handler",
    "menu_guild_item_new": "the server menu item maker",
    "menu_guild_items_push": "the add-a-server-menu-item helper",
    "menu_guild_items_grow": "the server menu growth helper",
    "menu_emoji_build": "the emoji right-click menu",
    "menu_chain_item_new": "the emoji menu item maker",
    "menu_chain_icon": "the emoji menu item icon",
    "menu_chain_set_click": "the emoji menu click setter",
    "menu_chain_push": "the add-an-emoji-menu-item helper",
    "menu_chain_alloc": "the emoji menu memory helper",
    "menu_emoji_open": "the new emoji right-click menu",
    "menu_emoji_click": "the new emoji menu click handler",
    "menu_role_item": "the role menu item",
    "menu_role_open": "the role menu opener",
    "menu_profile_actions_build": "the profile actions menu",
    "user_profile_open": "the user profile opener",
    "menu_search_result_build": "the search result right-click menu",
    "context_menu_open": "the right-click menu opener",
    # Channel list
    "channel_list_label": "the channel list names",
    "channel_list_item": "the channel list rows",
    "channel_list_click": "clicks on channels",
    # Opened spoilers
    "spoiler_is_open": "opened spoilers",
    # Native plugins
    "slider_new": "the slider widget",
    "volume_to_slider_position": "the volume slider scale",
    "volume_slider_call_ret": "the user volume slider",
    "char_counter_state": "the character counter",
    "char_counter_render": "the character counter display",
    "char_counter_props": "the character limit check",
    "hover_bar_render": "the message hover buttons",
    "hover_bar_quick": "plugins' message hover buttons",
    "gif_picker_new": "the GIF picker",
    "gif_picker_view_store": "the GIF picker's Favorites view",
    "gif_picker_chat_pick": "picking a GIF for the chat box",
    "gif_tab_new": "the GIF tab",
    "gif_tab_new_cx6": "the GIF tab",
    "gif_tab_view_store": "the GIF tab's Favorites view",
    "gif_tab_load_favorites": "the GIF tab's favourites",
    "relative_time_bucket": "the timestamp rounding",
    "profile_roles_count": "the profile role count",
    "profile_roles_section": "the profile roles section",
    "rtc_panel_text": "the voice call panel text",
    "rtc_status_label": "the voice call status label",
    "voice_call_idle_check": "the idle DM call check",
    "emoji_query": "the emoji search",
    "emoji_search": "the emoji autocomplete search",
    "emoji_search_scoped": "the emoji autocomplete search",
    "emoji_rows_drop": "the emoji autocomplete row cleanup",
    "reply_quote": "the reply preview",
    "reply_quote_b": "the reply preview, second copy",
    "composer_plus_clicked": "the upload (+) button",
    "composer_render": "the chat box",
    "dm_sort_key": "the DM list sort order",
    "dm_order_update": "the DM list order update",
    "dm_order_rebuild": "the DM list order rebuild",
    "dm_event_handler": "the DM list's changes",
    "spotify_auto_pause_poll": "the Spotify auto-pause check",
    "forum_default_layout": "the forum default layout",
    "forum_default_sort": "the forum default sort order",
    "rust_panic_cleanup": "Discord's own error clean-up",
    "app_access_answer": "Discord's No Access page",
    # Checks only
    "client_mods_false": "a request setting",
}

# The binary patches (phxpatch.PATCHES and OPTIONAL_PATCHES), plus the loader update.py adds.
PATCHES = {
    "crash-reports-off": "turn off crash reports",
    "krisp-host-check": "keep noise suppression working",
    "app-access": "let you in where Discord shows \"No Access\"",
    "app-access-off": "give Discord's access gate back",
    "entry-loader": "let Cinder load",
}

HELPER = "a helper for Discord's widgets"


def describe(name):
    """The plain-words description of a symbol id. Never raises."""
    name = str(name or "")
    if name in DESCRIPTIONS:
        return DESCRIPTIONS[name]
    # gen_native_patterns.py's helpers (cinder_symbols.is_pattern_helper)
    if name.endswith("_fn") and name[:-3] in DESCRIPTIONS:
        return DESCRIPTIONS[name[:-3]]
    if name == "modal_opts_user":
        return DESCRIPTIONS["modal_opts_vtable_lea"]
    if name.startswith("ui_aux_") or name.endswith("_fn"):
        return HELPER
    readable = " ".join(name.replace("_", " ").split())
    return readable or "a Discord function"


def locating(name, done, total):
    """The line for the symbol scan: done counts from 0, as phxpatch.symbols reports it."""
    return f"Locating {describe(name)} ({done + 1} of {max(total, done + 1)})"


def patching(name, file=None):
    """The line for a binary patch, with the file it changes when that still fits."""
    text = "Patching: " + PATCHES.get(name, " ".join(str(name).replace("-", " ").split()))
    if file and len(text) + len(file) + 3 <= MAX_LINE:
        text += f" ({file})"
    return text


# ---------------------------------------------------------------- the scan's detail channel

# The parts of Discord a headline names, first match wins (prefixes of the symbol id).
GROUPS = [
    ("startup", ("crash_reports_", "client_mods", "loading_tip_", "rust_panic_", "app_access_")),
    ("settings", ("settings_", "ui_site_settings_footer", "footer_")),
    ("menus", ("menu_", "message_menu_", "context_menu_", "rc_alloc")),
    ("chat", ("ui_site_chatbar_", "composer_", "submit_", "autocomplete_", "entity_", "rich_text_set",
              "reset_composer", "jump_rejection_", "message_deleted_", "click_", "msg_", "header_", "reply_", "char_counter_", "hover_bar_",
              "chat_pane_", "emoji_", "relative_time_", "typing_dots_", "quick_reactions_",
              "masked_link_", "gif_picker_", "gif_tab_", "picker_", "staged_")),
    ("text drawing", ("text_", "wrapped_line_", "shaped_line_", "rich_text_glyph", "paint_", "icon_names",
                      "display_name_")),
    ("widgets", ("window_draw_", "window_dispatch_", "ui_", "div_element_", "user_panels_", "scroll_handle_", "slider_", "smol_str_", "a11y_")),
    ("live events", ("gateway_", "ws_", "bytes_static_")),
    ("server requests", ("rest_", "tokio_")),
    ("navigation", ("deep_link_", "open_url", "kv_store_")),
    ("clipboard", ("clipboard_",)),
    ("pop-ups", ("modal_", "workspace_lookup", "window_request_frame", "app_refresh_windows", "app_update_end")),
    ("themes", ("theme_", "asset_", "chat_column", "friends_page", "boost_")),
    ("notices", ("toast_", "shown_notice_", "message_notice_", "global_banner_", "smolstr_")),
    ("taskbar", ("tray_", "app_badge_")),
    ("lists", ("member_row_", "member_list_", "dm_", "channel_list_", "pending_", "message_requests_", "forum_", "rail_")),
    ("profiles", ("profile_", "user_profile_", "role_", "look_")),
    ("voice", ("ringtone_", "voice_", "rtc_", "volume_", "spotify_", "sound_")),
    ("status", ("idle_",)),
]
OTHER = "helpers"

DETAIL_FILE = "progress-detail.txt"


def group(name):
    """The part of Discord a symbol belongs to (GROUPS), or OTHER."""
    name = str(name or "")
    if name.endswith("_fn"):
        name = name[:-3]
    for label, prefixes in GROUPS:
        if name.startswith(prefixes):
            return label
    return OTHER


def groups(names):
    """The groups of these symbols, the biggest first (OTHER last)."""
    count = {}
    for n in names:
        g = group(n)
        count[g] = count.get(g, 0) + 1
    order = [g for g, _ in GROUPS] + [OTHER]
    return sorted(count, key=lambda g: (g == OTHER, -count[g], order.index(g)))


def scan_headline(names, width=MAX_LINE, reused=False):
    """"Looking for 215 Discord functions (settings, menus, ...)", as many groups as fit width."""
    names = list(names)
    head = (f"Reusing {len(names)} Discord functions found before" if reused
            else f"Looking for {len(names)} Discord functions")
    shown = []
    for g in groups(names):
        more = len(shown) + 1 < len(groups(names))
        text = head + " (" + ", ".join(shown + [g]) + (", ..." if more else "") + ")"
        if len(text) > width:
            break
        shown.append(g)
    if not shown:
        return head[:width]
    rest = len(shown) < len(groups(names))
    return head + " (" + ", ".join(shown) + (", ..." if rest else "") + ")"


def _field(value):
    """One record field: no tab or newline, and never empty (a POSIX sh `read` with a tab IFS
    merges empty fields, which would shift the ones after it): an empty value is "-"."""
    text = " ".join(("" if value is None else str(value)).replace("\t", " ").split())
    return text or "-"


def parse_record(line):
    """A record line back into its fields ("-" read as empty), for tests and tools."""
    return ["" if f == "-" else f for f in line.rstrip("\r\n").split("\t")]


class ScanReport:
    """Writes the scan's records to path (progress-detail.txt) for the installers, and keeps the
    result for build.json and the log. Never raises on a write; path None only keeps the result.

    Records, one per line, tab-separated, no field ever empty ("-" stands for none):
      scan     <total>  <groups, comma-separated>  <reused 0|1>
      look     <i>      <total>  <id>  <description>          (before each lookup, i from 1)
      found    <id>     <0xrva>  <description>
      missing  <id>     optional|required  <description>  <why>
      done     <found>  <total>  <optional ids, comma-separated>  <required ids, comma-separated>
    A missing record comes at the end of the scan: a function a finder misses can still turn up
    later, through the functions that call it.
    """

    def __init__(self, path=None, log=None):
        self.path, self.log = path, log or (lambda line: None)
        self.total, self.reused = 0, False
        self.found, self.missing = {}, []
        if path:
            try:
                os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
                open(path, "w", encoding="utf-8").close()
            except OSError:
                self.path = None

    def _write(self, *fields):
        if not self.path:
            return
        try:
            with open(self.path, "a", encoding="utf-8", newline="\n") as f:
                f.write("\t".join(_field(x) for x in fields) + "\n")
        except OSError:
            pass

    def start(self, names, reused=False):
        """Returns the headline for the narrow progress windows."""
        names = list(names)
        self.total, self.reused = len(names), reused
        self._write("scan", len(names), ", ".join(groups(names)), int(bool(reused)))
        self.log(scan_headline(names, width=400, reused=reused))
        return scan_headline(names, reused=reused)

    def look(self, done, total, name):
        """The progress callback's record (done counts from 0, as phxpatch.symbols reports it)."""
        self.total = max(self.total, total)
        self._write("look", done + 1, max(total, done + 1), name, describe(name))

    def hit(self, name, rva):
        if name in self.found:
            return
        self.found[name] = int(rva)
        self._write("found", name, hex(int(rva)), describe(name))
        self.log(f"found {name} ({describe(name)}) at {hex(int(rva))}")

    def miss(self, name, why="", optional=True):
        if name in self.found or any(m["id"] == name for m in self.missing):
            return
        why = " ".join(str(why or "").split())[:300]
        self.missing.append({"id": name, "what": describe(name), "optional": bool(optional), "why": why})
        self._write("missing", name, "optional" if optional else "required", describe(name), why)
        self.log(f"{'missing (optional)' if optional else 'MISSING (required)'} {name} ({describe(name)})"
                 + (f": {why[:200]}" if why else ""))

    def done(self):
        """Writes the done record and returns build.json's "scan"."""
        r = self.result()
        self._write("done", r["found"], r["total"], ",".join(self._ids(True)), ",".join(self._ids(False)))
        self.log(self.summary())
        return r

    def _ids(self, optional):
        return [m["id"] for m in self.missing if m["optional"] == optional]

    def result(self):
        """For build.json: the counts, where each function was found, and every one that was not."""
        return {"total": max(self.total, len(self.found) + len(self.missing)), "found": len(self.found),
                "reused": self.reused, "missing": list(self.missing),
                "at": {k: hex(v) for k, v in self.found.items()}}

    def summary(self):
        r = self.result()
        text = f"found {r['found']} of {r['total']} Discord functions"
        if self._ids(False):
            text += "; required missing: " + ", ".join(self._ids(False))
        if self._ids(True):
            text += "; optional missing: " + ", ".join(self._ids(True))
        return text
