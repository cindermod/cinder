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
"""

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
    "message_menu_next": "the message menu's item list",
    "message_menu_collect": "the message menu builder",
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
    "app_refresh_windows": "the refresh of all windows",
    # Themes and toasts
    "theme_current": "the current theme",
    "theme_resolve": "the theme colour lookup",
    "theme_rebuild_derived": "the theme rebuilder",
    "theme_builtin": "the built-in themes",
    "theme_tokens_json": "the theme colour list",
    "toast_show": "the pop-up notice (toast)",
    "smolstr_new": "the short-text helper (toasts)",
    # Plugin element sites: where plugins add things to Discord's UI
    "ui_site_rail_item": "the server list sidebar",
    "ui_site_account_panel": "the account panel (bottom left)",
    "ui_site_typing": "the typing indicator",
    "ui_site_chatbar_gift": "the chat bar's gift button",
    "ui_site_chatbar_gif": "the chat bar's GIF button",
    "ui_site_chatbar_sticker": "the chat bar's sticker button",
    "ui_site_chatbar_emoji": "the chat bar's emoji button",
    "ui_site_chatbar_apps": "the chat bar's apps button",
    "ui_site_chatbar_send": "the chat bar's send button",
    "ui_site_settings_footer": "the settings footer",
    "footer_copy_text": "the footer's copied version text",
    "footer_version_child_call": "the footer version line, part 1",
    "footer_version_child": "the footer version line, part 2",
    "footer_text_new": "the footer text maker",
    "footer_text_into_any": "the footer text converter",
    "entity_read_rich_text": "the chat box text reader",
    "rich_text_set_text": "the chat box text setter",
    "entity_handle_clone": "the chat box handle copier",
    "entity_weak_drop": "the chat box handle release",
    "reset_composer": "the chat box reset",
    # Plugin element clicks and message rows
    "click_row_render": "the chat message renderer",
    "click_hitbox_is_hovered": "the mouse-hover check",
    "click_msg_command_mods": "the message click key check",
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
    "header_author_name": "the message author's name",
    "member_row_a": "the member list row, part 1",
    "member_row_b": "the member list row, part 2",
    "member_row_c": "the member list row, part 3",
    "dm_row_render": "the direct message list row",
    "paint_svg": "the icon painter",
    "paint_line": "the code that draws a text line",
    "text_align_x": "the text alignment",
    "paint_image": "the image painter",
    "display_name_paint": "the styled name painter",
    "display_name_glyphs": "the styled name's letters",
    "paint_glyph": "the letter painter",
    "paint_glyph_plain": "the plain letter painter",
    # Name colours
    "voice_user_row": "the voice channel user row",
    "voice_name_leaf": "the voice channel user name",
    "role_text_color": "the role colour of names",
    # Notices
    "shown_notice_get": "the notice bar reader",
    "shown_notice_set": "the notice bar setter",
    "shown_notice_clear": "the notice bar clearer",
    "shown_notice_dismiss": "the notice bar's close button",
    "shown_notice_dismiss_click": "the notice bar's close click",
    "shown_notice_render_ret": "the notice bar drawing",
    "message_notice_new": "the notice bar message",
    "string_clone": "a text copying helper",
    # Composer
    "submit_classify": "the code that sends your message",
    "autocomplete_enter": "Enter in the autocomplete list",
    # Navigation menus
    "menu_user_build": "the user right-click menu",
    "menu_user_collect": "the user menu's item list",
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
    "menu_role_item": "the role menu item",
    "menu_role_open": "the role menu opener",
    "menu_profile_actions_build": "the profile actions menu",
    "user_profile_open": "the user profile opener",
    "menu_search_result_build": "the search result right-click menu",
    "context_menu_open": "the right-click menu opener",
    # Channel list
    "channel_list_label": "the channel list names",
    "channel_list_item": "the channel list rows",
    # Native plugins
    "slider_new": "the slider widget",
    "volume_to_slider_position": "the volume slider scale",
    "volume_slider_call_ret": "the user volume slider",
    "char_counter_state": "the character counter",
    "char_counter_render": "the character counter display",
    "char_counter_props": "the character limit check",
    "hover_bar_render": "the message hover buttons",
    "relative_time_bucket": "the timestamp rounding",
    "profile_roles_count": "the profile role count",
    "profile_roles_section": "the profile roles section",
    "rtc_panel_text": "the voice call panel text",
    "rtc_status_label": "the voice call status label",
    "emoji_query": "the emoji search",
    "reply_quote": "the reply preview",
    "composer_plus_clicked": "the upload (+) button",
    "composer_render": "the chat box",
    "dm_sort_key": "the DM list sort order",
    "dm_order_update": "the DM list order update",
    "dm_order_rebuild": "the DM list order rebuild",
    "spotify_auto_pause_poll": "the Spotify auto-pause check",
    # Detections
    "client_mods_false": "the client mod detection flag",
}

# The binary patches (phxpatch.PATCHES and OPTIONAL_PATCHES), plus the loader update.py adds.
PATCHES = {
    "crash-reports-off": "turn off crash reports",
    "krisp-host-check": "keep noise suppression working",
    "app-access": "unlock the new app for test accounts",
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
