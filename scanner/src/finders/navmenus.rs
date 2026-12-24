//! The user, channel and group DM menus on Linux (runtime/ui/nav_menus.cpp): no Python finder,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101686 and
//! 2.0.101989, which build these menus as Windows 2.0.101989 does, in the SysV ABI:
//!   - menu_channel_build(out, channel, ...) and menu_gdm_build(out, channel, ...): the one function
//!     of channel_menu.rs referring to "Collapse All Categories", and of group_dm.rs to "Leave Group".
//!     Both push their items inline (`if len == cap { grow_one(&vec) }`, then `imul rdi, len, size`
//!     and a memcpy) and hand the list to one finisher;
//!   - menu_items_grow: that RawVec::grow_one(&vec), `push rax; mov rsi, [rdi]; mov edx, 1;
//!     mov ecx, align; mov r8d, size; call finish_grow`, the same one (and size) in both builders;
//!   - menu_finish(out, &Vec): what both builders call with the list moved into a temporary
//!     (`movups xmm0, [rsp + V]; movaps [rsi], xmm0`, V the list they push to), past a `jmp` thunk;
//!   - menu_item_new_inner(out, &label, flag, flag, capture): the channel builder's item
//!     constructor whose click closure captures the fifth argument (`mov r, r8` ... Rc::new(u64):
//!     an 0x18-byte RcBox, the value at +0x10), writing the item as `[out] = 2`, the closure at
//!     +0x10/+0x18 and its template (size - 0x30 bytes) copied to +0x20. Phoenix has a
//!     copy per closure type, identical but for the vtable (Cinder replaces the click): all must be
//!     the same code, and the first is taken;
//!   - the user menu, built kind by kind (field menu_user_by_kind = 1): menu_user_kind_build, the
//!     one function of user_menu/builders.rs referring to "Mark As Read"; the item list builder it
//!     calls and that calls it back; menu_user_build(out, user, Option<GuildId> as (tag, id), ...),
//!     the list builder's other caller; menu_user_collect(out, &Vec), the call taking the list
//!     right after it is built (`lea rsi, [rsp + D]; call collect`), which the two other loops
//!     below call too (2.0.101989's per-kind builder also collects its submenus with it).
//!     2.0.101686 inlines the list builder into menu_user_build, which then is the third function
//!     looping over the kinds;
//!   - menu_user_build_members and menu_user_build_guild(out, user, guild, ...): the per-kind
//!     builder's two other callers, which loop over the kinds and collect themselves: the members
//!     page's (its caller refers to "guild settings members"), and the server one, which builds
//!     Some(guild) from its third argument (`mov R, rdx` ... `mov [rsp + X], 1;
//!     mov [rsp + X + 8], R`).
//!   - menu_profile_actions_build(out Vec<item>, user, Option<GuildId> as (tag, id), ...): the
//!     profile's "..." menu, the one function of user_menu.rs referring to "full_profile_overflow",
//!     with one caller, pushing with menu_items_grow (it returns its list; nothing finishes it inside).
//!   - the server menu, built as Windows builds it (0x4b0-byte records, clicks by the record's id):
//!     menu_guild_build(out, cx, guild, ...), the one function of channel-list-view's guild_menu.rs
//!     referring to "Leave Server", pushing its records inline with menu_guild_items_grow (a
//!     grow_one as above) and handing the list to menu_guild_finish(out, &Vec) as the channel
//!     builder does (the "Move to" submenu's builder, called later, finishes with it too);
//!     menu_guild_item_new(out, id, len, &label), the one record constructor the builder calls
//!     (`[out] = -1`, the label's three words from its fourth argument to +0x1b8, the id's
//!     SmolStr to +0x1a0: where the runtime reads them back), its wrappers (submenu and toggle
//!     records, which call it) left out; menu_guild_click(cx, ..., id, len, ...), the one function
//!     referring to both "move-to-folder-" and "guild-notify-", the id in r8/r9 (fifth and sixth).
//!   - menu_search_result_build(out Vec<item>, &message, ...): a search result's menu, the one
//!     function of discord-desktop-search's nav/menus/message_search.rs referring to "Search with
//!     Google", with one caller. It reads the message's id at +0x1e8 and its channel's at +0x1f0
//!     off its second argument (where the runtime reads them), pushes items of the user/channel
//!     menus' size (with a grow_one of its own) and returns them joined into one list in `out`.
//!   - the role menu (right-click on a role in a profile): menu_role_item(out, role id), the one
//!     function referring to the "Copy Role ID" label kept right before "COPY_ID_ROLE" whose one
//!     caller opens a menu with the item: that caller allocates one item of the user/channel menus'
//!     size, moves the item there, writes the Vec {1, ptr, 1} where the item was made and calls
//!     menu_role_open(cx, &_, &Vec, &_, x, y) next. Windows' (cx, view, x, y, &Vec) in the SysV
//!     ABI: the floats go in xmm0/xmm1 and the Vec is the third integer argument (rdx).
//!   - context_menu_open(&workspace handle, SmolStr* key, Vec* items, App*, f32 x, f32 y): the hook of
//!     the workspace table (modal.rs) that menu_role_open calls with the role's menu. Plugins' own
//!     menus open with it.
//!   - the emoji picker's menu, a builder chain as on Windows (runtime/ui/nav_menus.cpp
//!     append_chain), in the SysV ABI: menu_emoji_build(out menu, &_, &emoji, ...), the one function
//!     referring to "Copy Emoji Image Link", "Favorite Emoji" and
//!     "EXPRESSION_PICKER_ACTIONS_MENU_LABEL". It makes each item as
//!         item_new(&item, id, len, &label); [rdx] = {5, icon}; icon(&tmp, &item, rdx);
//!         wrapper(&item, &tmp, capture) (sets the click); push(&next, &menu, &item)
//!     menu_chain_item_new is the constructor most of those use (`push rbx; mov rbx, rdi; add rdi,
//!     slot`, slot 0x30 or 0x38, `mov byte ptr [rbx + 0x18], 2`), menu_chain_icon and
//!     menu_chain_push the ones all use (the push copies slot + 0xb0-byte items and the 0xb0-byte
//!     menu); menu_chain_set_click(out, slot, rc, vtable) the one function the wrappers reach
//!     (directly or one call down) with a vtable in rcx, checking `cmp byte ptr [rsi], 0x1a` first;
//!     menu_chain_alloc the allocator the functions calling it make their RcBox with
//!     (`mov edi, size; mov esi, 8; call`): Phoenix's __rust_alloc(size, align), which returns null
//!     when out of memory. Linux has no rc_alloc (align, size) that aborts instead.
//!   - the same menu as a list of the server menu's records, what the picker shows since 2.0.101989:
//!     menu_emoji_records_build(out Vec, &emoji, has image link), the other function with the labels
//!     and the record ids "favorite" and "copy-image-link", pushing with menu_guild_items_grow and
//!     making records with menu_guild_item_new, the emoji's id an Option<String> at +0x18 and the
//!     sticker flag at +0x60; menu_emoji_records_click and .._click_2(&state, &SmolStr id, &mut App),
//!     the two functions comparing an id with those (one for each place the menu opens from).
//! Every step must give exactly one answer, or the finder misses.
use super::util::{one, parse_int, rmatch, Fields, Miss, Scan, DESKTOP, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// The channel/group DM part and the user part, each found (or missed) on its own.
pub struct NavMenus {
    chan: R<Chan>,
    user: R<User>,
    profile: R<u64>,
    guild: R<Guild>,
    search: R<u64>,
    role: R<Role>,
    emoji: R<Emoji>,
    records: R<EmojiRecords>,
}

#[derive(Clone)]
pub struct EmojiRecords {
    build: u64,
    clicks: [u64; 2],
}

#[derive(Clone)]
pub struct Emoji {
    build: u64,
    item_new: u64,
    icon: u64,
    set_click: u64,
    push: u64,
    alloc: u64,
}

#[derive(Clone)]
pub struct Role {
    item: u64,
    open: u64,
}

#[derive(Clone)]
pub struct Guild {
    build: u64,
    items_grow: u64,
    finish: u64,
    item_new: u64,
    click: u64,
}

#[derive(Clone)]
pub struct Chan {
    channel_build: u64,
    gdm_build: u64,
    items_grow: u64,
    finish: u64,
    item_new_inner: u64,
}

#[derive(Clone)]
pub struct User {
    kind: u64,
    build: u64,
    collect: u64,
    members: R<u64>,
    guild: R<u64>,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let m = find(s)?;
    let (chan, user) = (|| m.chan.clone(), || m.user.clone());
    Ok(match name {
        "menu_channel_build" => chan()?.channel_build,
        "menu_gdm_build" => chan()?.gdm_build,
        "menu_items_grow" => chan()?.items_grow,
        "menu_finish" => chan()?.finish,
        "menu_item_new_inner" => chan()?.item_new_inner,
        "menu_user_kind_build" => user()?.kind,
        "menu_user_build" => user()?.build,
        "menu_user_collect" => user()?.collect,
        "menu_user_build_members" => user()?.members?,
        "menu_user_build_guild" => user()?.guild?,
        "menu_profile_actions_build" => m.profile.clone()?,
        "menu_guild_build" => m.guild.clone()?.build,
        "menu_guild_items_grow" => m.guild.clone()?.items_grow,
        "menu_guild_finish" => m.guild.clone()?.finish,
        "menu_guild_item_new" => m.guild.clone()?.item_new,
        "menu_guild_click" => m.guild.clone()?.click,
        "menu_search_result_build" => m.search.clone()?,
        "menu_role_item" => m.role.clone()?.item,
        "menu_role_open" => m.role.clone()?.open,
        "context_menu_open" => context_menu(s, m.role.clone()?.open)?,
        "menu_emoji_build" => m.emoji.clone()?.build,
        "menu_chain_item_new" => m.emoji.clone()?.item_new,
        "menu_chain_icon" => m.emoji.clone()?.icon,
        "menu_chain_set_click" => m.emoji.clone()?.set_click,
        "menu_chain_push" => m.emoji.clone()?.push,
        "menu_chain_alloc" => m.emoji.clone()?.alloc,
        "menu_emoji_records_build" => m.records.clone()?.build,
        "menu_emoji_records_click" => m.records.clone()?.clicks[0],
        "menu_emoji_records_click_2" => m.records.clone()?.clicks[1],
        _ => return Err(Miss::Error(format!("nav menus have no {name}"))),
    })
}

/// menu_user_by_kind: 1, the user menu built kind by kind (the runtime then needs
/// menu_user_kind_build), where the user menu was found so.
pub fn fields(s: &Scan) -> R<Fields> {
    let m = find(s)?;
    m.user.clone()?;
    Ok(vec![("menu_user_by_kind".to_string(), 1)])
}

fn find(s: &Scan) -> R<Arc<NavMenus>> { s.memo("_lx_nav_menus", || search(s)) }

fn body(s: &Scan, f: u64) -> R<Arc<Vec<Ins>>> {
    s.memo(&format!("_lx_nav_body/{f}"), || { let (b, e) = s.func_of(f)?; s.disasm(b, e) })
}

/// The one function of `path` (a desktop crate's source file) referring to `text`.
fn builder(s: &Scan, krate_path: &str, text: &str, what: &str) -> R<u64> {
    let here = s.location_funcs_any(&format!("{DESKTOP}{krate_path}"));
    one(s.string_funcs(text).into_iter().filter(|f| here.contains(f)), what)
}

fn call_target(x: &Ins) -> Option<u64> {
    (x.mnemonic == "call" && x.op_str.starts_with("0x")).then(|| parse_int(&x.op_str).map(|v| v as u64)).flatten()
}

/// Direct call targets in f.
fn callees(s: &Scan, f: u64) -> R<BTreeSet<u64>> { Ok(body(s, f)?.iter().filter_map(call_target).collect()) }

/// The element size of a RawVec::grow_one at `g`, if it is one: `push rax; mov rsi, qword ptr
/// [rdi]; mov edx, 1; mov ecx, <align>; mov r8d, <size>; call ...`.
fn grow_size(s: &Scan, g: u64) -> Option<u64> {
    let (b, e) = s.lx_fn(g)?;
    if b != g || e - b > 0x60 { return None; }
    let ins = s.disasm(b, (b + 0x20).min(e)).ok()?;
    let ops: Vec<(&str, &str)> = ins.iter().take(6).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    if ops.len() < 6 || ops[0] != ("push", "rax") || ops[1] != ("mov", "rsi, qword ptr [rdi]") || ops[2] != ("mov", "edx, 1")
        || ops[3].0 != "mov" || !ops[3].1.starts_with("ecx, ") || ops[4].0 != "mov" || !ops[4].1.starts_with("r8d, ")
        || ops[5].0 != "call" {
        return None;
    }
    parse_int(&ops[4].1[5..]).map(|v| v as u64)
}

/// The inline pushes in f: (grow_one, element size, the rsp slot of the Vec) for each `lea rdi,
/// [rsp + V]; call grow_one` followed (before another call) by `imul rdi, r, size` of its size.
fn pushes(s: &Scan, f: u64) -> R<Vec<(u64, u64, Option<i64>)>> {
    let ins = body(s, f)?;
    let mut out = Vec::new();
    for (i, x) in ins.iter().enumerate() {
        let Some(g) = call_target(x) else { continue };
        for y in ins[i + 1..(i + 6).min(ins.len())].iter() {
            if y.mnemonic == "call" { break; }
            let Some(m) = rmatch(r"rdi, r\w+, (0x[0-9a-f]+)$", &y.op_str) else { continue };
            if y.mnemonic != "imul" { continue; }
            let size = parse_int(&m[1]).unwrap() as u64;
            if (0x100..=0x800).contains(&size) && grow_size(s, g) == Some(size) {
                let v = (i > 0).then(|| rmatch(r"rdi, \[rsp \+ (0x[0-9a-f]+|[0-9])\]$", &ins[i - 1].op_str)
                    .filter(|_| ins[i - 1].mnemonic == "lea").map(|m| parse_int(&m[1]).unwrap())).flatten();
                out.push((g, size, v));
            }
            break;
        }
    }
    Ok(out)
}

/// f, or where a `jmp` thunk at f goes.
fn thunk_target(s: &Scan, f: u64) -> u64 {
    match s.disasm(f, f + 8).ok().and_then(|v| v.into_iter().next()) {
        Some(x) if x.mnemonic == "jmp" && x.op_str.starts_with("0x") => parse_int(&x.op_str).unwrap() as u64,
        _ => f,
    }
}

/// What f hands one of `vecs` (rsp slots) to, moved into a temporary as the second argument:
/// `movups xmm0, xmmword ptr [rsp + V]; movaps xmmword ptr [rsi], xmm0` with `mov qword ptr [rsi +
/// 0x10], r` just before, then the next call (thunks followed).
fn vec_moves(s: &Scan, f: u64, vecs: &BTreeSet<i64>) -> R<BTreeSet<u64>> {
    let ins = body(s, f)?;
    let mut out = BTreeSet::new();
    for i in 2..ins.len() {
        if ins[i].mnemonic != "movaps" || ins[i].op_str != "xmmword ptr [rsi], xmm0" || ins[i - 1].mnemonic != "movups" { continue; }
        let Some(m) = rmatch(r"xmm0, xmmword ptr \[rsp \+ (0x[0-9a-f]+|[0-9])\]$", &ins[i - 1].op_str) else { continue };
        if !vecs.contains(&parse_int(&m[1]).unwrap()) { continue; }
        if !ins[i.saturating_sub(4)..i - 1].iter().any(|y| y.mnemonic == "mov" && rmatch(r"qword ptr \[rsi \+ 0x10\], r\w+$", &y.op_str).is_some()) { continue; }
        for y in &ins[i + 1..(i + 9).min(ins.len())] {
            if y.mnemonic == "call" {
                if let Some(t) = call_target(y) { out.insert(thunk_target(s, t)); }
                break;
            }
        }
    }
    Ok(out)
}

/// Whether g is Rc::new(u64): an 0x18-byte allocation storing its argument at +0x10.
fn rc_u64_new(s: &Scan, g: u64) -> bool {
    let Some((b, e)) = s.lx_fn(g) else { return false };
    if b != g || e - b > 0x60 { return false; }
    let Ok(ins) = s.disasm(b, e) else { return false };
    let arg = ins.iter().take(3).find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"(r\w+), rdi$", &x.op_str).map(|m| m[1].to_string())).flatten());
    let Some(arg) = arg else { return false };
    ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == "edi, 0x18")
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("qword ptr [rax + 0x10], {arg}"))
        && ins.iter().any(|x| x.mnemonic == "mov" && rmatch(r"qword ptr \[rax \+ 8\], r\w+$", &x.op_str).is_some())
}

/// The item constructor shape at t for `size`-byte items, capturing its fifth argument (r8) with
/// Rc::new(u64): returns its instructions with addresses and targets dropped, to compare copies.
fn u64_ctor(s: &Scan, t: u64, size: u64) -> Option<Vec<(String, String)>> {
    let (b, e) = s.lx_fn(t)?;
    if b != t || e - b > 0x100 { return None; }
    let ins = s.disasm(b, e).ok()?;
    let has = |mn: &str, pat: &str| ins.iter().any(|x| x.mnemonic == mn && rmatch(pat, &x.op_str).is_some());
    let body = format!("edx, {:#x}$", size - 0x30);
    if !(has("mov", &body) && has("lea", r"rdi, \[r\w+ \+ 0x20\]$") && has("mov", r"qword ptr \[r\w+ \+ 0x10\], r\w+$")
        && has("mov", r"qword ptr \[r\w+\], 2$")) { return None; }
    let vt = ins.windows(2).any(|w| w[0].mnemonic == "lea" && w[0].op_str.starts_with("rax, [rip")
        && w[1].mnemonic == "mov" && rmatch(r"qword ptr \[r\w+ \+ 0x18\], rax$", &w[1].op_str).is_some());
    if !vt { return None; }
    // the capture: `mov R, r8` before anything writes r8, then `mov rdi, R; call Rc::new(u64)`
    let r = ins.iter().take(8).find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"(r\w+), r8$", &x.op_str).map(|m| m[1].to_string())).flatten())?;
    let rc = ins.windows(2).any(|w| w[0].mnemonic == "mov" && w[0].op_str == format!("rdi, {r}")
        && call_target(&w[1]).is_some_and(|g| rc_u64_new(s, g)));
    if !rc { return None; }
    Some(ins.iter().map(|x| {
        let op = if (x.mnemonic == "call" || x.mnemonic.starts_with('j')) && x.op_str.starts_with("0x") {
            "<target>".to_string()
        } else { super::util::tre(r"\[rip [+-] 0x[0-9a-f]+\]").replace_all(&x.op_str, "[rip]").into_owned() };
        (x.mnemonic.clone(), op)
    }).collect())
}

fn search(s: &Scan) -> R<NavMenus> {
    let chan = chan_menus(s);
    let profile = profile_actions(s, &chan);
    let search = search_result(s, &chan);
    let role = role_menu(s, &chan);
    let guild = guild_menu(s);
    let records = emoji_records(s, &guild);
    Ok(NavMenus { chan, user: user_menu(s), profile, guild, search, role, emoji: emoji_menu(s), records })
}

fn emoji_records(s: &Scan, guild: &R<Guild>) -> R<EmojiRecords> {
    let g = guild.clone().map_err(|_| Miss::Error("menu_emoji_records_build: menu_guild_items_grow not known".into()))?;
    let size = grow_size(s, g.items_grow).ok_or_else(|| Miss::Error("menu_emoji_records_build: no record size".into()))?;
    let labels = &s.string_funcs("Copy Emoji Image Link") & &s.string_funcs("Favorite Emoji");
    let mut found = BTreeSet::new();
    for f in labels {
        let p = pushes(s, f)?;
        if p.is_empty() || p.iter().any(|x| x.0 != g.items_grow || x.1 != size) || !callees(s, f)?.contains(&g.item_new) { continue; }
        if emoji_argument(body(s, f)?.as_slice()) { found.insert(f); }
    }
    let build = one(found, "menu_emoji_records_build (the emoji menu made of the server menu's records)")?;
    // movabs r, "copy-ima"
    let mut clicks = Vec::new();
    for f in s.lx_scan(r"[\x48\x49][\xb8-\xbf]copy-ima", Some(0x800), None).into_keys() {
        if emoji_click(body(s, f)?.as_slice()) { clicks.push(f); }
    }
    match clicks[..] {
        [a, b] => Ok(EmojiRecords { build, clicks: [a, b] }),
        _ => miss!("menu_emoji_records_click: {} functions run a click of the emoji menu, not 2", clicks.len()),
    }
}

/// Whether the builder keeps its second argument first thing and reads the emoji off it: the sticker
/// flag, a byte at +0x60, and the id, an Option<String> at +0x18.
fn emoji_argument(ins: &[Ins]) -> bool {
    let Some(r) = ins.iter().take(16).find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"^(r\w+), rsi$", &x.op_str).map(|m| m[1].to_string())).flatten()) else { return false };
    ins.iter().take(16).any(|x| x.mnemonic == "mov" && x.op_str.ends_with(", byte ptr [rsi + 0x60]"))
        && ins.iter().any(|x| x.mnemonic == "cmp" && matches!(x.op_str.strip_prefix(&format!("qword ptr [{r} + 0x18], ")), Some("-1" | "0xffffffffffffffff")))
}

/// Whether this runs a click of that menu: (&state, &SmolStr id, &mut App), the id's text read before
/// anything else (`mov rdi, rsi; call`), its length in rdx, then compared with the menu's own ids.
fn emoji_click(ins: &[Ins]) -> bool {
    let has = |v: u64| ins.iter().any(|x| x.mnemonic == "movabs" && x.op_str.ends_with(&format!(", {v:#x}")));
    let word = |t: &[u8; 8]| has(u64::from_le_bytes(*t));
    let Some(k) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let args = ins[..k].iter().any(|x| x.mnemonic == "mov" && x.op_str == "rdi, rsi")
        && ins[..k].iter().any(|x| x.mnemonic == "mov" && rmatch(r"^r\w+, rdx$", &x.op_str).is_some());
    args && ins.get(k + 1).is_some_and(|x| x.mnemonic == "cmp" && x.op_str.starts_with("rdx, "))
        && word(b"favorite") && word(b"unfavori") && word(b"copy-ima") && word(b"devmode-")
}

fn emoji_menu(s: &Scan) -> R<Emoji> {
    let mut sets = ["Copy Emoji Image Link", "Favorite Emoji", "EXPRESSION_PICKER_ACTIONS_MENU_LABEL"].map(|t| s.string_funcs(t)).into_iter();
    let first = sets.next().unwrap();
    let build = one(sets.fold(first, |a, b| &a & &b), "menu_emoji_build (the one function with the emoji menu's labels)")?;
    let ins = body(s, build)?;
    // (item_new, icon, wrapper, push) for each item with an icon, all on one item slot.
    let mut seqs = Vec::new();
    for (i, x) in ins.iter().enumerate() {
        if x.mnemonic != "mov" || x.op_str != "qword ptr [rdx], 5" { continue; }
        let a = (i.saturating_sub(7)..i).rev().find(|&k| ins[k].mnemonic == "call");
        let b = (i + 1..(i + 10).min(ins.len())).find(|&k| ins[k].mnemonic == "call");
        let (Some(a), Some(b)) = (a, b) else { continue };
        let rest: Vec<usize> = (b + 1..(b + 40).min(ins.len())).filter(|&k| ins[k].mnemonic == "call").take(2).collect();
        if rest.len() != 2 { continue; }
        let t: Vec<Option<u64>> = [a, b, rest[0], rest[1]].iter().map(|&k| call_target(&ins[k])).collect();
        if t.iter().any(|x| x.is_none()) { continue; }
        let item = reg_slot(&ins, a, "rdi");
        if item.is_none() || reg_slot(&ins, b, "rsi") != item || reg_slot(&ins, rest[1], "rdx") != item { continue; }
        seqs.push((t[0].unwrap(), t[1].unwrap(), t[2].unwrap(), t[3].unwrap()));
    }
    // One item (Copy Emoji ID) comes from another constructor; the icon and push functions are shared.
    let mut count: BTreeMap<u64, usize> = BTreeMap::new();
    for q in &seqs { *count.entry(q.0).or_default() += 1; }
    let top = count.values().copied().max().unwrap_or(0);
    let item_new = one(count.iter().filter(|e| *e.1 == top).map(|e| *e.0), "menu_chain_item_new (the emoji menu's item constructor)")?;
    let shared: BTreeSet<(u64, u64)> = seqs.iter().map(|q| (q.1, q.3)).collect();
    if seqs.len() < 2 || top < 2 || shared.len() != 1 {
        miss!("menu_emoji_build {build:#x}: expected one item_new/icon/push chain, found {} items, {} icon/push pairs", seqs.len(), shared.len());
    }
    let (icon, push) = *shared.iter().next().unwrap();
    // item_new: push rbx; mov rbx, rdi; add rdi, SLOT; call the element constructor; tag 2 at +0x18
    let Some((b, e)) = s.lx_fn(item_new) else { miss!("menu_chain_item_new {item_new:#x}: no function") };
    let head = s.disasm(b, e.min(b + 0x60))?;
    let ops: Vec<(&str, &str)> = head.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    let slot = (ops.len() > 4 && ops[2].0 == "add").then(|| ops[2].1.strip_prefix("rdi, ").and_then(parse_int)).flatten();
    if b != item_new || ops.len() < 4 || ops[..2] != [("push", "rbx"), ("mov", "rbx, rdi")] || ops[3].0 != "call"
        || !matches!(slot, Some(0x30 | 0x38)) || !ops.contains(&("mov", "byte ptr [rbx + 0x18], 2")) {
        miss!("menu_chain_item_new {item_new:#x} is not an item constructor");
    }
    // push: copies the item (slot + 0xb0 bytes) onto the menu's list and moves the 0xb0-byte menu out
    let size = slot.unwrap() as u64 + 0xb0;
    let Some((b, e)) = s.lx_fn(push) else { miss!("menu_chain_push {push:#x}: no function") };
    let ops = s.disasm(b, e)?;
    if b != push || e - b > 0x140 || !ops.iter().any(|x| x.mnemonic == "imul" && x.op_str.ends_with(&format!(", {size:#x}")))
        || !ops.iter().any(|x| x.mnemonic == "mov" && x.op_str == "edx, 0xb0") {
        miss!("menu_chain_push {push:#x} does not push {size:#x}-byte items");
    }
    match s.lx_fn(icon) {
        Some((b, e)) if b == icon && e - b <= 0x200 => {}
        _ => miss!("menu_chain_icon {icon:#x} is not a small function"),
    }
    // set_click(out, slot, rc, vtable): reached from each item's click wrapper (directly or one call
    // down) with the closure's vtable in rcx; it checks for the boxed element (tag 0x1a) first. The
    // functions calling it allocate the RcBox they hand it.
    let mut clicks = BTreeSet::new();
    let mut setters = BTreeSet::new();
    for q in &seqs { set_click_in(s, q.2, 1, &mut clicks, &mut setters)?; }
    let set_click = one(clicks, "menu_chain_set_click (what the emoji menu's click wrappers set the click with)")?;
    let mut allocs = BTreeSet::new();
    for &f in &setters {
        let w = body(s, f)?;
        for k in 2..w.len() {
            if w[k - 1].mnemonic == "mov" && w[k - 1].op_str == "esi, 8" && w[k - 2].mnemonic == "mov" && w[k - 2].op_str.starts_with("edi, ") {
                if let Some(t) = call_target(&w[k]) { allocs.insert(t); }
            }
        }
    }
    let alloc = one(allocs, "menu_chain_alloc (the allocator the emoji menu's click setters make their RcBox with)")?;
    let n = s.lx_ncallers(alloc);
    if n < 10000 { miss!("menu_chain_alloc {alloc:#x}: {n} callers, not the global allocator"); }
    Ok(Emoji { build, item_new, icon, set_click, push, alloc })
}

/// set_click candidates in w (and, `depth` levels down, in what w calls): call targets given a
/// `lea rcx, [rip + ...]` (a vtable) just before, starting with `cmp byte ptr [rsi], 0x1a`; the
/// functions making those calls go in `setters`.
fn set_click_in(s: &Scan, w: u64, depth: u32, clicks: &mut BTreeSet<u64>, setters: &mut BTreeSet<u64>) -> R<()> {
    let Some((b, e)) = s.lx_fn(w) else { return Ok(()) };
    if b != w { return Ok(()); }
    let ins = body(s, w)?;
    for (k, x) in ins.iter().enumerate() {
        let Some(t) = call_target(x) else { continue };
        if ins[k.saturating_sub(4)..k].iter().any(|z| z.mnemonic == "lea" && z.op_str.starts_with("rcx, [rip + ")) {
            let Some((tb, te)) = s.lx_fn(t) else { continue };
            if tb != t { continue; }
            let first = s.disasm(t, te.min(t + 0x60))?;
            if first.iter().take(16).any(|z| z.mnemonic == "cmp" && z.op_str == "byte ptr [rsi], 0x1a") {
                clicks.insert(t);
                setters.insert(w);
            }
        } else if depth > 0 && e - b < 0x400 {
            set_click_in(s, t, depth - 1, clicks, setters)?;
        }
    }
    Ok(())
}

/// Whether x loads a float argument from memory into `xmm`: `movss/movd xmm, dword ptr [...]`.
fn float_load(x: &Ins, xmm: &str) -> bool {
    (x.mnemonic == "movss" || x.mnemonic == "movd") && x.op_str.starts_with(&format!("{xmm}, dword ptr ["))
}

fn role_menu(s: &Scan, chan: &R<Chan>) -> R<Role> {
    let grow = chan.clone().map_err(|_| Miss::Error("menu_role_item: menu_items_grow not known".into()))?.items_grow;
    let size = grow_size(s, grow).ok_or_else(|| Miss::Error("menu_role_item: no item size".into()))?;
    // The label's users ("Copy Role ID" is also a plain string elsewhere, without the key after it).
    let mut users = BTreeSet::new();
    for h in s.strings("Copy Role IDCOPY_ID_ROLE") {
        for r in s.refs(h) {
            if let Some((b, _)) = s.lx_fn(r) { users.insert(b); }
        }
    }
    let mut found = BTreeSet::new();
    for item in users {
        let sites = s.call_sites(item);
        if sites.len() != 1 { continue; }
        let Some((cb, _)) = s.lx_fn(sites[0]) else { continue };
        let ins = body(s, cb)?;
        let Some(k) = ins.iter().position(|x| x.address == sites[0]) else { continue };
        // the item made in a stack slot (rdi), into one allocated item of the menus' size
        let Some(slot) = reg_slot(&ins, k, "rdi") else { continue };
        let alloc = ins[k.saturating_sub(12)..k].windows(3).any(|w| w[0].mnemonic == "mov" && w[0].op_str == format!("edi, {size:#x}")
            && w[1].mnemonic == "mov" && w[1].op_str == "esi, 8" && w[2].mnemonic == "call");
        if !alloc { continue; }
        // the next call given two floats (xmm0, xmm1) since the call before it: the opener, its third
        // argument the Vec, in the item's slot, after the item's bytes are copied out
        let mut prev = k;
        for j in k + 1..(k + 40).min(ins.len()) {
            if ins[j].mnemonic != "call" { continue; }
            let win = &ins[prev + 1..j];
            prev = j;
            if !(win.iter().any(|x| float_load(x, "xmm0")) && win.iter().any(|x| float_load(x, "xmm1"))) { continue; }
            let copied = ins[k + 1..j].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("edx, {size:#x}"));
            if let (Some(open), true, true) = (call_target(&ins[j]), copied, reg_slot(&ins, j, "rdx") == Some(slot)) {
                found.insert((item, open));
            }
            break;
        }
    }
    let (item, open) = one(found, "menu_role_item (the role item whose one caller opens it as a menu)")?;
    // The opener keeps its third argument and both floats first thing.
    let head = body(s, open)?;
    let early = |p: &str| head.iter().take(16).any(|x| rmatch(p, &format!("{} {}", x.mnemonic, x.op_str)).is_some());
    if !(early(r"^mov r\w+, rdx$") && early(r"^movss dword ptr \[rsp \+ \w+\], xmm0$") && early(r"^movss dword ptr \[rsp \+ \w+\], xmm1$")) {
        miss!("menu_role_open {open:#x} does not take the Vec in rdx and the position in xmm0/xmm1");
    }
    Ok(Role { item, open })
}

/// The hook menu_role_open calls: it asks for the workspace hook table and keeps the function of one
/// slot, which it then calls with its own arguments moved on.
fn context_menu(s: &Scan, open: u64) -> R<u64> {
    let table = super::modal::find(s)?;
    let Some(slot) = opener_slot(&body(s, open)?, table.table) else {
        miss!("context_menu_open: menu_role_open {open:#x} does not hand its menu to the hook table as known")
    };
    match table.hooks.get(&slot) {
        Some(&f) if s.lx_fn(f).is_some_and(|(b, _)| b == f) => Ok(f),
        _ => miss!("context_menu_open: slot {slot:#x} of the workspace hook table has no such function"),
    }
}

/// The slot menu_role_open(ws, &key, &Vec, &&mut App, x, y) calls: `rdi = App; call table; f = [rax + slot]; ..; f(ws, key in the
/// stack, Vec in the stack, App, x, y)`.
fn opener_slot(ins: &[Ins], table: u64) -> Option<u64> {
    let get = ins.iter().position(|x| call_target(x) == Some(table))?;
    let arg = |k: usize, reg: &str| ins[..k].iter().rev().take(16)
        .find_map(|x| x.op_str.strip_prefix(&format!("{reg}, ")).filter(|_| matches!(x.mnemonic.as_str(), "mov" | "lea")).map(str::to_string));
    let kept = |from: &str| ins[..get].iter().find_map(|x| rmatch(&format!(r"(r\w+), {from}$"), &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()));
    let (f, slot, at) = ins.iter().enumerate().skip(get + 1).take(6).find_map(|(i, x)| {
        let m = rmatch(r"(r\w+), qword ptr \[rax \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "mov")?;
        Some((m[1].to_string(), parse_int(&m[2])? as u64, i))
    })?;
    let call = ins.iter().enumerate().skip(at).find(|(_, x)| x.mnemonic == "call" && x.op_str == f)?.0;
    let near = &ins[call.saturating_sub(12)..call];
    let stack = |v: Option<String>| v.is_some_and(|v| v.starts_with("[rsp"));
    // the workspace's handle, and the two floats, are its own
    if arg(call, "rdi")? != kept("rdi")? || !stack(arg(call, "rsi")) || !near.iter().any(|x| float_load(x, "xmm0")) || !near.iter().any(|x| float_load(x, "xmm1")) {
        return None;
    }
    // the Vec: rdx points at where its 24 bytes were copied, out of the third argument
    let vec = kept("rdx")?;
    if !stack(arg(call, "rdx")) || !near.iter().any(|x| x.op_str.ends_with(&format!("xmmword ptr [{vec}]"))) { return None; }
    let app = kept(r"qword ptr \[rcx\]")?;
    (arg(call, "rcx")? == app && arg(get, "rdi")? == app).then_some(slot)
}

fn search_result(s: &Scan, chan: &R<Chan>) -> R<u64> {
    let f = builder(s, "discord-desktop-search/src\\nav\\menus\\message_search.rs", "Search with Google", "menu_search_result_build")?;
    let grow = chan.clone().map_err(|_| Miss::Error("menu_search_result_build: menu_items_grow not known".into()))?.items_grow;
    let size = grow_size(s, grow).ok_or_else(|| Miss::Error("menu_search_result_build: no item size".into()))?;
    let p = pushes(s, f)?;
    if p.is_empty() || p.iter().any(|x| x.1 != size) { miss!("menu_search_result_build {f:#x} does not push {size:#x}-byte items"); }
    let n = s.call_sites(f).len();
    if n != 1 { miss!("menu_search_result_build {f:#x}: {n} call sites, not 1"); }
    // The message: rsi kept in a register first thing, then its id and channel id read off it.
    let ins = body(s, f)?;
    let m = ins.iter().take(16).find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"^(r\w+), rsi$", &x.op_str).map(|c| c[1].to_string())).flatten());
    let Some(m) = m else { miss!("menu_search_result_build {f:#x} does not keep its second argument") };
    let reads = |off: &str| ins.iter().take(64).any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!("qword ptr [{m} + {off}]")));
    if !(reads("0x1e8") && reads("0x1f0")) { miss!("menu_search_result_build {f:#x} does not read the message id at +0x1e8 and +0x1f0"); }
    Ok(f)
}

const GUILD_MENU_RS: &str = "discord-desktop-channel-list-view/src\\guild_menu.rs";

fn guild_menu(s: &Scan) -> R<Guild> {
    let here = s.location_funcs_any(&format!("{DESKTOP}{GUILD_MENU_RS}"));
    let build = builder(s, GUILD_MENU_RS, "Leave Server", "menu_guild_build")?;
    // The record list it pushes to: one grow_one (and record size), one rsp slot.
    let p = pushes(s, build)?;
    if p.is_empty() { miss!("menu_guild_build {build:#x}: no inline record pushes"); }
    let (items_grow, size) = one(p.iter().map(|&(g, n, _)| (g, n)), "menu_guild_items_grow (the grow_one the server menu pushes with)")?;
    let vecs: BTreeSet<i64> = p.iter().filter_map(|x| x.2).collect();
    if vecs.len() != 1 { miss!("menu_guild_build {build:#x}: pushes to {} lists, not 1", vecs.len()); }
    // The finisher it hands that list to; every caller of it is in guild_menu.rs.
    let finish = one(vec_moves(s, build, &vecs)?, "menu_guild_finish (what the server menu hands its record list to)")?;
    let outside: Vec<u64> = s.call_sites(finish).into_iter().filter_map(|c| s.lx_fn(c)).map(|x| x.0).filter(|f| !here.contains(f)).collect();
    if !outside.is_empty() { miss!("menu_guild_finish {finish:#x}: called outside guild_menu.rs ({outside:x?})"); }
    // The record constructor.
    let mut ctors = BTreeSet::new();
    for t in callees(s, build)? {
        if record_ctor(s, t, size) { ctors.insert(t); }
    }
    let item_new = one(ctors, "menu_guild_item_new (the server menu's record constructor)")?;
    // The click dispatcher: both id prefixes, in guild_menu.rs, the id from r8/r9.
    let click = one(&s.string_funcs("move-to-folder-") & &s.string_funcs("guild-notify-"),
                    "menu_guild_click (the one function using both id prefixes)")?;
    if !here.contains(&click) { miss!("menu_guild_click {click:#x} is not in guild_menu.rs"); }
    let head = body(s, click)?;
    let early = |op: &str| head.iter().take(24).any(|x| x.mnemonic == "mov" && x.op_str.ends_with(op));
    if !(early(", r8") && early(", r9")) { miss!("menu_guild_click {click:#x} does not take the id from r8 and r9"); }
    Ok(Guild { build, items_grow, finish, item_new, click })
}

/// Whether t is the server menu's record constructor for `size`-byte records, (out, id, len,
/// &label) -> out: keeps rdi and rcx in registers O and L first thing, then `movups xmm0, [L]`;
/// `movups [O + 0x1b8], xmm0` (the label), `movups [O + 0x1a0], xmm0` (the id), `mov qword ptr
/// [O], -1`, and returns O; no larger than a record's worth of stores.
fn record_ctor(s: &Scan, t: u64, size: u64) -> bool {
    let Some((b, e)) = s.lx_fn(t) else { return false };
    if b != t || e - b > 0x200 || size < 0x1d0 { return false; }
    let Ok(ins) = s.disasm(b, e) else { return false };
    let saved = |src: &str| ins.iter().take(8).find_map(|x| (x.mnemonic == "mov")
        .then(|| rmatch(&format!(r"^(r\w+), {src}$"), &x.op_str).map(|m| m[1].to_string())).flatten());
    let (Some(o), Some(l)) = (saved("rdi"), saved("rcx")) else { return false };
    let has = |mn: &str, op: String| ins.iter().any(|x| x.mnemonic == mn && x.op_str == op);
    let label = ins.windows(2).any(|w| w[0].mnemonic == "movups" && w[0].op_str == format!("xmm0, xmmword ptr [{l}]")
        && w[1].mnemonic == "movups" && w[1].op_str == format!("xmmword ptr [{o} + 0x1b8], xmm0"));
    label && has("movups", format!("xmmword ptr [{o} + 0x1a0], xmm0"))
        && has("mov", format!("qword ptr [{o}], 0xffffffffffffffff")) && has("mov", format!("rax, {o}"))
}

fn profile_actions(s: &Scan, chan: &R<Chan>) -> R<u64> {
    let f = builder(s, "discord-desktop-profile/src\\nav\\user_menu.rs", "full_profile_overflow", "menu_profile_actions_build")?;
    let grow = chan.clone().map_err(|_| Miss::Error("menu_profile_actions_build: menu_items_grow not known".into()))?.items_grow;
    if !callees(s, f)?.contains(&grow) { miss!("menu_profile_actions_build {f:#x} does not push with menu_items_grow"); }
    let n = s.call_sites(f).len();
    if n != 1 { miss!("menu_profile_actions_build {f:#x}: {n} call sites, not 1"); }
    Ok(f)
}

fn chan_menus(s: &Scan) -> R<Chan> {
    let chan = builder(s, "discord-desktop-channel-list/src\\channel_menu.rs", "Collapse All Categories", "menu_channel_build")?;
    let gdm = builder(s, "discord-desktop-friends/src\\nav\\menus\\group_dm.rs", "Leave Group", "menu_gdm_build")?;
    // The list both push to.
    let mut grows = BTreeMap::new();
    let mut vecs = BTreeMap::new();
    for f in [chan, gdm] {
        let p = pushes(s, f)?;
        if p.is_empty() { miss!("{f:#x}: no inline item pushes"); }
        for (g, size, v) in p {
            *grows.entry((g, size)).or_insert(0) += 1;
            if let Some(v) = v { vecs.entry(f).or_insert_with(BTreeSet::new).insert(v); }
        }
    }
    let (grow, size) = one(grows.keys().copied(), "menu_items_grow (the grow_one both builders push with)")?;
    // The finisher both hand that list to.
    let mut fin: Option<BTreeSet<u64>> = None;
    for f in [chan, gdm] {
        let got = vec_moves(s, f, vecs.get(&f).unwrap_or(&BTreeSet::new()))?;
        fin = Some(match fin { None => got, Some(p) => &p & &got });
    }
    let finish = one(fin.unwrap_or_default(), "menu_finish (what both builders hand their item list to)")?;
    // The u64 item constructor the channel builder calls.
    let mut ctors = BTreeMap::new();
    for t in callees(s, chan)? {
        if let Some(code) = u64_ctor(s, t, size) { ctors.insert(t, code); }
    }
    let Some((&first, code)) = ctors.iter().next() else { miss!("menu_item_new_inner: no u64 item constructor in the channel menu") };
    if ctors.values().any(|c| c != code) {
        miss!("menu_item_new_inner: the channel menu's u64 item constructors differ: {:x?}", ctors.keys().collect::<Vec<_>>());
    }
    Ok(Chan { channel_build: chan, gdm_build: gdm, items_grow: grow, finish, item_new_inner: first })
}

/// D of the `lea <reg>, [rsp + D]` that sets reg for ins[k], searched back to the previous call.
fn reg_slot(ins: &[Ins], k: usize, reg: &str) -> Option<i64> {
    for x in ins[k.saturating_sub(16)..k].iter().rev() {
        if x.mnemonic == "call" { return None; }
        if x.op_str.starts_with(&format!("{reg}, ")) {
            return (x.mnemonic == "lea").then(|| rmatch(&format!(r"{reg}, \[rsp \+ (0x[0-9a-f]+|[0-9])\]$"), &x.op_str)
                .map(|m| parse_int(&m[1]).unwrap())).flatten();
        }
    }
    None
}

fn user_menu(s: &Scan) -> R<User> {
    let kind = builder(s, "discord-desktop-profile/src\\nav\\user_menu\\builders.rs", "Mark As Read", "menu_user_kind_build")?;
    let kc = callees(s, kind)?;
    let callers_of = |f: u64| -> BTreeSet<u64> { s.call_sites(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|x| x.0).collect() };
    // The item list builder, where it is a function of its own (2.0.101989; 2.0.101686 inlines it
    // into menu_user_build).
    let mut items = BTreeSet::new();
    for &t in &kc {
        if s.lx_fn(t).is_some_and(|f| f.0 == t) && callees(s, t)?.contains(&kind) { items.insert(t); }
    }
    if items.len() > 1 { miss!("user menu: {} functions the per-kind builder calls call it back", items.len()); }
    let items = items.into_iter().next();
    let mut loops = callers_of(kind);   // the functions looping over the kinds
    if let Some(i) = items { loops.remove(&i); }
    // The members page's (its caller refers to "guild settings members") and the server one
    // (Some(guild) from its third argument).
    let named = s.string_funcs("guild settings members");
    let members = one(loops.iter().copied().filter(|&f| callers_of(f).iter().any(|c| named.contains(c))),
                      "menu_user_build_members (named by the members page)");
    let mut guild = BTreeSet::new();
    for &f in &loops {
        if Ok(f) != members && some_from_rdx(&body(s, f)?) { guild.insert(f); }
    }
    let guild = one(guild, "menu_user_build_guild (Some(guild) from its third argument)");
    let build = match items {
        Some(i) => {
            if loops.len() != 2 { miss!("user menu: {} callers of the per-kind builder besides the list builder, not 2", loops.len()); }
            one(callers_of(i).into_iter().filter(|&f| f != kind), "menu_user_build (the item list builder's other caller)")?
        }
        None => {
            let (Ok(m), Ok(g)) = (&members, &guild) else { miss!("menu_user_build: the list builder is inlined and the other two loops are not both known") };
            if loops.len() != 3 { miss!("user menu: {} callers of the per-kind builder, not 3", loops.len()); }
            one(loops.iter().copied().filter(|f| f != m && f != g), "menu_user_build (the third loop over the kinds)")?
        }
    };
    // The collector: what the user menu builder hands the list to (`lea rsi, [rsp + D]; call C`),
    // as the two other loops do (2.0.101989's per-kind builder collects its submenus with it too;
    // 2.0.101686's does not).
    let (Ok(m), Ok(g)) = (&members, &guild) else { miss!("menu_user_collect: the members page's and the server loop are not both known") };
    let common = &callees(s, *m)? & &callees(s, *g)?;
    let ins = body(s, build)?;
    let collect: BTreeSet<u64> = ins.iter().enumerate()
        .filter_map(|(j, x)| call_target(x).filter(|c| common.contains(c) && reg_slot(&ins, j, "rsi").is_some()))
        .collect();
    let collect = one(collect, "menu_user_collect (the list handed on by the user menu builder, collected as the other loops do)")?;
    let check = |f: R<u64>, what: &str| -> R<u64> {
        let f = f?;
        if !callees(s, f)?.contains(&collect) { miss!("{what} {f:#x} does not collect with menu_user_collect"); }
        Ok(f)
    };
    let (members, guild) = (check(members, "menu_user_build_members"), check(guild, "menu_user_build_guild"));
    Ok(User { kind, build, collect, members, guild })
}

/// f copies its third argument (rdx) into a register R before rdx is written or anything is
/// called, then stores {1, R} as two adjacent stack qwords: Option{Some, guild}.
fn some_from_rdx(ins: &[Ins]) -> bool {
    let mut copy = None;
    for x in ins.iter().take(24) {
        if x.mnemonic == "call" { break; }
        if x.mnemonic == "mov" {
            if let Some(m) = rmatch(r"(r(?:bx|bp|1[2-5])), rdx$", &x.op_str) { copy = Some(m[1].to_string()); break; }
        }
        if x.op_str.starts_with("rdx,") || x.op_str.starts_with("edx,") { break; }
    }
    let Some(r) = copy else { return false };
    let store = |x: &Ins| (x.mnemonic == "mov").then(|| rmatch(r"qword ptr \[rsp \+ (0x[0-9a-f]+|[0-9])\], (\w+)$", &x.op_str)
        .map(|m| (parse_int(&m[1]).unwrap(), m[2].to_string()))).flatten();
    for i in 1..ins.len().saturating_sub(1) {
        let (Some((a, src)), Some((b, val))) = (store(&ins[i]), store(&ins[i + 1])) else { continue };
        if b != a + 8 || val != r { continue; }
        let one_tag = src == "1" || {
            let p = &ins[i - 1];
            p.mnemonic == "mov" && p.op_str.ends_with(", 1") && p.op_str.starts_with(&format!("e{}", &src[1..]))
        };
        if one_tag { return true; }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_role_menu_is_handed_to_a_hook() {
        let open = ["mov r14, rdx", "movss dword ptr [rsp + 0xc], xmm1", "movss dword ptr [rsp + 8], xmm0", "mov rbx, rsi", "mov r12, rdi", "mov r15, qword ptr [rcx]",
                    "mov rdi, r15", "call 0x5000", "test rax, rax", "je 0x9000", "mov r13, qword ptr [rax + 0x6c0]", "call 0x6000",
                    "lea rdx, [rsp + 0x30]", "movups xmm0, xmmword ptr [r14]", "movaps xmmword ptr [rdx], xmm0", "lea rsi, [rsp + 0x50]", "mov rdi, r12",
                    "movss xmm0, dword ptr [rsp + 8]", "movss xmm1, dword ptr [rsp + 0xc]", "mov rcx, r15", "call r13"];
        let code = |lines: &[&str]| -> Vec<Ins> {
            lines.iter().enumerate().map(|(i, l)| {
                let (m, o) = l.split_once(' ').unwrap_or((l, ""));
                Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
            }).collect()
        };
        let with = |from: &str, to: &'static str| -> Vec<Ins> { code(&open.map(|l| if l == from { to } else { l })) };
        assert_eq!(opener_slot(&code(&open), 0x5000), Some(0x6c0));
        assert_eq!(opener_slot(&code(&open), 0x5001), None);
        assert_eq!(opener_slot(&with("mov rdi, r12", "mov rdi, rbx"), 0x5000), None);       // another first argument
        assert_eq!(opener_slot(&with("mov rcx, r15", "mov rcx, r14"), 0x5000), None);       // not the App
        assert_eq!(opener_slot(&with("movss xmm1, dword ptr [rsp + 0xc]", "nop"), 0x5000), None);
    }

    #[test]
    fn the_emoji_menu_of_records_and_its_clicks() {
        let code = |lines: &[String]| -> Vec<Ins> {
            lines.iter().enumerate().map(|(i, l)| {
                let (m, o) = l.split_once(' ').unwrap_or((l, ""));
                Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
            }).collect()
        };
        let swap = |lines: &[&str], from: &str, to: &str| -> Vec<Ins> { code(&lines.iter().map(|l| l.replace(from, to)).collect::<Vec<_>>()) };
        let build = ["mov ebp, edx", "mov r14, rsi", "mov rbx, rdi", "mov r15b, byte ptr [rsi + 0x60]", "cmp qword ptr [r14], -1", "cmp qword ptr [r14 + 0x18], -1"];
        assert!(emoji_argument(&swap(&build, "", "")));
        assert!(!emoji_argument(&swap(&build, "[r14 + 0x18]", "[r14 + 0x20]")));   // the id is elsewhere
        assert!(!emoji_argument(&swap(&build, "[rsi + 0x60]", "[rsi + 0x68]")));   // and the sticker flag
        let click = ["mov rbx, rdx", "mov r15, rsi", "mov r14, rdi", "mov rdi, rsi", "call 0x5000", "cmp rdx, 9", "movabs rcx, 0x657469726f766166",
                     "movabs rcx, 0x2d65646f6d766564", "movabs rcx, 0x616d692d79706f63", "movabs rcx, 0x69726f7661666e75"];
        assert!(emoji_click(&swap(&click, "", "")));
        assert!(!emoji_click(&swap(&click, "mov rdi, rsi", "mov rdi, rdx")));      // the id isn't the second argument
        assert!(!emoji_click(&swap(&click, "0x2d65646f6d766564", "0x1")));         // another menu's ids
    }
}
