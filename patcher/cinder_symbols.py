"""Every symbol in vp-symbols.json, declared once: which platforms have it and where a map without it
is not good enough to start Cinder. Plain data (standard library only): the Windows patcher
(phxpatch.py), the Linux installer (linux.py) and the frozen mac launcher (cinder_mac.py) all read it.

    (name, on, required)
    on        the platforms whose patcher finds it: w = Windows (phxpatch.SYMBOLS), l = Linux
              (phxpatch.LINUX_SYMBOLS), m = macOS (mac_symbols.build_map and mac_ui_symbols.SYMBOLS)
    required  the platforms where a build without it is refused (Windows: update.py; macOS:
              cinder_mac.REQUIRED). Linux records the same intent but does not enforce it:
              linux.py turns any missing symbol's feature off and starts.

Without a symbol that is not required, the runtime turns its feature off (the group's heading says
which). A finder for each platform in `on` lives in that platform's patcher, registered under the
same name; patcher/tests/test_symbol_decls.py checks that every registry, and every name the runtime
looks up, agrees with this list.

Not listed: the helpers gen_native_patterns.py adds to native_patterns.PATTERNS so other patterns
can be checked through their calls (ui_aux_<rva>, <name>_fn, modal_opts_user). They are generated,
Windows only, optional, and the runtime never reads them.

To add a symbol: one line here, its finder in each platform's patcher, then the runtime lookup.
"""

GROUPS = [
    ("Startup safety: without these Cinder does not start (crash reports off, incoming gateway events)", [
        ("crash_reports_gate_branch", "lm", "lm"),     # Windows patches the gate instead (crash-reports-off)
        ("crash_reports_gate_branch_2", "lm", ""),
        ("crash_reports_gate_branch_3", "lm", ""),
        ("crash_reports_gate_branch_4", "lm", ""),
        ("gateway_peek", "wlm", "wlm"),                # no runtime lookup: checked by the patchers only
        ("gateway_parse_a", "wlm", "wlm"),
        ("gateway_parse_b", "wm", "wm"),               # Linux: inlined into gateway_decode
    ]),
    ("Gateway: decoding and the event stream (core/vpcore.cpp, core/gateway_out.cpp, mac gateway_mac.cpp)", [
        ("gateway_decode", "wlm", "wl"),
        ("gateway_on_message", "wlm", "wl"),
        ("gateway_decode_text", "wlm", "wl"),
        ("gateway_poll", "wlm", "wl"),
        ("gateway_ws_next", "wlm", "w"),
        ("gateway_utf8_got", "l", "l"),
        ("gateway_utf8_ret_a", "l", "l"),
        ("gateway_utf8_ret_b", "l", "l"),
        ("ws_buffer_frame_a", "wlm", "w"),
        ("ws_buffer_frame_b", "wlm", "w"),
        ("bytes_static_clone", "wlm", "w"),
    ]),
    ("REST and async: the RestAPI and HTTP requests (core/http.cpp, core/rest.cpp, mac rest_mac.cpp)", [
        ("rest_request", "wm", "w"),
        ("rest_encode_body", "wlm", "w"),
        ("rest_future_poll", "wlm", "w"),
        ("rest_future_drop", "wlm", "w"),
        ("tokio_try_current", "wm", ""),
        ("tokio_enter", "wlm", ""),                    # Linux: try_set_current, which gives -1 instead of panicking
        ("rust_dealloc", "wm", ""),                    # Linux: a runtime builtin (core/symbols.cpp)
        ("rust_alloc", "wm", ""),
    ]),
    ("Loading screen: LoadingQuotes' tips on the connecting screen (core/loading_quotes.cpp)", [
        ("loading_tip_text", "wl", ""),
    ]),
    ("Assets: other files in place of Phoenix's embedded icons and animations (core/asset_overrides.cpp)", [
        ("asset_embedded_get", "wl", ""),
    ]),
    ("Text paint: the Vencord-look recolouring and MessageLogger's rendering (core/vpcore.cpp)", [
        ("text_paint", "wm", "w"),
        ("wrapped_line_paint", "wm", "w"),
        ("shaped_line_paint", "wm", "w"),
        ("shaped_line_paint_runs", "wm", "w"),
        ("rich_text_glyph_runs", "wlm", "w"),         # Linux: core/inline_icons.cpp keeps the span text
        ("icon_names", "wlm", "wl"),
    ]),
    ("Message context menu: plugin menu items (core/context_menu.cpp)", [
        ("message_menu_item", "wm", ""),               # (kind, flag) by value; 2.0.101989 and Linux have message_menu_entry_item
        ("message_menu_entry_item", "wl", ""),         # 2.0.101989, Linux: the builder takes its 16-byte menu entry by reference
        ("message_menu_next", "w", ""),                # a build has this or message_menu_collect
        ("message_menu_collect", "wlm", ""),
    ]),
    ("Settings: the Cinder category and its pages in Discord's settings (core/settings_entry.cpp)", [
        ("settings_sidebar", "wm", ""),
        ("settings_page_vec", "wm", ""),               # no runtime lookup
        ("settings_page_icons", "wlm", "l"),
        ("settings_page_title", "wlm", "l"),
        ("settings_set_page", "wm", ""),
        ("settings_page_changed", "wlm", "l"),
        ("settings_page_visible", "wlm", "l"),
        ("settings_category_header", "wlm", "l"),
        ("settings_page_dispatch", "wlm", "l"),
        ("settings_page_dispatch_closure", "w", ""),   # 2.0.102180: (out, id, &{state, data, vtable, window, cx}), as on Linux
        ("settings_category_table", "m", ""),
        ("settings_page_dispatch_table", "m", ""),
        ("settings_page_dispatch_base", "m", ""),      # no runtime lookup
        ("settings_subnav", "l", ""),                  # the rows under a page's own, none for Cinder's
        ("settings_search_match", "l", ""),            # whether the search box finds a page
        ("settings_search_results", "l", ""),          # what it found: "No search results found" or not
    ]),
    ("Native pages: Cinder's settings pages and plugin modals in gpui widgets (ui/native_page.cpp)", [
        ("ui_div", "wlm", ""),
        ("ui_flex", "wlm", ""),
        ("ui_flex_col", "wlm", ""),
        ("ui_gap", "wlm", ""),
        ("ui_spacing", "wlm", ""),
        ("ui_style_mut", "wm", ""),                    # no runtime lookup
        ("ui_items_center", "wlm", ""),
        ("ui_child_div", "wlm", ""),
        ("ui_child_str", "wlm", ""),
        ("ui_child_any", "wlm", ""),
        ("ui_child_button", "wlm", ""),
        ("ui_child_text_input", "wlm", ""),
        ("ui_child_switch", "m", ""),                  # no runtime lookup
        ("ui_div_into_any", "wlm", ""),
        ("ui_select_into_any", "wlm", ""),
        ("ui_deferred_into_any", "wlm", ""),
        ("ui_switch_new", "wlm", ""),
        ("ui_switch_label", "w", ""),
        ("ui_switch_description", "w", ""),
        ("ui_switch_inner_label", "wlm", ""),          # where Switch::label is inlined
        ("ui_switch_inner_description", "wlm", ""),
        ("ui_switch_row", "wlm", ""),
        ("ui_button_new", "wlm", ""),
        ("ui_select_new", "wlm", ""),
        ("ui_select_label", "wlm", ""),
        ("ui_select_value", "wlm", ""),
        ("ui_select_options", "wlm", ""),
        ("ui_select_option_new", "wm", ""),
        ("ui_select_option_new_str", "l", ""),
        ("ui_field_state_new", "wlm", ""),
        ("ui_field_state_text", "wlm", ""),
        ("ui_text_input_new", "wlm", ""),
        ("ui_text_input_placeholder", "wlm", ""),
        ("ui_entity_map_get", "wlm", ""),
        ("ui_update_entity", "wlm", ""),
        ("ui_field_set_value_call", "wlm", ""),
        ("ui_field_set_value_vtable", "m", ""),
        ("ui_alloc_or_oom", "w", ""),
        ("ui_gpui_wndproc", "wm", ""),
        ("ui_app_notify", "lm", ""),
        ("scroll_handle_new", "l", ""),
    ]),
    ("Modals and redraws: plugin modals, the frame hook (ui/modal.cpp, mac frame_mac.mm)", [
        ("modal_open", "wl", ""),
        ("modal_close", "wl", ""),
        ("modal_opts_vtable_lea", "wl", ""),
        ("workspace_lookup", "wl", ""),
        ("smol_str_new", "wl", ""),
        ("window_request_frame", "lm", ""),
        ("app_refresh_windows", "wl", ""),
    ]),
    ("Themes and toasts: theme colours, Cinder's toasts (ui/themes.cpp, core/toast.cpp)", [
        ("theme_current", "wlm", ""),
        ("theme_resolve", "wl", ""),
        ("theme_rebuild_derived", "wlm", ""),
        ("theme_builtin", "wl", ""),
        ("theme_tokens_json", "wl", ""),
        ("toast_show", "wlm", ""),
        ("smolstr_new", "wm", ""),                     # core/smolstr.cpp
    ]),
    ("Plugin element sites: plugin elements in Discord's UI (ui/ui_inject.cpp, mac ui_inject_mac.cpp)", [
        ("ui_site_rail_item", "wlm", ""),
        ("ui_site_account_panel", "wm", ""),           # Linux and 2.0.101989: a frame region, no site (see LINUX_UI_SITES)
        ("user_panels_child_call", "wl", ""),          # a call site: used where ui_site_account_panel is gone
        ("user_panels_child", "l", ""),               # Linux: what that call goes to, a copy of ui_child_any
        ("ui_site_typing", "wlm", ""),
        ("ui_site_chatbar_gift", "wlm", ""),
        ("ui_site_chatbar_gif", "wlm", ""),
        ("ui_site_chatbar_sticker", "wlm", ""),
        ("ui_site_chatbar_emoji", "wlm", ""),
        ("ui_site_chatbar_apps", "wlm", ""),
        ("ui_site_chatbar_send", "wlm", ""),
        ("ui_site_settings_footer", "wlm", ""),
        ("footer_copy_text", "l", ""),
        ("footer_version_child_call", "l", ""),
        ("footer_version_child", "l", ""),
        ("footer_text_new", "l", ""),
        ("footer_text_into_any", "l", ""),
        ("entity_read_rich_text", "wl", ""),           # chat drafts (insertTextIntoChatInputBox)
        ("rich_text_set_text", "wl", ""),
        ("entity_handle_clone", "wl", ""),
        ("entity_weak_drop", "wl", ""),
        ("reset_composer", "w", ""),                   # patcher only: fields.py's pane_composer anchor
    ]),
    ("Navigation: opening a channel or message (NavigationRouter, ui/navigate.cpp); without it the discord:// link goes to the OS", [
        ("deep_link_open", "wl", ""),
    ]),
    ("Plugin element clicks and message rows (ui/click_actions.cpp)", [
        ("click_row_render", "wlm", ""),
        ("click_hitbox_is_hovered", "wlm", ""),
        ("click_msg_command_mods", "w", ""),
        ("click_msg_edit_handler", "wl", ""),
        ("click_msg_reply_handler", "wl", ""),
        ("chat_pane_type_id", "wl", ""),
    ]),
    ("Opened spoilers (ui/spoilers.cpp)", [
        ("spoiler_is_open", "wl", ""),
    ]),
    ("Above the message text: plugin elements over a message (ui/message_top.cpp)", [
        ("msg_text_build", "wlm", ""),
        ("ui_node_new_node", "wlm", ""),
        ("ui_node_add_cached", "wlm", ""),
        ("ui_node_keyed_element", "wlm", ""),
    ]),
    ("Inline decorations: message headers, member rows, DM rows, icons (ui/message_header.cpp, ui/member_row.cpp, ui/dm_row.cpp, ui/display_name.cpp, core/inline_icons.cpp)", [
        ("header_time_build", "wlm", ""),
        ("header_author_name", "wlm", ""),
        ("member_row_a", "wlm", ""),
        ("member_row_b", "wlm", ""),
        ("member_row_c", "wlm", ""),
        ("member_row_d", "l", ""),                    # Linux has a fourth
        ("dm_row_render", "wlm", ""),
        ("dm_list_keys", "w", ""),                   # DM rows with a header above them get taller (ui/dm_row.cpp)
        ("dm_list_heights", "w", ""),
        ("paint_svg", "wlm", ""),
        ("paint_line", "l", ""),                      # Linux: icons drawn per line (gpui inlines WrappedLine::paint)
        ("text_align_x", "l", ""),                    # Linux: where a centred or right-aligned row starts
        ("paint_image", "wlm", ""),
        ("div_element_paint", "l", ""),               # Linux: grey pictures (platform/linux/grey_images.cpp)
        ("display_name_paint", "w", ""),             # styled names painted glyph by glyph (ui/display_name.cpp)
        ("display_name_paint_40", "w", ""),          # the same where its glyphs are 0x40 bytes (2.0.101989)
        ("display_name_glyphs", "w", ""),
        ("paint_glyph", "w", ""),                    # gpui's glyph paints, where styled names' effects end
        ("paint_glyph_plain", "w", ""),
    ]),
    ("Name colours: role colours in voice rows and names (ui/role_colors.cpp)", [
        ("voice_user_row", "wlm", ""),
        ("voice_name_leaf", "wlm", ""),
        ("role_text_color", "wlm", ""),
        ("voice_name_styled", "l", ""),               # Linux: the names in the channel list's voice rows
    ]),
    ("Notices: Cinder's notice bar (core/notice.cpp, mac notice_mac.cpp)", [
        ("shown_notice_get", "wlm", ""),
        ("shown_notice_set", "wlm", ""),
        ("shown_notice_clear", "wlm", ""),
        ("shown_notice_dismiss", "m", ""),
        ("shown_notice_dismiss_click", "wl", ""),
        ("shown_notice_render_ret", "wlm", ""),         # a return address, not a function
        ("message_notice_new", "wlm", ""),
        ("global_banner_new", "w", ""),                # Discord's new notice bar, on 2.0.102180 the only one
        ("string_clone", "w", ""),
    ]),
    ("Composer: Enter in the message box (ui/composer.cpp)", [
        ("submit_classify", "wl", ""),
        ("autocomplete_enter", "wl", ""),
        ("picker_enter", "wl", ""),                    # Enter with a row of the "/" picker highlighted
        ("picker_move", "wl", ""),
        ("composer_sticker_draft", "wl", ""),          # ui/composer_sticker.cpp
    ]),
    ("Navigation menus: plugin items in user, channel, server, emoji and search menus (ui/nav_menus.cpp)", [
        ("menu_user_build", "wlm", ""),
        ("menu_user_collect", "wl", ""),
        ("menu_user_kind_build", "wl", ""),            # 2.0.101989: the user menu's per-kind builder
        ("menu_user_build_guild", "wl", ""),
        ("menu_user_build_members", "wl", ""),
        ("menu_channel_build", "wlm", ""),
        ("menu_gdm_build", "wlm", ""),
        ("menu_finish", "wl", ""),
        ("rc_alloc", "w", ""),
        ("menu_item_new_u64", "w", ""),
        ("menu_items_push", "w", ""),
        ("menu_items_grow", "wl", ""),                 # where the builders push inline (2.0.101652)
        ("menu_item_new_inner", "wl", ""),
        ("menu_guild_build", "wlm", ""),
        ("menu_guild_finish", "wl", ""),
        ("menu_guild_click", "wlm", ""),
        ("menu_guild_item_new", "wl", ""),
        ("menu_guild_items_push", "w", ""),
        ("menu_guild_items_grow", "wl", ""),
        ("menu_emoji_build", "wlm", ""),
        ("menu_chain_item_new", "wl", ""),
        ("menu_chain_icon", "wl", ""),
        ("menu_chain_set_click", "wl", ""),
        ("menu_chain_push", "wl", ""),
        ("menu_chain_alloc", "l", ""),                 # Linux: __rust_alloc(size, align), where Windows has rc_alloc
        ("menu_emoji_open", "w", ""),                  # the emoji menu of server menu records (2.0.101989)
        ("menu_emoji_click", "w", ""),
        ("menu_emoji_records_build", "l", ""),         # Linux since 2.0.101989: the picker's menu, of the server menu's records
        ("menu_emoji_records_click", "l", ""),
        ("menu_emoji_records_click_2", "l", ""),
        ("menu_role_item", "wl", ""),
        ("menu_role_open", "wl", ""),
        ("menu_profile_actions_build", "wlm", ""),
        ("user_profile_open", "wl", ""),
        ("menu_search_result_build", "wlm", ""),
        ("context_menu_open", "wl", ""),
    ]),
    ("Channel list: channel names, rows and clicks (ui/channel_list.cpp, ui/channel_click.cpp)", [
        ("channel_list_label", "wl", ""),
        ("channel_list_item", "wlm", ""),
        ("channel_list_click", "wl", ""),               # ui/channel_click.cpp
        ("click_event_now", "l", ""),                 # Linux: the click being handled
        ("channel_list_msg", "l", ""),                # Linux: a text channel's row says it was clicked
    ]),
    ("Native plugins: each turns off alone (plugins/<name>/native.cpp)", [
        ("slider_new", "wl", ""),                       # volumeBooster
        ("volume_to_slider_position", "wl", ""),
        ("volume_slider_call_ret", "wl", ""),           # a return address, not a function
        ("char_counter_state", "w", ""),               # characterCounter
        ("char_counter_render", "wlm", ""),
        ("char_counter_number_call", "l", ""),         # (its number's one SmolStr::new call)
        ("char_counter_props", "wl", ""),              # (counter_state inlined into it on 2.0.101652)
        ("hover_bar_render", "wlm", ""),               # showAllMessageButtons
        ("gif_picker_new", "w", ""),                   # betterGifPicker
        ("gif_picker_view_store", "w", ""),            # an instruction, not a function
        ("gif_picker_chat_pick", "wl", ""),            # gifPaste
        ("gif_tab_new", "wl", ""),                     # 2.0.101989 on: the expression picker's GifTab
        ("gif_tab_view_store", "wl", ""),              # an instruction, not a function
        ("gif_tab_load_favorites", "wl", ""),          # GifTab::load_favorites(self, &Option<(String, bool)>, cx)
        ("relative_time_bucket", "wl", ""),            # dontRoundMyTimestamps
        ("profile_roles_count", "wl", ""),              # alwaysExpandRoles
        ("profile_roles_section", "wlm", ""),
        ("rtc_panel_text", "wl", ""),                   # callTimer
        ("rtc_status_label", "wl", ""),
        ("voice_call_idle_check", "wl", ""),            # disableCallIdle: an instruction, not a function
        ("emoji_query", "wl", ""),                     # favoriteEmojiFirst
        ("emoji_search", "wl", ""),                    # noServerEmojis
        ("emoji_rows_drop", "wl", ""),
        ("reply_quote", "wlm", ""),                    # replyTimestamp
        ("composer_plus_clicked", "wl", ""),           # betterUploadButton
        ("chat_pane_update", "l", ""),                 # (its right click)
        ("composer_render", "wm", ""),
        ("dm_sort_key", "wl", ""),                      # pinDms
        ("dm_order_update", "wl", ""),
        ("dm_order_rebuild", "wl", ""),
        ("spotify_auto_pause_poll", "wlm", ""),         # spotifyCrack
        ("forum_default_layout", "wl", ""),             # overrideForumDefaults
        ("forum_default_sort", "wl", ""),
        ("typing_dots_anim", "wl", ""),                 # noTypingAnimation
        ("typing_dots_anim_ret", "wl", ""),             # a return address, not a function
        ("msg_image_link_hide", "wl", ""),             # imageLink
        ("msg_image_link_reply", "wl", ""),            # imageLink
        ("ringtone_secret_roll", "wl", ""),             # secretRingTone: an instruction, not a function
        ("sound_play", "wl", ""),                       # notificationVolume
        ("sound_send", "wl", ""),
        ("voice_sound_play", "w", ""),
        ("voice_sound_loop", "w", ""),
        ("masked_link_paste", "wl", ""),               # noMaskedUrlPaste
        ("masked_link_domain_trusted", "wl", ""),      # alwaysTrust
        ("masked_link_domain_trusted_ret", "wl", ""),  # a return address, not a function
        ("masked_link_domain_trusted_ret2", "wl", ""),  # a return address, not a function (2.0.101989)
        ("masked_link_download_warning", "wl", ""),    # alwaysTrust
        ("masked_link_download_ret", "wl", ""),        # a return address, not a function
        ("masked_link_download_attachment_ret", "wl", ""),  # a return address, not a function
        ("pending_friends_row", "wl", ""),              # noPendingCount
        ("pending_home_total", "wl", ""),
        ("message_requests_count", "wl", ""),           # called, not hooked
        ("tray_icon_load", "wl", ""),                   # noSystemBadge
        ("jump_rejection_for_message", "wl", ""),      # noUnblockToJump
        ("experiment_eval_bool", "wl", ""),             # core/experiments.cpp (pictureInPicture)
        ("idle_timer_poll", "wl", ""),                  # customIdle (its field: idle_timer_ms)
    ]),
    ("Detections (patcher only): must stay a constant false", [
        ("client_mods_false", "w", ""),
    ]),
    ("Clipboard: text that plugins copy (core/clipboard.cpp)", [
        ("clipboard_item_new", "l", ""),
        ("clipboard_write", "l", ""),
        ("clipboard_write_done", "l", ""),
        ("clipboard_write_at", "l", ""),               # the instruction with the Location clipboard_write_done takes
    ]),
]

# Linux symbols and fields only cinder-scan (scanner/src/finders) looks for. The Python Linux scan
# (phxpatch.LINUX_SYMBOLS, linux_fields) is being retired and gets no new finders, so its maps lack
# these: scanner/tests/oracle.py leaves them out of its comparison, and the registry tests
# (patcher/tests/test_symbol_decls.py) check that these are exactly what the two scans differ by.
LINUX_RUST_ONLY = (
    "message_menu_entry_item",
    "message_menu_collect",
    "menu_user_build",
    "menu_user_collect",
    "menu_user_kind_build",
    "menu_user_build_guild",
    "menu_user_build_members",
    "menu_channel_build",
    "menu_gdm_build",
    "menu_finish",
    "menu_items_grow",
    "menu_item_new_inner",
    "menu_profile_actions_build",
    "menu_guild_build",
    "menu_guild_finish",
    "menu_guild_click",
    "menu_guild_item_new",
    "menu_guild_items_grow",
    "menu_search_result_build",
    "menu_role_item",
    "menu_role_open",
    "context_menu_open",
    "menu_emoji_build",
    "menu_chain_item_new",
    "menu_chain_icon",
    "menu_chain_set_click",
    "menu_chain_push",
    "menu_chain_alloc",
    "menu_emoji_records_build",
    "menu_emoji_records_click",
    "menu_emoji_records_click_2",
    "toast_show",
    "click_row_render",
    "click_msg_edit_handler",
    "click_msg_reply_handler",
    "chat_pane_type_id",
    "tokio_enter",
    "paint_image",
    "div_element_paint",
    "loading_tip_text",
    "asset_embedded_get",
    "submit_classify",
    "autocomplete_enter",
    "entity_read_rich_text",
    "rich_text_set_text",
    "entity_handle_clone",
    "entity_weak_drop",
    "picker_enter",
    "picker_move",
    "composer_sticker_draft",
    "char_counter_props",
    "char_counter_render",
    "char_counter_number_call",
    "emoji_query",
    "emoji_search",
    "emoji_rows_drop",
    "masked_link_paste",
    "deep_link_open",
    "gif_picker_chat_pick",
    "msg_text_build",
    "ui_node_new_node",
    "ui_node_add_cached",
    "ui_node_keyed_element",
    "composer_plus_clicked",
    "chat_pane_update",
    "gateway_ws_next",
    "shown_notice_get",
    "shown_notice_set",
    "shown_notice_clear",
    "shown_notice_dismiss_click",
    "shown_notice_render_ret",
    "message_notice_new",
    "experiment_eval_bool",
    "voice_call_idle_check",
    "spotify_auto_pause_poll",
    "tray_icon_load",
    "ringtone_secret_roll",
    "sound_play",
    "sound_send",
    "pending_friends_row",
    "pending_home_total",
    "message_requests_count",
    "idle_timer_poll",
    "ui_deferred_into_any",
    "header_time_build",
    "header_author_name",
    "reply_quote",
    "relative_time_bucket",
    "hover_bar_render",
    "spoiler_is_open",
    "msg_image_link_hide",
    "msg_image_link_reply",
    "masked_link_domain_trusted",
    "masked_link_domain_trusted_ret",
    "masked_link_domain_trusted_ret2",
    "masked_link_download_warning",
    "masked_link_download_ret",
    "masked_link_download_attachment_ret",
    "jump_rejection_for_message",
    "gif_tab_new",
    "gif_tab_view_store",
    "gif_tab_load_favorites",
    "channel_list_item",
    "channel_list_label",
    "channel_list_click",
    "click_event_now",
    "channel_list_msg",
    "member_row_a",
    "member_row_b",
    "member_row_c",
    "member_row_d",
    "dm_row_render",
    "voice_user_row",
    "voice_name_leaf",
    "role_text_color",
    "voice_name_styled",
    "user_panels_child_call",
    "user_panels_child",
    "typing_dots_anim",
    "typing_dots_anim_ret",
    "rtc_panel_text",
    "rtc_status_label",
    "slider_new",
    "volume_slider_call_ret",
    "volume_to_slider_position",
    "profile_roles_count",
    "profile_roles_section",
    "forum_default_layout",
    "forum_default_sort",
    "user_profile_open",
    "dm_sort_key",
    "dm_order_update",
    "dm_order_rebuild",
    "clipboard_item_new",
    "clipboard_write",
    "clipboard_write_done",
    "clipboard_write_at",
    "settings_subnav",
    "settings_search_match",
    "settings_search_results",
)
LINUX_RUST_ONLY_FIELDS = (
    "menu_ctx_message",
    "menu_user_by_kind",
    "listeners_mouse_move",
    "row_message_id",
    "window_modifiers",
    "tokio_context",
    "rest_opts_size",
    "pane_composer",
    "picker_state",
    "picker_index",
    "picker_kind",
    "char_counter_remaining",
    "char_counter_max",
    "char_counter_count",
    "char_counter_flair",
    "char_counter_upsell",
    "composer_plus_bounds",
    "ws_message_tag",
    "spotify_poll_state",
    "idle_timer_ms",
    "header_name_color",
    "reply_ref_id",
    "reply_author_name_len",
    "hover_bar_extra_kinds",
    "hover_bar_delete_only",
    "render_image_shift",
    "content_props_message_id",
    "channel_item_id",
    "channel_item_name",
    "member_row_a_name",
    "member_row_b_name",
    "member_row_c_name",
    "member_row_d_name",
    "dm_row_channel",
    "dm_row_name",
    "dm_key_flag",
    "dm_key_channel",
    "dm_order_version",
    "settings_query_off",
)

PLATFORMS = {"w": "windows", "l": "linux", "m": "mac"}
DECLS = [d for _, ds in GROUPS for d in ds]
_NAMES = {name for name, _, _ in DECLS}


def _key(platform):
    return platform if platform in PLATFORMS else {v: k for k, v in PLATFORMS.items()}[platform]


def declared(platform):
    """Names on this platform ("w", "l", "m" or "windows", "linux", "mac"), in declaration order."""
    p = _key(platform)
    return [name for name, on, _ in DECLS if p in on]


def required(platform):
    p = _key(platform)
    return [name for name, on, req in DECLS if p in req]


def is_declared(name):
    return name in _NAMES


def is_pattern_helper(name):
    """A helper gen_native_patterns.py adds for checking other patterns (not declared here)."""
    return name.startswith("ui_aux_") or name.endswith("_fn") or name == "modal_opts_user"


def group_of(name):
    for heading, ds in GROUPS:
        if any(d[0] == name for d in ds):
            return heading
    return None


def group_title(heading):
    """A group's short name, for reports (`cinder-scan check`, patcher/check.py): its heading up to
    the first ":" or " (" ("Startup safety", "Plugin element clicks and message rows")."""
    return heading.split(":")[0].split(" (")[0].strip()
