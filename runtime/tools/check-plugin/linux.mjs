// What Cinder can put into Discord on Linux, read from the sources, for the plugin check and for docs/linux-plugins.md. The
// running Cinder doesn't use this: it says what its installs came to (core/features.h). Here a feature is there when the
// Linux patcher looks for all of its functions (patcher/cinder_symbols.py), so porting one changes this by itself.
// test/linux_features_test.mjs checks that core/vpcore.cpp records the same features.
import { readFileSync, readdirSync, existsSync } from "node:fs";

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

export const FEATURE_SYMBOLS = {
    "settings.pages": ["settings_page_changed", "settings_page_title", "settings_page_visible", "settings_category_header", "settings_page_dispatch"],
    "theme": ["theme_resolve", "theme_rebuild_derived", "theme_builtin", "theme_tokens_json"],
    "gateway.events": ["gateway_utf8_got", "gateway_utf8_ret_a", "gateway_utf8_ret_b"],
    "gateway.rewrite": ["gateway_utf8_got", "gateway_utf8_ret_a", "gateway_utf8_ret_b"],
    "http.request": ["rest_future_poll", "rest_future_drop", "rest_encode_body"],
    "http.response": ["rest_future_poll", "rest_future_drop"],
    "http.block": ["rest_future_poll", "rest_future_drop"],
    "http.url": ["rest_future_poll", "rest_future_drop"],
    "message.send": ["rest_future_poll", "rest_encode_body"],
    "message.cancel": ["submit_classify"],
    "gateway.inject": ["gateway_on_message", "gateway_decode_text"],
    "gateway.send": ["ws_buffer_frame_a", "ws_buffer_frame_b"],
    "toast": ["toast_show", "theme_current"],
    "notice": ["shown_notice_get", "shown_notice_set", "shown_notice_clear"],
    "modal": ["workspace_lookup", "smol_str_new", "window_request_frame"],
    "menu.message": ["message_menu_entry_item", "message_menu_collect"],
    "menu.user": ["menu_user_build", "menu_user_collect"],
    "menu.channel": ["menu_channel_build"],
    "menu.guild": ["menu_guild_build", "menu_guild_finish"],
    "menu.role": ["menu_role_item", "menu_role_open"],
    "menu.expression": ["menu_emoji_build"],
    "menu.element": ["context_menu_open"],
    "commands": ["submit_classify"],
    "composer.refuse": ["submit_classify"],
    "composer.stickerToDraft": ["composer_sticker_draft"],
    "composer.text": ["ui_site_chatbar_gift", "rich_text_set_text", "entity_read_rich_text"],
    "slot.chatbar": ["ui_site_chatbar_gift"],   // (its hook starts each pass over the buttons, ui/ui_inject.cpp)
    "slot.channelToolbar": ["ui_site_channel_toolbar"],
    "slot.serverList": ["ui_site_rail_item"],
    "slot.memberList": ["member_list_child_call"],
    "slot.account": ["user_panels_child_call"],   // (ui_site_account_panel: older builds of Windows and macOS)
    "message.click": ["click_row_render", "chat_pane_type_id"],
    "slot.message": ["click_row_render", "chat_pane_type_id"],
    "slot.messagePopover": ["hover_bar_quick"],
    "channel.click": ["channel_list_click"],
    "text.messageHeader": ["header_time_build"],
    "text.authorName": ["header_author_name"],
    "message.authorColor": ["header_author_name"],
    "color.memberRow": ["member_row_b"],
    "text.replyName": ["reply_quote"],
    "text.memberRow": ["member_row_a"],
    "text.dmRow": ["dm_row_render"],
    "text.channelRow": ["channel_list_item"],
    "text.typing": ["smolstr_new"],
    "color.user": ["paint_line", "rich_text_glyph_runs"],
    "color.voice": ["voice_user_row", "voice_name_leaf"],
    "spoilers.reveal": ["spoiler_is_open"],
    "loading.quotes": ["loading_tip_text"],
    "assets": ["asset_embedded_get"],
    "image.paint": ["paint_image", "paint_line"],
};
// Features that a function of the Linux code answers, whatever the patcher finds: [the file, the function].
export const LINUX_ANSWERS = {
    "keys": ["platform/linux/os.cpp", "cinder_keys_on"],
    "links.hook": ["platform/linux/os.cpp", "cinder_link_hook_on"],
};

// Functions that a plugin's native.cpp uses in place of others on another system, or beside them in another version of Discord:
// it does without them.
const INSTEAD = ["dm_order_rebuild", "dm_order_update", "emoji_search_scoped", "reply_quote_b", "typing_dots_anim_r9"];

// name -> the platforms whose patcher finds it, as patcher/cinder_symbols.py declares them.
export function symbolPlatforms() {
    return new Map([...read("../patcher/cinder_symbols.py").matchAll(/^\s+\("(\w+)", "([wlm]+)", "[wlm]*"\)/gm)].map(m => [m[1], m[2]]));
}

// Every NativePatch in the plugins' native.cpp: { plugin, feature, symbols, none } (none: it says that this platform has
// nothing for it, or stays off on a build that nobody compared).
export function nativePatches() {
    const out = [];
    for (const dir of readdirSync(new URL("../../plugins", import.meta.url))) {
        if (!existsSync(new URL(`../../plugins/${dir}/native.cpp`, import.meta.url))) continue;
        const text = read(`plugins/${dir}/native.cpp`), all = [...text.matchAll(/^static NativePatch \w+\{"(\w+)", (?:\w+|\[\].*), (?:true|false)(?:, "([\w.]+)")?\};/gm)];
        if (!all.length) continue;
        const symbols = [...text.matchAll(/cinder_(?:symbol_opt|symbol|hook)\("(\w+)"/g)].map(m => m[1]).filter(s => !s.startsWith("rust_") && !INSTEAD.includes(s));
        if (/experiment_overrides_install\(\)/.test(text)) symbols.push("experiment_eval_bool");   // (core/experiments.cpp)
        out.push({ dir, plugin: all.at(-1)[1], feature: all.find(m => m[2])?.[2], symbols: [...new Set(symbols)],
            none: /cinder_feature_none\(\)|cinder_build_compared\(\)/.test(text) });
    }
    return out;
}

export function linuxStates() {
    const on = symbolPlatforms();
    const there = names => names.length > 0 && names.every(n => {
        if (!on.has(n)) throw new Error(`patcher/cinder_symbols.py declares no ${n}`);
        return on.get(n).includes("l");
    });
    const states = Object.fromEntries(Object.entries(FEATURE_SYMBOLS).map(([f, names]) => [f, there(names) ? "yes" : "no"]));
    for (const [f, [file, fn]] of Object.entries(LINUX_ANSWERS)) states[f] = new RegExp(`${fn}\\(\\) \\{ cinder_feature_none\\(\\)`).test(read(file)) ? "no" : "yes";
    const skipped = read("build.sh").match(/^SKIP="(.*)"/m)[1];   // not part of the Linux build
    for (const p of nativePatches()) {
        if (skipped.includes(`plugins/${p.dir}/`)) continue;
        // (one that names no function here works through its feature: TypingTweaks)
        states[`hook.${p.plugin}`] = !p.none && there(p.symbols.length ? p.symbols : FEATURE_SYMBOLS[p.feature] ?? []) ? "yes" : "no";
        if (p.feature && !(p.feature in FEATURE_SYMBOLS)) states[p.feature] = states[`hook.${p.plugin}`];
    }
    return states;
}
