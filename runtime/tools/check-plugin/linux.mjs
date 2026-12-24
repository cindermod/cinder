// What Cinder can put into Discord on Linux: each feature of js/cinder.js that has functions of Discord's behind it, and
// those functions' names in patcher/cinder_symbols.py. A feature is there when the Linux patcher looks for all of them,
// so porting one changes this by itself. Empty: Cinder needs none of them there, it sits in front of the system's
// libraries (platform/linux/keys.cpp and relaunch.cpp).
// core/vpcore.cpp records the same features from what its installs came to (cinder_feature), and core/health.cpp says
// which of them are "no" on Linux; test/linux_features_test.mjs compares all three.
import { readFileSync } from "node:fs";
import { PACKED } from "../core_facts.mjs";

export const FEATURE_SYMBOLS = {
    "http.request": ["rest_future_poll", "rest_future_drop", "rest_encode_body"],
    "http.response": ["rest_future_poll", "rest_future_drop"],
    "http.block": ["rest_future_poll", "rest_future_drop"],
    "http.url": ["rest_future_poll", "rest_future_drop"],
    "message.send": ["rest_future_poll", "rest_encode_body"],
    "gateway.inject": ["gateway_on_message", "gateway_decode_text"],
    "gateway.send": ["ws_buffer_frame_a", "ws_buffer_frame_b"],
    "toast": ["toast_show", "theme_current"],
    "notice": ["shown_notice_get", "shown_notice_set", "shown_notice_clear", "message_notice_new"],
    "modal": ["workspace_lookup", "smol_str_new", "window_request_frame"],
    "menu.message": ["message_menu_entry_item", "message_menu_collect"],
    "menu.user": ["menu_user_build", "menu_user_collect"],
    "menu.channel": ["menu_channel_build"],
    "menu.guild": ["menu_guild_build", "menu_guild_finish"],
    "menu.role": ["menu_role_item", "menu_role_open"],
    "menu.expression": ["menu_emoji_build"],
    "menu.element": ["context_menu_open"],
    "commands": ["rest_future_poll", "rest_encode_body"],   // at Enter (submit_classify), else out of the outgoing request
    "composer.refuse": ["submit_classify"],
    "composer.stickerToDraft": ["composer_sticker_draft"],
    "composer.text": ["rich_text_set_text", "entity_read_rich_text"],
    "slot.chatbar": ["ui_site_chatbar_send"],
    "slot.serverList": ["ui_site_rail_item"],
    "slot.account": ["user_panels_child_call"],   // (ui_site_account_panel: older builds of Windows and macOS)
    "message.click": ["click_row_render", "chat_pane_type_id"],
    "channel.click": ["channel_list_click"],
    "text.messageHeader": ["header_time_build"],
    "text.authorName": ["header_author_name"],
    "message.authorColor": ["header_author_name"],
    "text.replyName": ["reply_quote"],
    "text.memberRow": ["member_row_a"],
    "text.dmRow": ["dm_row_render"],
    "text.channelRow": ["channel_list_item"],
    "text.typing": ["smol_str_new"],
    "color.user": ["paint_line"],
    "spoilers.reveal": ["spoiler_is_open"],
    "loading.quotes": ["loading_tip_text"],
    "assets": ["asset_embedded_get"],
    "keys": [],
    "links.hook": [],
};

// name -> the platforms whose patcher finds it, as patcher/cinder_symbols.py declares them (the npm package has them in
// core_facts.json).
export function symbolPlatforms() {
    if (PACKED) return new Map(PACKED.symbols);
    const text = readFileSync(new URL("../../../patcher/cinder_symbols.py", import.meta.url), "utf8");
    return new Map([...text.matchAll(/^\s+\("(\w+)", "([wlm]+)", "[wlm]*"\)/gm)].map(m => [m[1], m[2]]));
}

export function linuxStates() {
    const on = symbolPlatforms();
    const there = names => names.every(n => {
        if (!on.has(n)) throw new Error(`patcher/cinder_symbols.py declares no ${n}`);
        return on.get(n).includes("l");
    });
    return Object.fromEntries(Object.entries(FEATURE_SYMBOLS).map(([f, names]) => [f, there(names) ? "yes" : "no"]));
}
