//! The Windows finders: phxpatch.py's SYMBOLS for discord.exe, in the same order, so the map this
//! writes is the one the Python scan writes.
//!
//! Each names the Python it ports; the docstrings there say what the function is and how it was
//! told apart. The code is the Linux build's Rust compiled for the Win64 ABI (arguments in rcx,
//! rdx, r8, r9, then the stack; the result's address first when it does not fit in rax), so a
//! finder that only follows strings, calls and vtables is the Linux one (gateway::gateway_peek,
//! net, settings::symbol), and one that reads registers is its own.
//!
//! Python first tries a pattern for some of these, on the one exe the patterns were generated from
//! (`_fast`). Here the scan always decides, as it does in Python on every other build.
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use super::{gateway, net, settings as linux_settings, Finder};
use crate::dis::Ins;
use crate::miss;
use crate::patterns::{self, Tables};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, OnceLock};

pub mod channel_click;
pub mod chat;
pub mod clicks;
pub mod field_state;
pub mod fields;
pub mod gif;
pub mod idle;
pub mod links;
pub mod lists;
pub mod menu;
pub mod menus;
pub mod modal;
pub mod notices;
pub mod picture;
pub mod plugins;
pub mod profile;
pub mod runtime;
pub mod settings;
pub mod sounds;
pub mod system;
pub mod themes;
pub mod ui;
pub mod user_menu;

pub const TABLES: Tables = Tables { patterns: crate::tables::win_x64::PATTERNS, anchors: crate::tables::win_x64::ANCHORS, arch: &patterns::X64 };

type Symbol = (&'static str, &'static str, Finder);

/// phxpatch's SYMBOLS, in its order: (name, its group, the group's finder). First the
/// ones before the patterns, then every symbol with a pattern and no finder of its own, then LAST.
pub fn symbols() -> &'static [Symbol] {
    static ALL: OnceLock<Vec<Symbol>> = OnceLock::new();
    ALL.get_or_init(|| {
        let by_pattern = TABLES.patterns.iter().filter(|p| !p.scanned).map(|p| (p.name, "patterns", by_pattern as Finder));
        FIRST.iter().copied().chain(by_pattern).chain(LAST.iter().copied()).collect()
    })
}

const FIRST: &[Symbol] = &[
    ("gateway_peek", "gateway", gateway_symbol),
    ("gateway_parse_a", "gateway", gateway_symbol),
    ("gateway_parse_b", "gateway", gateway_symbol),
    ("text_paint", "text", text_symbol),
    ("wrapped_line_paint", "text", text_symbol),
    ("shaped_line_paint", "text", text_symbol),
    ("shaped_line_paint_runs", "text", text_symbol),
    ("rich_text_glyph_runs", "text", text_symbol),
    ("gateway_decode", "gateway", gateway_symbol),
    ("gateway_on_message", "gateway", gateway_symbol),
    ("gateway_decode_text", "gateway", gateway_symbol),
    ("gateway_poll", "gateway", gateway_symbol),
    ("gateway_ws_next", "gateway", gateway_symbol),
    ("message_menu_item", "message menu", menu::symbol),
    ("message_menu_entry_item", "message menu", menu::symbol),
    ("message_menu_next", "message menu", menu::symbol),
    ("message_menu_collect", "message menu", menu::symbol),
    ("ui_switch_inner_label", "ui", ui::symbol),
    ("ui_switch_inner_description", "ui", ui::symbol),
    ("icon_names", "icon names", linux_settings::symbol),
    ("ws_buffer_frame_a", "net", net::symbol),
    ("ws_buffer_frame_b", "net", net::symbol),
    ("bytes_static_clone", "net", net_symbol),
    ("rest_request", "net", net_symbol),
    ("loading_tip_text", "data", modal::data_symbol),
    ("rest_encode_body", "net", net::symbol),
    ("rest_future_poll", "net", net::symbol),
    ("rest_future_drop", "net", net::symbol),
    ("settings_sidebar", "settings", settings::symbol),
    ("settings_page_vec", "settings", settings::symbol),
    ("settings_page_icons", "settings", settings::symbol),
    ("settings_page_title", "settings", settings::symbol),
    ("settings_set_page", "settings", settings::symbol),
    ("settings_page_changed", "settings", settings::symbol),
    ("settings_page_visible", "settings", settings::symbol),
    ("settings_category_header", "settings", settings::symbol),
    ("settings_page_dispatch", "settings", settings::symbol),
    ("tokio_try_current", "runtime", runtime::symbol),
    ("tokio_enter", "runtime", runtime::symbol),
    ("rust_dealloc", "runtime", runtime::symbol),
    ("ringtone_secret_roll", "sounds", sounds::symbol),
];

const LAST: &[Symbol] = &[
    ("theme_tokens_json", "data", modal::data_symbol),
    ("shown_notice_render_ret", "notices", notices::symbol),
    ("click_msg_edit_handler", "clicks", clicks::symbol),
    ("click_msg_reply_handler", "clicks", clicks::symbol),
    ("reset_composer", "composer", plugins::symbol),
    ("deep_link_open", "links", links::symbol),
    ("dm_list_keys", "lists", lists::symbol),
    ("dm_list_heights", "lists", lists::symbol),
    ("msg_text_build", "message text", plugins::symbol),
    ("ui_node_new_node", "system", system::symbol),
    ("ui_node_add_cached", "system", system::symbol),
    ("ui_node_keyed_element", "system", system::symbol),
    ("ui_site_settings_footer", "sites", ui::site),
    ("rust_alloc", "runtime", runtime::symbol),
    ("menu_items_grow", "menus", menus::symbol),
    ("menu_guild_items_grow", "menus", menus::symbol),
    ("menu_item_new_inner", "menus", menus::symbol),
    ("menu_user_kind_build", "user menu", user_menu::symbol),
    ("menu_user_build_guild", "user menu", user_menu::symbol),
    ("menu_user_build_members", "user menu", user_menu::symbol),
    ("char_counter_props", "char counter", plugins::symbol),
    ("emoji_search", "chat", chat::symbol),
    ("emoji_rows_drop", "chat", chat::symbol),
    ("volume_slider_call_ret", "sounds", sounds::symbol),
    ("user_panels_child_call", "system", system::symbol),
    ("gif_picker_new", "gif", gif::symbol),
    ("gif_picker_view_store", "gif", gif::symbol),
    ("gif_picker_chat_pick", "gif", gif::symbol),
    ("gif_tab_new", "gif", gif::symbol),
    ("gif_tab_view_store", "gif", gif::symbol),
    ("gif_tab_load_favorites", "gif", gif::symbol),
    ("voice_call_idle_check", "sounds", sounds::symbol),
    ("display_name_paint", "lists", lists::symbol),
    ("display_name_paint_40", "lists", lists::symbol),
    ("display_name_glyphs", "lists", lists::symbol),
    ("paint_glyph", "lists", lists::symbol),
    ("paint_glyph_plain", "lists", lists::symbol),
    ("pending_friends_row", "lists", lists::symbol),
    ("pending_home_total", "lists", lists::symbol),
    ("message_requests_count", "lists", lists::symbol),
    ("typing_dots_anim", "chat", chat::symbol),
    ("typing_dots_anim_ret", "chat", chat::symbol),
    ("channel_list_click", "chat", |s, _| channel_click::click(s)),
    ("composer_sticker_draft", "chat", chat::symbol),
    ("sound_play", "sounds", sounds::symbol),
    ("sound_send", "sounds", sounds::symbol),
    ("voice_sound_play", "sounds", sounds::symbol),
    ("voice_sound_loop", "sounds", sounds::symbol),
    ("msg_image_link_hide", "chat", chat::symbol),
    ("msg_image_link_reply", "chat", chat::symbol),
    ("asset_embedded_get", "system", system::symbol),
    ("masked_link_paste", "links", links::symbol),
    ("masked_link_domain_trusted", "links", links::symbol),
    ("masked_link_domain_trusted_ret", "links", links::symbol),
    ("masked_link_domain_trusted_ret2", "links", links::symbol),
    ("masked_link_download_warning", "links", links::symbol),
    ("jump_rejection_for_message", "links", links::symbol),
    ("masked_link_download_ret", "links", links::symbol),
    ("masked_link_download_attachment_ret", "links", links::symbol),
    ("tray_icon_load", "system", system::symbol),
    ("forum_default_layout", "lists", lists::symbol),
    ("forum_default_sort", "lists", lists::symbol),
    ("experiment_eval_bool", "system", system::symbol),
    ("idle_timer_poll", "system", |s, _| Ok(idle::timer(s)?.poll)),
    ("modal_open", "modal", modal::symbol),
    ("modal_close", "modal", modal::symbol),
    ("client_mods_false", "data", modal::data_symbol),
    ("context_menu_open", "modal", modal::symbol),
    ("modal_opts_vtable_lea", "modal", modal::symbol),
    ("chat_pane_type_id", "data", modal::data_symbol),
];

/// phxpatch's NATIVE_FALLBACKS: what finds a symbol where its pattern fits nothing.
const FALLBACKS: &[(&str, Finder)] = &[
    // the theme setters say which they are, whatever Discord changes inside them
    ("app_refresh_windows", themes::symbol),
    ("theme_builtin", themes::symbol),
    ("theme_current", themes::symbol),
    ("theme_rebuild_derived", themes::symbol),
    ("theme_resolve", themes::symbol),
    ("composer_plus_clicked", chat::symbol),
    ("dm_row_render", lists::symbol),
    ("header_author_name", lists::symbol),
    ("header_time_build", lists::symbol),
    ("member_row_a", lists::symbol),
    ("member_row_b", lists::symbol),
    ("member_row_c", lists::symbol),
    ("profile_roles_section", lists::symbol),
    ("voice_name_leaf", lists::symbol),
    ("menu_emoji_build", menus::symbol),
    ("menu_chain_icon", menus::symbol),
    ("menu_chain_item_new", menus::symbol),
    ("menu_chain_push", menus::symbol),
    ("menu_chain_set_click", menus::symbol),
    ("menu_finish", menus::symbol),
    ("menu_guild_click", menus::symbol),
    ("menu_guild_finish", menus::symbol),
    ("menu_guild_item_new", menus::symbol),
    ("menu_profile_actions_build", menus::symbol),
    ("menu_role_item", menus::symbol),
    ("menu_role_open", menus::symbol),
    ("message_notice_new", notices::symbol),
    ("shown_notice_clear", notices::symbol),
    ("shown_notice_dismiss_click", notices::symbol),
    ("volume_to_slider_position", sounds::symbol),
    ("rtc_panel_text", system::symbol),
    ("channel_list_item", plugins::symbol),
    ("char_counter_render", plugins::symbol),
    ("dm_order_rebuild", plugins::symbol),
    ("dm_order_update", plugins::symbol),
    ("dm_sort_key", plugins::symbol),
    ("hover_bar_render", plugins::symbol),
    ("menu_user_build", user_menu::symbol),
    ("menu_user_collect", user_menu::symbol),
    ("rich_text_set_text", plugins::symbol),
    ("spotify_auto_pause_poll", plugins::symbol),
    ("click_hitbox_is_hovered", clicks::symbol),
    ("entity_read_rich_text", clicks::symbol),
    ("paint_svg", ui::symbol),
    ("smol_str_new", ui::symbol),
    ("smolstr_new", ui::symbol),
    ("ui_button_new", ui::symbol),
    ("ui_child_button", ui::symbol),
    ("ui_child_div", ui::symbol),
    ("ui_child_text_input", field_state::symbol),
    ("ui_deferred_into_any", ui::symbol),
    ("ui_div_into_any", ui::symbol),
    ("ui_field_set_value_call", field_state::symbol),
    ("ui_field_state_new", field_state::symbol),
    ("ui_field_state_text", field_state::symbol),
    ("ui_flex", ui::symbol),
    ("ui_gpui_wndproc", ui::symbol),
    ("ui_select_into_any", ui::symbol),
    ("ui_select_label", ui::symbol),
    ("ui_select_new", ui::symbol),
    ("ui_select_option_new", ui::symbol),
    ("ui_select_options", ui::symbol),
    ("ui_select_value", ui::symbol),
    ("ui_site_account_panel", ui::site),
    ("ui_site_chatbar_apps", ui::site),
    ("ui_site_chatbar_emoji", ui::site),
    ("ui_site_chatbar_gif", ui::site),
    ("ui_site_chatbar_gift", ui::site),
    ("ui_site_chatbar_send", ui::site),
    ("ui_site_chatbar_sticker", ui::site),
    ("ui_site_rail_item", ui::site),
    ("ui_site_typing", ui::site),
    ("ui_spacing", ui::symbol),
    ("ui_switch_new", ui::symbol),
    ("ui_switch_row", ui::symbol),
    ("ui_text_input_placeholder", field_state::symbol),
    ("workspace_lookup", clicks::symbol),
];

/// `LAYOUT_CHECKS`: symbols whose structs the runtime builds itself count only while the layout is the
/// one it builds, however they were found.
pub fn check(s: &Scan, name: &str, rva: u64) -> R<()> {
    match name {
        "paint_image" => picture::check(s, rva),
        "theme_resolve" | "theme_rebuild_derived" | "theme_builtin" => themes::check(s, name, rva),
        _ => Ok(()),
    }
}

/// `_native_symbols`: a symbol by its pattern, else by its fallback.
fn by_pattern(s: &Scan, name: &str) -> R<u64> {
    let why = match patterns::symbol(s, name) {
        Ok(f) => {
            if name == "user_profile_open" { profile::check(s, f)?; }   // NATIVE_CHECKS
            if name == "menu_emoji_build" && menus::emoji_build_checked(s)? != f {
                return Err(Miss::Refused(format!("menu_emoji_build: its pattern fits {f:#x}, not the emoji menu builder")));
            }
            return Ok(f);
        }
        Err(e) => e,
    };
    let why = why.msg();
    let Some((_, find)) = FALLBACKS.iter().find(|f| f.0 == name) else { miss!("{why}") };
    find(s, name).map_err(|e| match e {
        Miss::Refused(m) => Miss::Refused(format!("{why}; scan: {m}")),
        e => Miss::Error(format!("{why}; scan: {}", e.msg())),
    })
}

// ---------------------------------------------------------------- shared

/// `{img.func_of(c)[0] for c in _call_sites(img, target)}`: a site outside any function is an error.
fn caller_funcs(s: &Scan, target: u64) -> R<BTreeSet<u64>> {
    s.call_sites(target).into_iter().map(|c| Ok(s.func_of(c)?.0)).collect()
}

/// `{img.func_of(c) for c in _call_sites(img, target)}`, as (start, end).
fn caller_ranges(s: &Scan, target: u64) -> R<BTreeSet<(u64, u64)>> {
    s.call_sites(target).into_iter().map(|c| s.func_of(c)).collect()
}

/// The direct calls among `ins`.
fn calls(ins: &[Ins]) -> impl DoubleEndedIterator<Item = &Ins> { ins.iter().filter(|x| x.mnemonic == "call" && x.op_str.starts_with("0x")) }

/// `_calls_in(img, beg, end)`: the targets of the direct calls, in order.
fn calls_in(ins: &[Ins]) -> impl DoubleEndedIterator<Item = u64> + '_ { calls(ins).filter_map(|x| parse_int(&x.op_str)).map(|v| v as u64) }

/// (count, value) pairs, the highest count first and among equal ones the highest value, as
/// Python's `sorted(((n, v) ..), reverse=True)`.
fn ranked(counts: impl IntoIterator<Item = (u64, usize)>) -> Vec<(usize, u64)> {
    let mut v: Vec<(usize, u64)> = counts.into_iter().map(|(x, n)| (n, x)).collect();
    v.sort_by(|a, b| b.cmp(a));
    v
}

/// `ranked`, of functions by how many call sites they have.
fn ranked_by_calls(s: &Scan, funcs: impl IntoIterator<Item = u64>) -> Vec<(usize, u64)> { ranked(funcs.into_iter().map(|f| (f, s.call_sites(f).len()))) }

/// The most called of `funcs`, the highest of equally called ones.
fn most_called(s: &Scan, funcs: impl IntoIterator<Item = u64>) -> Option<u64> { ranked_by_calls(s, funcs).first().map(|x| x.1) }

/// Where case `k` of the jump table at `table` goes: table + its i32 entry.
fn jumps_through(s: &Scan, table: u64, k: u64) -> Option<u64> {
    let b = s.img.bytes(table.checked_add(4 * k)?, 4)?;
    Some(table.wrapping_add_signed(i32::from_le_bytes(b.try_into().unwrap()) as i64) & 0xffff_ffff)
}

/// The target of a direct call, None for any other instruction.
fn callee(x: &Ins) -> Option<u64> { calls_in(std::slice::from_ref(x)).next() }

fn is(x: &Ins, mnemonic: &str, op: &str) -> bool { x.mnemonic == mnemonic && x.op_str == op }

/// `op_str.split(",")[0]`: the first operand, which most instructions write.
fn first(x: &Ins) -> &str { x.op_str.split(',').next().unwrap_or("") }

/// The functions with a reference to `text`, by start.
fn naming(s: &Scan, text: &str) -> R<BTreeSet<u64>> { Ok(s.funcs_referencing(text)?.into_iter().map(|f| f.0).collect()) }

/// `_callees`: what the function at `f` calls; nothing where there is none.
fn callees(s: &Scan, f: u64) -> R<BTreeSet<u64>> {
    if s.lx_fn(f).is_none() { return Ok(BTreeSet::new()); }
    Ok(calls_in(&s.lx_body(f, None)?).collect())
}

/// `_callers`: the functions calling `f` (sites outside any function are skipped).
fn callers(s: &Scan, f: u64) -> BTreeSet<u64> { s.caller_ranges_in(f).into_iter().map(|r| r.0).collect() }

/// The function that starts at `f`, if it has at most `most` bytes.
fn small(s: &Scan, f: u64, most: u64) -> Option<(u64, u64)> { s.lx_fn(f).filter(|r| r.0 == f && r.1 - r.0 <= most) }

/// The register one of the first `n` instructions keeps `arg` in (`mov R, arg`).
fn kept(ins: &[Ins], n: usize, arg: &str) -> Option<String> {
    ins.iter().take(n).find(|x| x.mnemonic == "mov" && x.op_str.strip_suffix(arg).is_some_and(|o| o.ends_with(", "))).map(|x| first(x).to_string())
}

/// Where the direct jumps among `ins` go.
fn jump_targets(ins: &[Ins]) -> BTreeSet<u64> { ins.iter().filter(|x| x.mnemonic.starts_with('j') && x.op_str.starts_with("0x")).filter_map(|x| parse_int(&x.op_str)).map(|t| t as u64).collect() }

/// `_last_run`: the instructions that always run right before the call at `site`: after the function's
/// last call, jump or jump target before it.
fn last_run(s: &Scan, site: u64) -> R<Vec<Ins>> {
    let mut ins = s.lx_body(site, None)?;
    let targets = jump_targets(&ins);
    if targets.contains(&site) { return Ok(Vec::new()); }
    ins.retain(|x| x.address < site);
    let start = ins.iter().rposition(|x| x.mnemonic == "call" || x.mnemonic.starts_with('j')).map_or(0, |k| k + 1);
    let start = start.max(ins.iter().rposition(|x| targets.contains(&x.address)).unwrap_or(0));
    Ok(ins.split_off(start))
}

fn has(ins: &[Ins], mnemonic: &str, op: impl Fn(&str) -> bool) -> bool {
    ins.iter().any(|x| x.mnemonic == mnemonic && op(&x.op_str))
}

// ---------------------------------------------------------------- gateway

fn gateway_symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "gateway_peek" => gateway::gateway_peek(s),
        "gateway_parse_a" => Ok(gateway_parsers(s)?.0),
        "gateway_parse_b" => Ok(gateway_parsers(s)?.1),
        "gateway_decode" => gateway_decode(s),
        "gateway_on_message" => gateway_on_message(s),
        "gateway_decode_text" => gateway_decode_text(s),
        "gateway_poll" => gateway_poll(s),
        "gateway_ws_next" => Ok(gateway_ws(s)?.next),
        _ => Err(Miss::Error(format!("the gateway group has no {name}"))),
    }
}

/// `_gateway_parsers`: the two callers of gateway_peek, by address (one per transport path).
fn gateway_parsers(s: &Scan) -> R<(u64, u64)> {
    let r = s.memo("_gateway_parsers", || {
        let fns: Vec<u64> = caller_funcs(s, gateway::gateway_peek(s)?)?.into_iter().collect();
        let [a, b] = fns[..] else { miss!("gateway_parse: expected 2 callers of gateway_peek, found {}", fns.len()) };
        for f in [a, b] {
            if !has(&s.disasm(f, f + 0x40)?, "call", |_| true) { miss!("gateway_parse: {f:#x} does not look like a parser"); }
        }
        Ok((a, b))
    })?;
    Ok(*r)
}

/// `sym_gateway_decode`: the one function that calls both parsers.
fn gateway_decode(s: &Scan) -> R<u64> {
    let r = s.memo("sym_gateway_decode", || {
        let (a, b) = gateway_parsers(s)?;
        let both = &caller_funcs(s, a)? & &caller_funcs(s, b)?;
        if both.len() != 1 { miss!("gateway_decode: expected 1 function calling both parsers, found {}", both.len()); }
        Ok(both.into_iter().next().unwrap())
    })?;
    Ok(*r)
}

/// `sym_gateway_on_message`: gateway_decode's caller that takes the inflater's address in the
/// transport (`lea reg, [rdx + 0x3xx]`).
fn gateway_on_message(s: &Scan) -> R<u64> {
    let r = s.memo("sym_gateway_on_message", || {
        let mut fns = Vec::new();
        for f in caller_funcs(s, gateway_decode(s)?)? {
            if has(&s.disasm(f, f + 0x60)?, "lea", |o| rmatch(r"r\w+, \[rdx \+ 0x[0-9a-f]{3}\]$", o).is_some()) { fns.push(f); }
        }
        if fns.len() != 1 { miss!("gateway_on_message: expected 1 caller of gateway_decode using the inflater, found {}", fns.len()); }
        Ok(fns[0])
    })?;
    Ok(*r)
}

/// `sym_gateway_decode_text`: gateway_decode's small caller that stores ptr (r8) and len (r9) as the
/// frame slice.
fn gateway_decode_text(s: &Scan) -> R<u64> {
    let r = s.memo("sym_gateway_decode_text", || {
        let mut out = Vec::new();
        for (b, e) in caller_ranges(s, gateway_decode(s)?)? {
            if e - b > 0x60 { continue; }
            let ins = s.disasm(b, e)?;
            let op = |want: &str| ins.iter().any(|x| x.op_str == want);
            if op("qword ptr [rsp + 0x38], r8") && op("qword ptr [rsp + 0x40], r9") { out.push(b); }
        }
        if out.len() != 1 { miss!("gateway_decode_text: expected 1 text-frame wrapper of gateway_decode, found {}", out.len()); }
        Ok(out[0])
    })?;
    Ok(*r)
}

/// `sym_gateway_poll`: the one caller of gateway_on_message.
fn gateway_poll(s: &Scan) -> R<u64> {
    let r = s.memo("sym_gateway_poll", || {
        let fns = caller_funcs(s, gateway_on_message(s)?)?;
        if fns.len() != 1 { miss!("gateway_poll: expected 1 caller of gateway_on_message, found {}", fns.len()); }
        Ok(fns.into_iter().next().unwrap())
    })?;
    Ok(*r)
}

/// The gateway websocket's Stream::poll_next, and the tag of its Ready(Message) result (the field
/// ws_message_tag).
struct GatewayWs { next: u64, #[allow(dead_code)] message_tag: u64 }

/// A decimal or 0x number as capstone prints immediates (`5`, `0x1f`).
fn int0(t: &str) -> Option<u64> {
    match t.strip_prefix("0x") { Some(h) => u64::from_str_radix(h, 16).ok(), None => t.parse().ok() }
}

/// `_gateway_ws`: the one call in gateway_poll whose result tag is compared with -2 (Pending) and
/// then dispatched through a jump table on tag - N; the Message kind is the case whose code goes on
/// to gateway_decode_text.
///
/// Python reads the number of kinds as decimal only (`ecx, (\d+)`), which capstone prints up to 9:
/// here `0xa`..`0xc` count too, as its own limit of 12 means.
fn gateway_ws(s: &Scan) -> R<Arc<GatewayWs>> {
    s.memo("_gateway_ws", || {
        let decode_text = gateway_decode_text(s)?;
        let (b, e) = s.func_of(gateway_poll(s)?)?;
        let ins = s.disasm(b, e)?;
        // called function -> (N, how many kinds, the cases reaching decode_text)
        let mut out: BTreeMap<u64, (u64, u64, Vec<u64>)> = BTreeMap::new();
        for (k, call) in ins.iter().enumerate() {
            if call.mnemonic != "call" || !call.op_str.starts_with("0x") { continue; }
            let after = |from: usize, to: usize| &ins[(k + from).min(ins.len())..(k + to).min(ins.len())];
            let Some(reg) = after(1, 5).iter().find(|x| x.mnemonic == "cmp" && x.op_str.ends_with(", -2"))
                .map(|x| x.op_str.split(',').next().unwrap()) else { continue };
            if reg.contains(' ') { continue; }   // a comparison in memory
            let body = after(1, 60);
            for j in 0..body.len().saturating_sub(3) {
                let w = &body[j..];
                if !(w[0].mnemonic == "mov" && w[0].op_str == format!("rax, {reg}") && w[1].mnemonic == "sub" && w[2].mnemonic == "mov") { continue; }
                let number = |x: &Ins, pat: &str| rmatch(pat, &x.op_str).and_then(|m| int0(&m[1]));
                let (Some(base), Some(kinds)) = (number(&w[1], r"rax, (0x[0-9a-f]+)$"), number(&w[2], r"ecx, (0x[0-9a-f]+|\d+)$")) else { continue };
                if !(0x10..=0x40).contains(&base) || !(5..=12).contains(&kinds) { continue; }
                let Some(table) = body[j + 3..body.len().min(j + 8)].iter().find(|x| x.mnemonic == "lea" && x.op_str.contains("rip")).and_then(rip_target) else { continue };
                let mut msg = Vec::new();
                for case in 0..kinds {
                    let Some(entry) = table.checked_add(4 * case).and_then(|at| s.img.bytes(at, 4)) else {
                        miss!("gateway_ws_next: the jump table at {table:#x} is not in the image")
                    };
                    let at = table.wrapping_add_signed(i32::from_le_bytes(entry.try_into().unwrap()) as i64);
                    if at >= e { continue; }   // no code of gateway_poll's
                    // The case's own code: up to its first direct jmp or ret (a case that only
                    // jumps elsewhere is a shared tail, not the Message case).
                    let code = s.disasm(at, e.min(at + 0x400))?;
                    let own = code.iter().position(|x| x.mnemonic == "ret" || (x.mnemonic == "jmp" && x.op_str.starts_with("0x"))).unwrap_or(code.len());
                    if calls_in(&code[..own]).any(|t| t == decode_text) { msg.push(case); }
                }
                out.insert(parse_int(&call.op_str).unwrap() as u64, (base, kinds, msg));
                break;
            }
        }
        if out.len() != 1 { miss!("gateway_ws_next: expected 1 websocket poll_next in gateway_poll, found {}", out.len()); }
        let (next, (base, kinds, msg)) = out.into_iter().next().unwrap();
        if msg.len() != 1 {
            miss!("gateway_ws_next: expected 1 Message case (code reaching gateway_decode_text) of the {kinds} at tag - {base:#x}, found {msg:?}");
        }
        Ok(GatewayWs { next, message_tag: base + msg[0] })
    })
}

// ---------------------------------------------------------------- text paint

fn text_symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "text_paint" => text_paint(s),
        "wrapped_line_paint" => line_paint_wrapper(s, "2"),
        "shaped_line_paint" => line_paint_wrapper(s, "0x21"),
        "shaped_line_paint_runs" => shaped_line_paint_runs(s),
        "rich_text_glyph_runs" => rich_text_glyph_runs(s),
        _ => Err(Miss::Error(format!("the text group has no {name}"))),
    }
}

/// phxpatch's GPUI_TEXT_RS.
const GPUI_TEXT_RS: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/vendor/gpui-pre/src\\elements\\text.rs";

/// `sym_text_paint`: gpui's TextLayout::paint, the one function with panic Locations in
/// elements/text.rs that steps over 0x38-byte lines and 0x5c-byte decoration runs.
fn text_paint(s: &Scan) -> R<u64> {
    let r = s.memo("sym_text_paint", || {
        let mut hits = Vec::new();
        for f in s.location_funcs_any(GPUI_TEXT_RS) {
            let body = s.lx_body(f, None)?;
            if has(&body, "imul", |o| o.ends_with("0x38")) && has(&body, "imul", |o| o.ends_with("0x5c")) { hits.push(f); }
        }
        if hits.len() != 1 {
            miss!("text_paint: expected 1 text.rs function with the line/run strides (0x38/0x5c), found {}", hex_list(&hits));
        }
        Ok(hits[0])
    })?;
    Ok(*r)
}

/// Python's `[hex(h) for h in hits]`.
fn hex_list(hits: &[u64]) -> String { format!("[{}]", hits.iter().map(|h| format!("'{h:#x}'")).collect::<Vec<_>>().join(", ")) }

/// `_small_caller_caps(img, func)`: the N of each `cmp rcx, N` in the functions of at most 0x400 bytes
/// calling `func` (sites outside any function are skipped).
fn small_caller_caps(s: &Scan, func: u64) -> R<BTreeSet<String>> {
    let mut caps = BTreeSet::new();
    for (b, e) in s.call_sites(func).into_iter().filter_map(|c| s.lx_fn(c)).collect::<BTreeSet<_>>() {
        if e - b > 0x400 { continue; }
        caps.extend(s.disasm(b, e)?.iter().filter(|x| x.mnemonic == "cmp").filter_map(|x| x.op_str.strip_prefix("rcx, ")).map(str::to_string));
    }
    Ok(caps)
}

/// `_paint_line`: gpui's paint_line, text_paint's one callee that WrappedLine::paint (`cmp rcx, 2`)
/// and ShapedLine::paint (`cmp rcx, 0x21`) call too, with at most 16 callers.
fn paint_line(s: &Scan) -> R<u64> {
    let r = s.memo("_paint_line", || {
        let callees: BTreeSet<u64> = calls_in(&s.lx_body(text_paint(s)?, None)?).collect();
        let mut hits = Vec::new();
        for f in callees {
            if s.lx_fn(f).map(|x| x.0) != Some(f) || s.call_sites(f).len() > 16 { continue; }
            let caps = small_caller_caps(s, f)?;
            if caps.contains("2") && caps.contains("0x21") { hits.push(f); }
        }
        if hits.len() != 1 {
            miss!("paint_line: expected 1 callee of text_paint that the line wrappers (cmp rcx, 2 / 0x21) call, found {}", hex_list(&hits));
        }
        Ok(hits[0])
    })?;
    Ok(*r)
}

/// `_line_paint_wrapper(img, cap)`: paint_line's small caller that compares a SmallVec's capacity
/// with `cap`: 2 for WrappedLine::paint, 0x21 for ShapedLine::paint.
fn line_paint_wrapper(s: &Scan, cap: &str) -> R<u64> {
    let mut hits = BTreeSet::new();
    for (b, e) in caller_ranges(s, paint_line(s)?)? {
        if e - b <= 0x400 && has(&s.disasm(b, e)?, "cmp", |o| o.strip_prefix("rcx, ") == Some(cap)) { hits.insert(b); }
    }
    one(hits, &format!("line paint wrapper (cmp rcx, {cap})"))
}

/// `sym_shaped_line_paint_runs`: paint_line's small caller that reads no SmallVec capacity and takes
/// its runs from the stack (entry rsp + 0x40).
fn shaped_line_paint_runs(s: &Scan) -> R<u64> {
    let r = s.memo("sym_shaped_line_paint_runs", || {
        let mut hits = BTreeSet::new();
        for (b, e) in caller_ranges(s, paint_line(s)?)? {
            if e - b > 0x200 { continue; }
            let body = s.disasm(b, e)?;
            if !has(&body, "cmp", |o| o.starts_with("rcx, ")) && has(&body, "movups", |o| o == "xmm0, xmmword ptr [rsp + 0xe8]") { hits.insert(b); }
        }
        one(hits, "shaped_line_paint_runs")
    })?;
    Ok(*r)
}

/// `sym_rich_text_glyph_runs`: mana rich_text's span painter, shaped_line_paint_runs' caller that
/// reads the span's text at self + 0x28.
fn rich_text_glyph_runs(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for (b, e) in caller_ranges(s, shaped_line_paint_runs(s)?)? {
        if has(&s.disasm(b, e)?, "add", |o| o == "rcx, 0x28") { hits.insert(b); }
    }
    if hits.len() != 1 { miss!("rich_text_glyph_runs: expected 1 span painter calling shaped_line_paint_runs, found {}", hits.len()); }
    Ok(hits.into_iter().next().unwrap())
}

// ---------------------------------------------------------------- outgoing frames and REST

fn net_symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        // mov rax, rcx; mov [rcx+8], r8; mov [rcx+0x10], r9; and/mov qword [rcx+0x18], 0
        "bytes_static_clone" => net::static_clone(s, b"\x48\x89\xc8\x4c\x89\x41\x08\x4c\x89\x49\x10",
            [b"\x48\x83\x61\x18\x00", b"\x48\xc7\x41\x18\x00\x00\x00\x00"]),
        "rest_request" => rest_request(s),
        _ => Err(Miss::Error(format!("the net group has no {name}"))),
    }
}

/// `sym_rest_request`: the stack-pinning shim (`mov eax, size; call __chkstk; ..; mov byte [rax +
/// state], 0`, under 0x80 bytes) that is the one caller of the function boxing the request future.
fn rest_request(s: &Scan) -> R<u64> {
    let fut = net::rest_future(s)?;
    let Some(state) = fut.size.checked_sub(8).and_then(|n| u32::try_from(n).ok()) else { miss!("rest_request: a future of {:#x} bytes", fut.size) };
    let store = [&b"\xc6\x80"[..], &state.to_le_bytes(), b"\x00"].concat();
    let mut boxers = BTreeSet::new();
    for x in s.refs(fut.vtable) { boxers.insert(s.func_of(x)?.0); }
    let mut hits = BTreeSet::new();
    for boxer in boxers {
        for f in net::callers(s, boxer) {
            let (b, e) = s.func_of(f)?;
            if e - b >= 0x80 { continue; }
            let code = s.img.read(b, e - b);
            if code.first() == Some(&0xB8) && code.get(5) == Some(&0xE8) && code.windows(store.len()).any(|w| w == store) { hits.insert(b); }
        }
    }
    one(hits, "rest_request")
}

#[cfg(test)]
mod tests {
    #[test]
    fn capstone_numbers_read_as_they_print() {
        let n = super::int0;
        assert_eq!((n("7"), n("9"), n("0xa"), n("0x18"), n("rax"), n("")), (Some(7), Some(9), Some(10), Some(0x18), None, None));
    }
}
