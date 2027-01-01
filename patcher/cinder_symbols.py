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
        ("loading_tip_text", "w", ""),
    ]),
    ("Assets: other files in place of Phoenix's embedded icons and animations (core/asset_overrides.cpp)", [
        ("asset_embedded_get", "wl", ""),
        ("boost_peek_lottie", "wl", ""),               # ui/theme_boost.cpp, as the next one
        ("boost_row_lottie", "wl", ""),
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
        ("message_menu_collect_direct", "w", ""),         # 2.0.102307: in its place where the builder gets ctx, not &ctx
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
        ("settings_page_has_view", "wl", ""),          # 2.0.102218: (&views, &page) -> bool, whether a view of its own draws the page
        ("settings_page_subnav", "wl", ""),            # the entries under a page in the sidebar, on newer builds
        ("settings_category_table", "m", ""),
        ("settings_page_dispatch_table", "m", ""),
        ("settings_page_dispatch_base", "m", ""),      # no runtime lookup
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
        ("ui_child_switch", "wlm", ""),                # Windows, Linux: only where a build has no ui_switch_row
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
        ("ui_field_state_new_multi", "w", ""),         # a text setting of several lines; without it one line
        ("ui_text_area_new", "w", ""),                 # its box; the four are used together or not at all
        ("ui_text_area_placeholder", "w", ""),
        ("ui_child_text_area", "w", ""),
        ("ui_field_state_text", "wlm", ""),
        ("ui_text_input_new", "wlm", ""),
        ("ui_text_input_placeholder", "wlm", ""),
        ("ui_entity_map_get", "wlm", ""),
        ("ui_update_entity", "wlm", ""),
        ("ui_field_set_value_call", "wlm", ""),
        ("ui_field_set_value_vtable", "m", ""),
        ("ui_alloc_or_oom", "w", ""),
        ("ui_gpui_wndproc", "wm", ""),
        ("ui_app_notify", "wlm", ""),
        ("scroll_handle_new", "wl", ""),
    ]),
    ("People: Discord's own avatar and display name, which move (ui/user_look.cpp)", [
        ("look_avatar_new", "w", ""),
        ("look_avatar_into_any", "w", ""),
        ("look_pictures", "w", ""),
        ("look_name_new", "w", ""),
        ("look_name_into_any", "w", ""),
    ]),
    ("Modals and redraws: plugin modals, the frame hook (ui/modal.cpp, mac frame_mac.mm)", [
        ("modal_open", "wl", ""),
        ("modal_close", "wl", ""),
        ("modal_opts_vtable_lea", "wl", ""),
        ("workspace_lookup", "wl", ""),
        ("smol_str_new", "wl", ""),
        ("window_request_frame", "lm", ""),
        ("ui_task_post", "l", ""),                     # platform/linux/ui_task.cpp, as the next
        ("app_update_end", "l", ""),
        ("app_refresh_windows", "wl", ""),
    ]),
    ("Themes and toasts: theme colours, Cinder's toasts (ui/themes.cpp, core/toast.cpp)", [
        ("theme_current", "wlm", ""),
        ("theme_resolve", "wl", ""),
        ("theme_rebuild_derived", "wlm", ""),
        ("theme_builtin", "wl", ""),
        ("theme_tokens_json", "wl", ""),
        ("settings_body", "wl", ""),                   # ui/theme_pages.cpp, as the next four
        ("settings_body_background", "wl", ""),
        ("chat_column", "wl", ""),
        ("chat_column_background", "wl", ""),
        ("friends_page", "wl", ""),
        ("toast_show", "wlm", ""),
        ("smolstr_new", "wm", ""),                     # core/smolstr.cpp
    ]),
    ("Plugin element sites: plugin elements in Discord's UI (ui/ui_inject.cpp, mac ui_inject_mac.cpp)", [
        ("ui_site_rail_item", "wlm", ""),
        ("ui_site_account_panel", "wm", ""),           # Linux and 2.0.101989: a frame region, no site (see LINUX_UI_SITES)
        ("user_panels_child_call", "w", ""),          # a call site: used where ui_site_account_panel is gone
        ("ui_site_typing", "wlm", ""),
        ("ui_site_channel_toolbar", "w", ""),
        ("member_list_child_call", "w", ""),          # a call site: plugin elements above the member list
        ("member_list_child", "w", ""),               # what it calls
        ("user_panels_child_node_call", "w", ""),     # canary 2.0.102318: the same two places, made of nodes
        ("user_panels_child_node", "w", ""),
        ("member_list_child_node_call", "w", ""),
        ("member_list_child_node", "w", ""),
        ("ui_site_chatbar_gift", "wlm", ""),
        ("ui_site_chatbar_gif", "wlm", ""),
        ("ui_site_chatbar_sticker", "wlm", ""),
        ("ui_site_chatbar_emoji", "wlm", ""),
        ("ui_site_chatbar_apps", "wlm", ""),
        ("ui_site_chatbar_send", "wlm", ""),
        ("ui_site_settings_footer", "wlm", ""),
        ("kv_store_set", "l", ""),                     # platform/linux/open_channel.cpp
        ("a11y_node_set", "l", ""),                    # platform/linux/a11y_text.cpp
        ("rail_render", "wl", ""),                     # ui/rail_heights.cpp
        ("rail_render_direct", "w", ""),               # 2.0.102307: in its place where it returns what it made
        ("rail_remeasure", "wl", ""),
        ("footer_copy_text", "l", ""),
        ("footer_version_child_call", "l", ""),
        ("footer_version_child", "l", ""),
        ("footer_text_new", "l", ""),
        ("footer_text_into_any", "l", ""),
        ("entity_read_rich_text", "w", ""),            # chat drafts (insertTextIntoChatInputBox)
        ("rich_text_set_text", "w", ""),
        ("entity_handle_clone", "w", ""),
        ("entity_weak_drop", "w", ""),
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
        ("spoiler_is_open", "w", ""),
    ]),
    ("Message hover bar: plugins' buttons over a message (ui/message_popover.cpp)", [
        ("hover_bar_quick", "w", ""),                  # its field: hover_bar_quick_id
    ]),
    ("Above the message text: plugin elements over a message (ui/message_top.cpp)", [
        ("msg_text_build", "wm", ""),
        ("ui_node_new_node", "wm", ""),
        ("ui_node_add_cached", "wm", ""),
        ("ui_node_keyed_element", "wm", ""),
    ]),
    ("Inline decorations: message headers, member rows, DM rows, icons (ui/message_header.cpp, ui/member_row.cpp, ui/dm_row.cpp, ui/display_name.cpp, core/inline_icons.cpp)", [
        ("header_time_build", "wm", ""),
        ("header_time_build_21", "w", ""),             # 2.0.102307: in its place, with one more argument
        ("header_author_name", "wm", ""),
        ("member_list_view", "w", ""),                 # which view shows the member list, to draw it anew
        ("member_list_rows", "w", ""),                 # ... and its rows, which it keeps
        ("channel_list_row", "w", ""),                 # which view shows the channel list, to draw it anew
        ("member_row_a", "wm", ""),
        ("member_row_b", "wm", ""),
        ("member_row_c", "wm", ""),
        ("dm_row_render", "wm", ""),
        ("dm_row_render_view", "w", ""),             # 2.0.102307: in its place, with the row and the DM in one
        ("dm_list_keys", "w", ""),                   # DM rows with a header above them get taller (ui/dm_row.cpp)
        ("dm_list_heights", "w", ""),
        ("paint_svg", "wlm", ""),
        ("paint_svg_inner", "wl", ""),                # what Discord's own icons call; paint_svg is the small wrapper around it
        ("paint_line", "l", ""),                      # Linux: icons drawn per line (gpui inlines WrappedLine::paint)
        ("text_align_x", "l", ""),                    # Linux: where a centred or right-aligned row starts
        ("paint_image", "wlm", ""),
        ("paint_quad", "wl", ""),                       # for pictures behind a page; nothing uses it yet
        ("div_element_paint", "l", ""),               # Linux: grey pictures (platform/linux/grey_images.cpp)
        ("display_name_paint", "w", ""),             # styled names painted glyph by glyph (ui/display_name.cpp)
        ("display_name_paint_40", "w", ""),          # the same where its glyphs are 0x40 bytes (2.0.101989)
        ("display_name_glyphs", "w", ""),
        ("paint_glyph", "w", ""),                    # gpui's glyph paints, where styled names' effects end
        ("paint_glyph_plain", "w", ""),
    ]),
    ("Name colours: role colours in voice rows and names (ui/role_colors.cpp)", [
        ("voice_user_row", "wm", ""),
        ("voice_name_leaf", "wm", ""),
        ("role_text_color", "wm", ""),
        ("voice_name_leaf_in_place", "w", ""),       # 2.0.102307: these two change the element in its place
        ("role_text_color_in_place", "w", ""),
    ]),
    ("Notices: Cinder's notice bar (core/notice.cpp, mac notice_mac.cpp)", [
        ("shown_notice_get", "wm", ""),
        ("shown_notice_set", "wm", ""),
        ("shown_notice_clear", "wm", ""),
        ("shown_notice_dismiss", "m", ""),
        ("shown_notice_dismiss_click", "w", ""),
        ("shown_notice_render_ret", "wm", ""),         # a return address, not a function
        ("message_notice_new", "wm", ""),
        ("global_banner_new", "w", ""),                # Discord's new notice bar, on 2.0.102180 the only one
        ("string_clone", "w", ""),
    ]),
    ("Composer: Enter in the message box (ui/composer.cpp)", [
        ("submit_classify", "w", ""),
        ("autocomplete_enter", "w", ""),
        ("picker_enter", "w", ""),                     # Enter with a row of the "/" picker highlighted
        ("picker_move", "w", ""),
        ("composer_sticker_draft", "w", ""),           # ui/composer_sticker.cpp
        ("staged_files", "w", ""),                     # the files of the message, asked for at Enter
        ("staged_files_drop", "w", ""),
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
        ("menu_role_item", "wl", ""),
        ("menu_role_open", "wl", ""),
        ("menu_profile_actions_build", "wlm", ""),
        ("user_profile_open", "wl", ""),
        ("menu_search_result_build", "wlm", ""),
        ("context_menu_open", "wl", ""),
    ]),
    ("Channel list: channel names, rows and clicks (ui/channel_list.cpp, ui/channel_click.cpp)", [
        ("channel_list_label", "w", ""),
        ("channel_list_item", "wm", ""),
        ("channel_list_click", "w", ""),               # ui/channel_click.cpp
    ]),
    ("Native plugins: each turns off alone (plugins/<name>/native.cpp)", [
        ("slider_new", "w", ""),                       # volumeBooster
        ("volume_to_slider_position", "w", ""),
        ("volume_slider_call_ret", "w", ""),           # a return address, not a function
        ("char_counter_state", "w", ""),               # characterCounter
        ("char_counter_render", "wm", ""),
        ("char_counter_props", "w", ""),               # (counter_state inlined into it on 2.0.101652)
        ("hover_bar_render", "wm", ""),                # showAllMessageButtons
        ("gif_picker_new", "w", ""),                   # betterGifPicker
        ("gif_picker_view_store", "w", ""),            # an instruction, not a function
        ("gif_picker_chat_pick", "w", ""),             # gifPaste
        ("gif_tab_new", "w", ""),                      # 2.0.101989 on: the expression picker's GifTab
        ("gif_tab_new_cx6", "w", ""),                  # 2.0.102307: in its place, where cx is argument 6
        ("gif_tab_view_store", "w", ""),               # an instruction, not a function
        ("gif_tab_load_favorites", "w", ""),           # GifTab::load_favorites(self, &Option<(String, bool)>, cx)
        ("relative_time_bucket", "w", ""),             # dontRoundMyTimestamps
        ("profile_roles_count", "w", ""),              # alwaysExpandRoles
        ("profile_roles_section", "wm", ""),
        ("rtc_panel_text", "w", ""),                   # callTimer
        ("rtc_status_label", "w", ""),
        ("voice_call_idle_check", "w", ""),            # disableCallIdle: an instruction, not a function
        ("emoji_query", "wl", ""),                     # favoriteEmojiFirst
        ("emoji_search", "wl", ""),                    # noServerEmojis
        ("emoji_search_scoped", "w", ""),              # 2.0.102335: in its place, for a channel or a server
        ("emoji_rows_drop", "wl", ""),
        ("reply_quote", "wlm", ""),                    # replyTimestamp
        ("reply_quote_b", "w", ""),                    # 2.0.102307: a second copy of it
        ("composer_plus_clicked", "w", ""),            # betterUploadButton
        ("composer_render", "wm", ""),
        ("dm_sort_key", "wl", ""),                     # pinDms
        ("dm_order_update", "w", ""),
        ("dm_order_rebuild", "w", ""),
        ("dm_event_handler", "l", ""),                 # Linux: where the DM list's order is brought up to date
        ("spotify_auto_pause_poll", "wm", ""),         # spotifyCrack
        ("forum_default_layout", "w", ""),             # overrideForumDefaults
        ("forum_default_sort", "w", ""),
        ("quick_reactions_list", "w", ""),             # moreQuickReactions
        ("quick_reactions_take", "w", ""),
        ("quick_reactions_ret", "w", ""),              # a return address, not a function
        ("typing_dots_anim", "wl", ""),                # noTypingAnimation
        ("typing_dots_anim_r9", "w", ""),              # 2.0.102307: in its place, with its spec in r9 instead of rdx
        ("typing_dots_anim_ret", "wl", ""),            # a return address, not a function
        ("typing_dots_leaf_ret", "l", ""),             # a return address, not a function
        ("msg_image_link_hide", "wl", ""),             # imageLink
        ("msg_image_link_reply", "wl", ""),            # imageLink
        ("ringtone_secret_roll", "w", ""),             # secretRingTone: an instruction, not a function
        ("sound_play", "w", ""),                       # notificationVolume
        ("sound_send", "w", ""),
        ("voice_sound_play", "wl", ""),
        ("voice_sound_loop", "wl", ""),
        ("masked_link_paste", "wl", ""),               # noMaskedUrlPaste
        ("masked_link_domain_trusted", "wl", ""),      # alwaysTrust
        ("masked_link_domain_trusted_ret", "wl", ""),  # a return address, not a function
        ("masked_link_domain_trusted_ret2", "wl", ""),  # a return address, not a function (2.0.101989)
        ("masked_link_download_warning", "wl", ""),    # alwaysTrust
        ("masked_link_download_ret", "wl", ""),        # a return address, not a function
        ("masked_link_download_attachment_ret", "wl", ""),  # a return address, not a function
        ("pending_friends_row", "w", ""),              # noPendingCount
        ("pending_home_total", "w", ""),
        ("message_requests_count", "w", ""),
        ("message_requests_badge_ret", "w", ""),       # a return address, not a function
        ("tray_icon_load", "wl", ""),                  # noSystemBadge
        ("app_badge_sum", "l", ""),                    # Linux: the count on the launcher's icon
        ("jump_rejection_for_message", "wl", ""),      # noUnblockToJump
        ("message_deleted_remove", "w", ""),           # messageLogger: your own deleted messages stay in their place
        ("experiment_eval_bool", "wl", ""),            # core/experiments.cpp (pictureInPicture)
        ("idle_timer_poll", "w", ""),                  # customIdle (its field: idle_timer_ms)
        ("idle_state_set", "w", ""),                   # customIdle (remain in idle)
    ]),
    ("Detections (patcher only): must stay a constant false", [
        ("client_mods_false", "w", ""),
    ]),
    ("Clipboard: copying text the way Phoenix's own Copy items do (platform/linux/clipboard.cpp)", [
        ("clipboard_write", "l", ""),
        ("clipboard_item_new", "l", ""),
    ]),
    ("Drawing over a whole window and following the mouse (platform/linux/over_window.cpp)", [
        ("window_draw_roots", "l", ""),                # what is painted after it is on top
        ("window_dispatch_event", "l", ""),            # its field: window_mouse
    ]),
    ("Links: opening them the way Phoenix does (platform/linux/open.cpp)", [
        ("open_url", "l", ""),
    ]),
    ("Stopped panics: Phoenix's own way to end one of its panics (core/seh.h, platform/linux/win32.cpp)", [
        ("rust_panic_cleanup", "l", ""),               # without it the panic's memory stays behind
    ]),
    ("Access gate: the answer behind Discord's No Access page (core/app_access.h); Windows changes it in the program instead", [
        ("app_access_answer", "l", ""),                # without it Discord's page stays
    ]),
]

# Linux symbols and fields only cinder-scan (scanner/src/finders) looks for. The Python Linux scan
# (phxpatch.LINUX_SYMBOLS, linux_fields) is being retired and gets no new finders, so its maps lack
# these: scanner/tests/oracle.py leaves them out of its comparison, and the registry tests
# (patcher/tests/test_symbol_decls.py) check that these are exactly what the two scans differ by.
LINUX_RUST_ONLY = (
    "settings_page_has_view",
    "ui_child_switch",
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
    "menu_emoji_build",
    "menu_chain_item_new",
    "menu_chain_icon",
    "menu_chain_set_click",
    "menu_chain_push",
    "menu_chain_alloc",
    "toast_show",
    "ui_task_post",
    "app_update_end",
    "click_row_render",
    "click_msg_edit_handler",
    "click_msg_reply_handler",
    "chat_pane_type_id",
    "tokio_enter",
    "paint_image",
    "div_element_paint",
    "window_draw_roots",
    "window_dispatch_event",
    "clipboard_write",
    "clipboard_item_new",
    "open_url",
    "settings_page_subnav",
    "a11y_node_set",
    "rail_render",
    "rail_remeasure",
    "kv_store_set",
    "rust_panic_cleanup",
    "deep_link_open",
    "gateway_ws_next",
    "context_menu_open",
    "settings_body",
    "settings_body_background",
    "chat_column",
    "chat_column_background",
    "friends_page",
    "asset_embedded_get",
    "paint_quad",
    "voice_sound_play",
    "voice_sound_loop",
    "boost_peek_lottie",
    "boost_row_lottie",
    "tray_icon_load",
    "paint_svg_inner",
    "app_access_answer",
    "masked_link_paste",
    "masked_link_domain_trusted",
    "masked_link_domain_trusted_ret",
    "masked_link_domain_trusted_ret2",
    "masked_link_download_warning",
    "masked_link_download_ret",
    "masked_link_download_attachment_ret",
    "msg_image_link_hide",
    "msg_image_link_reply",
    "jump_rejection_for_message",
    "emoji_query",
    "emoji_search",
    "emoji_rows_drop",
    "reply_quote",
    "dm_sort_key",
    "dm_event_handler",
    "typing_dots_anim",
    "typing_dots_anim_ret",
    "typing_dots_leaf_ret",
    "app_badge_sum",
    "experiment_eval_bool",
    "user_profile_open",
    "ui_deferred_into_any",
)
# Fields that a Linux map may lack: their finder failing turns off what map_notes.EXTRAS says, and nothing else. A failing
# finder of any other field stops the map (tools/mapplatforms.py).
LINUX_EXTRA_FIELDS = ("listeners_mouse_move", "listeners_mouse_up", "listeners_mouse_exit", "listeners_scroll",
                      "window_key_input", "render_image_shift", "window_mouse", "voice_sound_bytes", "window_view_stack",
                      "reply_ref_id", "reply_author_name_len", "dm_key_flag", "dm_key_channel", "dm_order_at",
                      "dm_order_seen", "dm_state_version")
LINUX_RUST_ONLY_FIELDS = (
    "menu_ctx_message",
    "menu_user_by_kind",
    "listeners_mouse_move",
    "listeners_mouse_up",
    "listeners_mouse_exit",
    "listeners_scroll",
    "window_key_input",
    "row_message_id",
    "window_modifiers",
    "tokio_context",
    "rest_opts_size",
    "render_image_shift",
    "window_mouse",
    "a11y_label",
    "a11y_role",
    "a11y_node_role",
    "rail_list",
    "ui_task_run",
    "ui_task_location",
    "ui_task_time",
    "app_pending_updates",
    "ws_message_tag",
    "voice_sound_bytes",
    "window_view_stack",
    "reply_ref_id",
    "reply_author_name_len",
    "dm_key_flag",
    "dm_key_channel",
    "dm_order_at",
    "dm_order_seen",
    "dm_state_version",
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
