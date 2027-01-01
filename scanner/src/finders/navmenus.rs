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
//!     one function of user_menu/builders.rs referring to "Mark As Read" (2.0.102251: the one referring
//!     to it and to "make-dm-owner"); the item list builder it calls and that calls it back; menu_user_build(out, user, Option<GuildId> as (tag, id), ...),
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
//!     2.0.102218 has a fourth loop, (out, user, channel, ...): a menu of its own that no symbol names;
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
//!   - the emoji picker's menu made of the server menu's records, as on Windows since 2.0.101989: the picker does
//!         builder(&vec, &emoji, url.is_some()); menu_emoji_open(&out, window, &args)
//!     with the list at the start of args and the emoji's image URL at +0x78 (where the runtime reads both). The
//!     sticker picker uses the same builder, with another opener and other args. The opener boxes the menu's click
//!     closure, menu_emoji_click(&captures, &id, app), which compares the id with "favorite", "copy" and the rest and
//!     updates its EmojiPickerView. Looked for in every build with records of 0x4b0 bytes or more: the picker shows this
//!     menu there, and the chain above, which such a build can still have, shows nowhere.
//!   - 2.0.102221 moved every part of these layouts: items of 0x270 bytes, records of 0x500, chain items of
//!     0x130 with the element at +0xd8 and a menu value of 0xb8. Records are pushed with `lea rdi, [n + n*4];
//!     shl rdi, 8` for the multiplication. The runtime tells the older layouts by their sizes; for any other
//!     the fields menu_item_*, menu_record_* and menu_chain_* say where everything is (layout.rs, `record`,
//!     `chain`), each checked against what the constructors write there. The server menu makes "Leave Server" red
//!     with a 2 in the record's look byte (menu_record_danger).
//! Every step must give exactly one answer, or the finder misses.
use super::layout::{self, ItemLayout};
use super::menus;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, DESKTOP, R};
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
    picker: R<Picker>,
}

/// The emoji picker's menu made of the server menu's records.
#[derive(Clone, Debug, PartialEq)]
pub struct Picker {
    pub open: u64,
    pub click: u64,
    /// Where its builder stores a record's icon, and the second one (since 2.0.102221).
    pub icon: i64,
    pub icon_2: Option<i64>,
}

#[derive(Clone)]
pub struct Emoji {
    build: u64,
    item_new: u64,
    icon: u64,
    set_click: u64,
    push: u64,
    alloc: u64,
    /// The bytes of an item and of the menu value, and where the item's element is.
    item: u64,
    menu: u64,
    slot: u64,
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
    size: u64,
}

#[derive(Clone)]
pub struct Chan {
    channel_build: u64,
    gdm_build: u64,
    items_grow: u64,
    finish: u64,
    item_new_inner: u64,
    size: u64,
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
        "menu_emoji_build" => m.emoji.clone()?.build,
        "menu_chain_item_new" => m.emoji.clone()?.item_new,
        "menu_chain_icon" => m.emoji.clone()?.icon,
        "menu_chain_set_click" => m.emoji.clone()?.set_click,
        "menu_chain_push" => m.emoji.clone()?.push,
        "menu_chain_alloc" => m.emoji.clone()?.alloc,
        "menu_emoji_open" => m.picker.clone()?.open,
        "menu_emoji_click" => m.picker.clone()?.click,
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

/// The sizes whose layouts the runtime knows (nav_menus.cpp kSizesA, kSizesB and learn_chain). The Linux builds
/// up to 2.0.102220 have the last of each.
const ITEMS: [u64; 3] = [0x210, 0x218, 0x220];
const RECORDS: [u64; 3] = [0x488, 0x498, 0x4b0];
/// The record the emoji picker's menu is made of at first (2.0.101989, 2.0.102204), its layout known too.
const PICKER_RECORD: u64 = 0x4b0;
const CHAINS: [(u64, u64, u64); 2] = [(0xe0, 0x30, 0xb0), (0xe8, 0x38, 0xb0)];   // item, slot, menu

/// Where the parts of a user/channel item are: menu_item_*, on a build whose items the runtime doesn't know.
pub fn item_fields(s: &Scan) -> R<Fields> {
    let m = find(s)?;
    let Ok(chan) = &m.chan else { return Ok(vec![]) };   // said by the symbols
    if ITEMS.contains(&chan.size) { return Ok(vec![]); }
    let l = item_layout(s)?;
    let mut out = vec![("menu_item_label".to_string(), l.label), ("menu_item_id".to_string(), l.id), ("menu_item_icon".to_string(), l.icon)];
    out.extend(l.icon_2.map(|k| ("menu_item_icon_2".to_string(), k)));
    out.extend([("menu_item_disabled".to_string(), l.disabled), ("menu_item_danger".to_string(), l.danger)]);
    Ok(out)
}

/// The same for any build, known or not: what tests compare the runtime's own numbers with.
pub fn item_layout(s: &Scan) -> R<ItemLayout> {
    let chan = find(s)?.chan.clone()?;
    // The constructor's first call fills the template (which it then moves to item + 0x20).
    let Some(template) = body(s, chan.item_new_inner)?.iter().find_map(call_target) else {
        miss!("menu_item_new_inner {:#x} calls nothing", chan.item_new_inner)
    };
    menus::item_layout(s, chan.size, template)
}

/// Where the parts of a server menu record are: menu_record_*, on a build whose records the runtime doesn't know.
pub fn record_fields(s: &Scan) -> R<Fields> {
    let m = find(s)?;
    let Ok(guild) = &m.guild else { return Ok(vec![]) };
    if RECORDS.contains(&guild.size) { return Ok(vec![]); }
    let r = record(s)?;
    let mut out = vec![("menu_record_label".to_string(), r.label), ("menu_record_id".to_string(), r.id),
                       ("menu_record_disabled".to_string(), r.disabled), ("menu_record_danger".to_string(), r.danger)];
    if let Ok(p) = &m.picker {   // a miss is said by its symbols
        out.push(("menu_record_icon".to_string(), p.icon));
        out.extend(p.icon_2.map(|k| ("menu_record_icon_2".to_string(), k)));
    }
    Ok(out)
}

/// Where a server menu record keeps its label, id, disabled flag and look byte.
#[derive(Clone, Debug, PartialEq)]
pub struct Record { pub label: i64, pub id: i64, pub disabled: i64, pub danger: i64 }

/// The same on any build. The flag is what "Mark As Read" stores when there is nothing to read:
/// `xor al, 1; mov byte ptr [record + D], al`. The look byte is what makes "Leave Server" red. A new record has 0 in both.
pub fn record(s: &Scan) -> R<Record> {
    let g = find(s)?.guild.clone()?;
    let ctor = body(s, g.item_new)?;
    let Some((label, id)) = record_parts(&ctor, g.size) else { miss!("menu_guild_item_new {:#x}: no label and id", g.item_new) };
    let ins = body(s, g.build)?;
    let disabled = one(flipped(&ins).into_iter().filter(|&d| d < g.size as i64), "the server menu record's disabled flag")?;
    let kept = ctor.iter().take(8).find_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()));
    let red = reds(&ins, g.item_new);
    if !red.iter().any(|r| *s.img.read(r.0, 5) == *b"leave") { miss!("menu_guild_build {:#x} makes no red \"leave\"", g.build); }
    let danger = one(red.into_iter().map(|r| r.1).filter(|&d| d < g.size as i64), "the server menu record's look byte")?;
    let made = kept.map(|o| layout::stores(&ctor, &o)).unwrap_or_default();
    if disabled == danger || ![disabled, danger].iter().all(|&at| layout::writes(&made, at, &[0])) {
        miss!("menu_guild_item_new {:#x} does not make a plain record that is not disabled ({disabled:#x}, {danger:#x})", g.item_new);
    }
    Ok(Record { label, id, disabled, danger })
}

/// The records that a function makes red right after their constructor, (where the text of their id is, the byte):
/// `lea rsi, [id]; lea rdi, [record]; ..; call item_new; lea rsi, [record]; mov byte ptr [rsi + D], 2`.
fn reds(ins: &[Ins], item_new: u64) -> BTreeSet<(u64, i64)> {
    ins.iter().enumerate().filter(|(_, x)| call_target(x) == Some(item_new)).filter_map(|(k, _)| {
        let id = ins[k.saturating_sub(8)..k].iter().rev().find(|x| x.op_str.starts_with("rsi, ") || x.mnemonic == "call")
            .filter(|x| x.mnemonic == "lea").and_then(rip_target)?;
        let [to, red, ..] = ins.get(k + 1..)? else { return None };
        let m = rmatch(r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 2$", &red.op_str).filter(|_| red.mnemonic == "mov" && to.mnemonic == "lea")?;
        let (reg, at) = to.op_str.split_once(", ")?;
        (reg == &m[1] && stack_slot(at).is_some() && stack_slot(at) == reg_slot(ins, k, "rdi")).then(|| Some((id, parse_int(&m[2])?)))?
    }).collect()
}

/// Where a function stores a flipped flag in a record on its stack: `xor al, 1`, then `mov byte ptr [rsi + D], al`.
fn flipped(ins: &[Ins]) -> BTreeSet<i64> {
    ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "xor" && x.op_str == "al, 1").filter_map(|(k, _)| {
        let x = ins[k + 1..(k + 4).min(ins.len())].iter().find(|x| x.op_str.ends_with(", al"))?;
        rmatch(r"byte ptr \[rsi \+ (0x[0-9a-f]+)\], al$", &x.op_str).filter(|_| x.mnemonic == "mov").and_then(|m| parse_int(&m[1]))
    }).collect()
}

/// The layout of the emoji menu's items: menu_chain_*, on a build where the runtime doesn't know it.
pub fn chain_fields(s: &Scan) -> R<Fields> {
    let m = find(s)?;
    let Ok(e) = &m.emoji else { return Ok(vec![]) };
    if CHAINS.contains(&(e.item, e.slot, e.menu)) { return Ok(vec![]); }
    // The element is 2.0.102220's: 0x38 bytes that set_click hands on, its click at +0x100 (the runtime reads
    // it and the label back in each item it makes).
    let set = body(s, e.set_click)?;
    let has = |pat: &str| set.iter().any(|x| x.mnemonic == "mov" && rmatch(pat, &x.op_str).is_some());
    if !(has(r"qword ptr \[r\w+ \+ 0x100\], r\w+$") && has(r"qword ptr \[r\w+ \+ 0x108\], r\w+$") && slot_size(&set) == Some(0x38)) {
        miss!("menu_chain_set_click {:#x} does not set the click of an element as the runtime knows it", e.set_click);
    }
    let icon = one(chain_icon_2(&body(s, e.build)?, e.icon), "the emoji menu item's second icon")?;
    if !layout::writes(&layout::stores(&body(s, e.item_new)?, "rbx"), icon, &[0xff, 0xff, 0xff, 0xff, 0, 0]) {
        miss!("menu_chain_item_new {:#x} does not make an item without a second icon ({icon:#x})", e.item_new);
    }
    Ok(vec![("menu_chain_item".to_string(), e.item as i64), ("menu_chain_slot".to_string(), e.slot as i64),
            ("menu_chain_menu".to_string(), e.menu as i64), ("menu_chain_icon_2".to_string(), icon)])
}

/// How many bytes set_click(out, slot, rc, vtable) hands on: it keeps `out` and `slot` first thing and copies the
/// one to the other, the last word on its own.
fn slot_size(ins: &[Ins]) -> Option<i64> {
    let kept = |arg: &str| ins.iter().take(12).find_map(|x| {
        rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string())
    });
    let (out, slot) = (kept("rdi")?, kept("rsi")?);
    let last = |pat: String| ins.iter().take_while(|x| x.mnemonic != "ret").filter_map(|x| rmatch(&pat, &x.op_str).and_then(|m| parse_int(&m[1]))).max();
    let read = last(format!(r"r\w+, qword ptr \[{slot} \+ (0x[0-9a-f]+)\]$"))?;
    let written = last(format!(r"(?:qword|xmmword) ptr \[{out} \+ (0x[0-9a-f]+)\], \w+$"))?;
    (read == written).then_some(read + 8)
}

/// Where the emoji menu's builder writes an item's second icon, {icon, none, 0} in six bytes: after each call of
/// menu_chain_icon(out, item, &icon) with the icon it gave there (`mov word ptr [rdx + 8], icon`), before the next
/// call, `0xffff0000 + icon` to the item on its stack (`lea R, [rsp + B]; ...; mov dword ptr [R + K], value`).
fn chain_icon_2(ins: &[Ins], set_icon: u64) -> BTreeSet<i64> {
    let mut out = BTreeSet::new();
    for (k, _) in ins.iter().enumerate().filter(|(_, x)| call_target(x) == Some(set_icon)) {
        let given = ins[k.saturating_sub(10)..k].iter().rev().filter(|x| x.mnemonic == "mov")
            .find_map(|x| rmatch(r"word ptr \[rdx \+ 8\], (0x[0-9a-f]+)$", &x.op_str)).and_then(|m| parse_int(&m[1]));
        let (Some(item), Some(icon)) = (reg_slot(ins, k, "rsi"), given) else { continue };
        let both = format!("{:#x}", 0xffff0000u32 as i64 + icon);
        let mut slots: BTreeMap<String, i64> = BTreeMap::new();   // what the registers point at on the stack
        let mut eax = false;
        for x in ins[k + 1..].iter().take_while(|x| x.mnemonic != "call") {
            if let Some(m) = rmatch(r"dword ptr \[(r\w+) \+ (0x[0-9a-f]+)\], (\w+)$", &x.op_str).filter(|_| x.mnemonic == "mov") {
                if m[3] == both || (eax && &m[3] == "eax") {
                    if let Some(b) = slots.get(&m[1]) { out.insert(b + parse_int(&m[2]).unwrap() - item); }
                }
                continue;
            }
            let Some((dst, src)) = x.op_str.split_once(", ").filter(|_| x.mnemonic == "lea" || x.mnemonic.starts_with("mov")) else { continue };
            if matches!(dst, "eax" | "rax") { eax = x.mnemonic == "mov" && src == both; }
            slots.remove(dst);
            let to = rmatch(r"\[rsp \+ (0x[0-9a-f]+)\]$", src).filter(|_| x.mnemonic == "lea").and_then(|m| parse_int(&m[1]));
            if let Some(at) = to { slots.insert(dst.to_string(), at); }
        }
    }
    out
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
/// [rsp + V]; call grow_one` followed (before another call) by `imul rdi, r, size` of its size, or
/// by `lea rdi, [r + r*4]; shl rdi, 8` for 0x500.
fn pushes(s: &Scan, f: u64) -> R<Vec<(u64, u64, Option<i64>)>> {
    let ins = body(s, f)?;
    let mut out = Vec::new();
    for (i, x) in ins.iter().enumerate() {
        let Some(g) = call_target(x) else { continue };
        for (j, y) in ins[i + 1..(i + 6).min(ins.len())].iter().enumerate() {
            if y.mnemonic == "call" { break; }
            let size = match (y.mnemonic.as_str(), y.op_str.as_str()) {
                ("imul", op) => rmatch(r"rdi, r\w+, (0x[0-9a-f]+)$", op).map(|m| parse_int(&m[1]).unwrap() as u64),
                ("lea", op) => ins.get(i + 1 + j + 1).filter(|z| z.mnemonic == "shl").and_then(|z| scaled(op, &z.op_str)),
                _ => None,
            };
            let Some(size) = size else { continue };
            if (0x100..=0x800).contains(&size) && grow_size(s, g) == Some(size) {
                let v = i.checked_sub(1).and_then(|b| list_slot(&ins[b]));
                out.push((g, size, v));
            }
            break;
        }
    }
    Ok(out)
}

/// The rsp slot of the list that x gives as the first argument: `lea rdi, [rsp + V]`, or `mov rdi, rsp`
/// for the one at the very bottom of the stack (the server menu's in 2.0.102305).
fn list_slot(x: &Ins) -> Option<i64> {
    match (x.mnemonic.as_str(), x.op_str.as_str()) {
        ("mov", "rdi, rsp") => Some(0),
        ("lea", op) => rmatch(r"rdi, \[rsp \+ (0x[0-9a-f]+|[0-9])\]$", op).and_then(|m| parse_int(&m[1])),
        _ => None,
    }
}

/// What `lea rdi, [r + r*4]; shl rdi, 8` multiplies r with.
fn scaled(lea: &str, shl: &str) -> Option<u64> {
    let m = rmatch(r"rdi, \[(r\w+) \+ (r\w+)\*([248])\]$", lea).filter(|m| m[1] == m[2])?;
    let by = parse_int(rmatch(r"rdi, (0x[0-9a-f]+|[0-9])$", shl)?.get(1)?.as_str())?;
    (by < 16).then(|| (parse_int(&m[3]).unwrap() as u64 + 1) << by)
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
        let Some(m) = rmatch(r"xmm0, xmmword ptr \[rsp(?: \+ (0x[0-9a-f]+|[0-9]))?\]$", &ins[i - 1].op_str) else { continue };
        if !vecs.contains(&m.get(1).map_or(0, |v| parse_int(v.as_str()).unwrap())) { continue; }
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
    let picker = match &guild {
        Ok(g) if g.size < PICKER_RECORD => Err(Miss::Absent("menu_emoji_open: the picker's menu is not made of records this old".into())),
        Ok(g) => picker_menu(s, g.item_new, g.size),
        Err(_) => Err(Miss::Error("menu_emoji_open: menu_guild_item_new not known".into())),
    };
    Ok(NavMenus { chan, user: user_menu(s), profile, guild, search, role, emoji: emoji_menu(s), picker })
}

/// The emoji picker's menu made of records, on any build.
pub fn picker(s: &Scan) -> R<Picker> {
    let g = find(s)?.guild.clone()?;
    picker_menu(s, g.item_new, g.size)
}

/// Where the picker's args have the emoji's image URL (nav_menus.cpp kOpenUrl).
const OPEN_URL: i64 = 0x78;

fn picker_menu(s: &Scan, item_new: u64, size: u64) -> R<Picker> {
    // The one function that makes records and has at least two of the emoji menu's labels and keys of each kind.
    let count = |texts: [&str; 4]| {
        let mut n: BTreeMap<u64, usize> = BTreeMap::new();
        for f in texts.into_iter().flat_map(|t| s.string_funcs(t)) { *n.entry(f).or_default() += 1; }
        n.into_iter().filter(|e| e.1 >= 2).map(|e| e.0).collect::<BTreeSet<u64>>()
    };
    let both = &count(["Favorite Emoji", "Unfavorite Emoji", "FAVORITE_EMOJI", "UNFAVORITE_EMOJI"])
        & &count(["Copy Emoji ID", "Copy Emoji Image Link", "COPY_ID_EMOJI", "COPY_EMOJI_IMAGE_LINK"]);
    let mut makers = BTreeSet::new();
    for f in both { if callees(s, f)?.contains(&item_new) { makers.insert(f); } }
    let build = one(makers, "menu_emoji_open: functions that make the emoji menu's records")?;
    // Its caller hands the list and the URL on in args; the sticker picker's opener has no closure of the emoji menu.
    let mut found = BTreeSet::new();
    for site in s.call_sites(build) {
        let Some((f, _)) = s.lx_fn(site) else { continue };
        let Some(got) = handed_args(&body(s, f)?, site) else { continue };
        for click in emoji_clicks(s, got.to)? {
            if !got.complete() { miss!("menu_emoji_open {:#x} does not get the list and the image URL where Cinder looks for them", got.to); }
            found.insert((got.to, click));
        }
    }
    let (open, click) = one(found, "menu_emoji_open (the opener of the emoji picker's menu, with its click closure)")?;
    let (icons, second) = record_icons(&body(s, build)?, item_new);
    let icon = one(icons, "the emoji menu record's icon")?;
    let icon_2 = if second.is_empty() { None } else { Some(one(second, "the emoji menu record's second icon")?) };
    let ctor = body(s, item_new)?;
    let kept = ctor.iter().take(8).find_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()));
    let made = kept.map(|o| layout::stores(&ctor, &o)).unwrap_or_default();
    if [Some(icon), icon_2].into_iter().flatten().any(|k| k + 2 > size as i64 || !layout::writes(&made, k, &[0xff, 0xff])) {
        miss!("menu_guild_item_new {item_new:#x} does not make a record without icons ({icon:#x}, {icon_2:x?})");
    }
    Ok(Picker { open, click, icon, icon_2 })
}

/// What the records' builder is followed by: the opener, and which stack slots its args are copied from.
#[derive(Debug, PartialEq)]
struct Handed { to: u64, args: BTreeMap<i64, i64>, list: i64, url: i64 }

impl Handed {
    /// Whether all three words of the list and of the URL are where the runtime reads them.
    fn complete(&self) -> bool {
        let at = |k: i64| self.args.get(&k).copied();
        at(0) == Some(self.list) && at(0x10) == Some(self.list + 0x10)
            && at(OPEN_URL) == Some(self.url) && at(OPEN_URL + 0x10) == Some(self.url + 0x10)
    }
}

/// D of an `[rsp + D]` operand, with or without its size.
fn stack_slot(op: &str) -> Option<i64> {
    rmatch(r"(?:\w+ ptr )?\[rsp(?: \+ (0x[0-9a-f]+|[0-9]))?\]$", op).map(|m| m.get(1).map_or(0, |v| parse_int(v.as_str()).unwrap()))
}

/// The builder's call at `site`: `lea rdi, [list]`, `cmp qword ptr [url], -1; setne dl`. Then the next call whose
/// third argument (`lea rdx, [args]`, filled in one straight run of copies) starts with that list.
fn handed_args(ins: &[Ins], site: u64) -> Option<Handed> {
    let i = ins.iter().position(|x| x.address == site)?;
    let list = reg_slot(ins, i, "rdi")?;
    let from = i.saturating_sub(8);
    let near = &ins[from..i];
    let near = &near[near.iter().rposition(|x| x.mnemonic == "call" || x.mnemonic.starts_with('j')).map_or(0, |k| k + 1)..];
    let url = near.windows(2).find_map(|w| {
        (w[1].mnemonic == "setne" && w[1].op_str == "dl" && w[0].mnemonic == "cmp").then(|| w[0].op_str.strip_suffix(", -1").and_then(stack_slot)).flatten()
    })?;
    let mut held: BTreeMap<String, i64> = BTreeMap::new();   // register -> the stack slot it was loaded from
    let mut args: Option<BTreeMap<i64, i64>> = None;
    for x in ins[i + 1..].iter().take(200) {
        if x.mnemonic == "call" {
            if let (Some(a), Some(to)) = (&args, call_target(x)) {
                if a.get(&0) == Some(&list) { return Some(Handed { to, args: args.unwrap(), list, url }); }
            }
            held.clear();
            args = None;
            continue;
        }
        if x.mnemonic.starts_with('j') || x.mnemonic == "ret" {
            if args.is_some() { return None; }
            held.clear();
            continue;
        }
        if matches!(x.mnemonic.as_str(), "cmp" | "test") { continue; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        if dst.contains('[') {
            if let (Some(a), Some(m)) = (&mut args, rmatch(r"(?:\w+ ptr )?\[rdx(?: \+ (0x[0-9a-f]+|[0-9]))?\]$", dst)) {
                let at = m.get(1).map_or(0, |v| parse_int(v.as_str()).unwrap());
                match held.get(src).filter(|_| x.mnemonic.starts_with("mov")) {
                    Some(&d) => { a.insert(at, d); }
                    None => { a.remove(&at); }
                }
            }
            continue;
        }
        // A register changes: a plain load of a whole one is remembered, anything else is not known.
        let loads = matches!(x.mnemonic.as_str(), "mov" | "movups" | "movaps" | "movdqu" | "movdqa")
            && (src.starts_with("qword") || src.starts_with("xmmword"));
        if matches!(dst, "rdx" | "edx" | "dx" | "dl") { args = (x.mnemonic == "lea" && dst == "rdx").then(BTreeMap::new); }
        match stack_slot(src).filter(|_| loads) {
            Some(d) => { held.insert(dst.to_string(), d); }
            None => { held.remove(&layout::family(dst).map_or(dst.to_string(), |f| f.0)); }
        }
    }
    None
}

/// The ids of the emoji menu's own items, as the immediates its click closure compares the first bytes with.
const EMOJI_IDS: [&[u8]; 5] = [b"favorite", b"unfavori", b"copy", b"copy-ima", b"devmode-"];

/// Click closures of the emoji picker's menu among the closures whose vtable {drop, size, align, call_once, call_mut,
/// call} the opener takes the address of. One says which picker it updates by the name of the view's type.
fn emoji_clicks(s: &Scan, open: u64) -> R<BTreeSet<u64>> {
    let mut out = BTreeSet::new();
    for vt in body(s, open)?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
        let [size, align, call_mut, call] = [1, 2, 4, 5].map(|n| s.qword(vt + 8 * n));
        if align != 8 || size == 0 || size >= 0x1000 || call_mut != call || !s.lx_fn(call).is_some_and(|f| f.0 == call) { continue; }
        let ins = body(s, call)?;
        let view = |at: u64| {
            let text = s.img.read(at, 96);
            text.strip_prefix(b"discord_desktop_expression_picker_view::").and_then(|t| {
                let k = t.windows(2).position(|w| w == b"::")?;
                Some(t[..k].windows(5).any(|w| w == b"emoji") && t[k + 2..].starts_with(b"EmojiPickerView"))
            }).unwrap_or(false)
        };
        if !ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target).any(view) { continue; }   // the sticker picker's
        if compares(&ins, &EMOJI_IDS) && id_second(&ins) { out.insert(call); }
    }
    Ok(out)
}

/// Whether a function has each of these texts (up to eight bytes) as a number it compares with.
fn compares(ins: &[Ins], texts: &[&[u8]]) -> bool {
    let said: BTreeSet<i64> = ins.iter().filter(|x| matches!(x.mnemonic.as_str(), "movabs" | "cmp"))
        .filter_map(|x| x.op_str.rsplit_once(", ").and_then(|v| parse_int(v.1))).collect();
    texts.iter().all(|t| said.contains(&t.iter().rev().fold(0i64, |n, &b| n << 8 | b as i64)))
}

/// Whether the first thing a function calls gets its second argument: the clicked id, a SmolStr, to read its text.
fn id_second(ins: &[Ins]) -> bool {
    let first = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0);
    ins[..first].iter().rposition(|x| x.op_str.starts_with("rdi, ")).is_some_and(|k| ins[k].mnemonic == "mov" && ins[k].op_str == "rdi, rsi")
        && !ins[..first].iter().any(|x| x.op_str.starts_with("rsi, ") && x.mnemonic != "cmp")
}

/// Where the builder stores icons (u16): in a record where the constructor made it, and in the copy it pushes.
fn record_icons(ins: &[Ins], item_new: u64) -> (BTreeSet<i64>, BTreeSet<i64>) {
    let made: BTreeSet<i64> = ins.iter().enumerate().filter(|(_, x)| call_target(x) == Some(item_new)).filter_map(|(k, _)| reg_slot(ins, k, "rdi")).collect();
    let (mut first, mut second) = (BTreeSet::new(), BTreeSet::new());
    let mut slots: BTreeMap<String, i64> = BTreeMap::new();   // what the registers point at on the stack
    for x in ins {
        if x.mnemonic == "call" {
            slots.retain(|r, _| matches!(r.as_str(), "rbx" | "rbp" | "r12" | "r13" | "r14" | "r15"));
            continue;
        }
        let Some((dst, src)) = x.op_str.split_once(", ") else { continue };
        if let Some(m) = rmatch(r"word ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", dst).filter(|_| x.mnemonic == "mov") {
            if let Some(slot) = slots.get(&m[1]) {
                let to = if made.contains(slot) { &mut first } else { &mut second };
                to.insert(parse_int(&m[2]).unwrap());
            }
            continue;
        }
        if dst.contains('[') || matches!(x.mnemonic.as_str(), "cmp" | "test") { continue; }
        match stack_slot(src).filter(|_| x.mnemonic == "lea") {
            Some(d) => { slots.insert(dst.to_string(), d); }
            None => { if let Some((r, _)) = layout::family(dst) { slots.remove(&r); } }
        }
    }
    (first, second)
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
        let rest: Vec<usize> = (b + 1..(b + 80).min(ins.len())).filter(|&k| ins[k].mnemonic == "call").take(2).collect();
        if rest.len() != 2 { continue; }
        let t: Vec<Option<u64>> = [a, b, rest[0], rest[1]].iter().map(|&k| call_target(&ins[k])).collect();
        if t.iter().any(|x| x.is_none()) { continue; }
        let item = reg_slot(&ins, a, "rdi");
        if item.is_none() || reg_slot(&ins, b, "rsi") != item { continue; }
        // The wrapper sets the click: the item goes in and comes out in another place, one of which may be the item's own.
        let (into, from) = (reg_slot(&ins, rest[0], "rdi"), reg_slot(&ins, rest[0], "rsi"));
        let pushed = reg_slot(&ins, rest[1], "rdx");
        if pushed != item && !(pushed.is_some() && pushed == into && from == item) { continue; }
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
        || !slot.is_some_and(|k| (0x30..=0x200).contains(&k) && k % 8 == 0) || !ops.contains(&("mov", "byte ptr [rbx + 0x18], 2")) {
        miss!("menu_chain_item_new {item_new:#x} is not an item constructor");
    }
    // push: copies the item onto the menu's list and moves the menu out
    let Some((b, e)) = s.lx_fn(push) else { miss!("menu_chain_push {push:#x}: no function") };
    let slot = slot.unwrap() as u64;
    let sizes = (b == push && e - b <= 0x140).then(|| chain_sizes(&s.disasm(b, e).unwrap_or_default())).flatten();
    let Some((item, menu)) = sizes.filter(|z| slot + 0x38 <= z.0) else { miss!("menu_chain_push {push:#x} is not a push onto the emoji menu's list") };
    if matches!(slot, 0x30 | 0x38) && (item, menu) != (slot + 0xb0, 0xb0) {
        miss!("menu_chain_push {push:#x} does not push {:#x}-byte items", slot + 0xb0);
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
    Ok(Emoji { build, item_new, icon, set_click, push, alloc, item, menu, slot })
}

/// The bytes push(out, menu, item) copies: an item's, by which it also multiplies the list's length, and the menu's.
fn chain_sizes(ins: &[Ins]) -> Option<(u64, u64)> {
    let mut by = ins.iter().filter(|x| x.mnemonic == "imul").filter_map(|x| x.op_str.rsplit_once(", ").and_then(|v| parse_int(v.1)));
    let item = by.next().filter(|_| by.next().is_none())?;
    let copied: BTreeSet<i64> = ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_prefix("edx, ").and_then(parse_int)).collect();
    let mut rest = copied.iter().filter(|&&n| n != item);
    let menu = *rest.next()?;
    (copied.contains(&item) && rest.next().is_none()).then_some((item as u64, menu as u64))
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
    // The finisher it hands that list to.
    let finish = one(vec_moves(s, build, &vecs)?, "menu_guild_finish (what the server menu hands its record list to)")?;
    let finish = guild_finish(s, build, finish, &here)?;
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
    Ok(Guild { build, items_grow, finish, item_new, click, size })
}

/// The finisher to take. Up to 2.0.102221 guild_menu.rs alone calls it. By 2.0.102237 other menus of records share
/// it, and the server menu gets there through a `jmp`: then the function the builder calls itself, once. The
/// runtime adds its items at the first call while the builder runs, so nothing the builder calls may lead to it.
fn guild_finish(s: &Scan, build: u64, finish: u64, here: &BTreeSet<u64>) -> R<u64> {
    let outside: Vec<u64> = s.call_sites(finish).into_iter().filter_map(|c| s.lx_fn(c)).map(|x| x.0).filter(|f| !here.contains(f)).collect();
    if outside.is_empty() { return Ok(finish); }
    let ins = body(s, build)?;
    let calls: Vec<u64> = ins.iter().filter_map(call_target).filter(|&t| thunk_target(s, t) == finish).collect();
    let [direct] = calls[..] else { miss!("menu_guild_finish {finish:#x}: called outside guild_menu.rs ({outside:x?}) and {} times by the builder", calls.len()) };
    let called = callees(s, build)?;
    let mut level = BTreeSet::from([direct]);
    for _ in 0..4 {
        level = level.iter().flat_map(|&f| [0xE8, 0xE9].map(|op| s.rel32_sites(op, f)).concat()).filter_map(|c| s.lx_fn(c)).map(|x| x.0).filter(|&f| f != build).collect();
        if let Some(f) = level.iter().find(|f| called.contains(f)) { miss!("menu_guild_finish {direct:#x}: the builder also gets there through {f:#x}"); }
    }
    Ok(direct)
}

/// Whether t is the server menu's record constructor for `size`-byte records, (out, id, len, &label) -> out; no
/// larger than a record's worth of stores.
fn record_ctor(s: &Scan, t: u64, size: u64) -> bool {
    let Some((b, e)) = s.lx_fn(t) else { return false };
    if b != t || e - b > 0x200 || size < 0x1d0 { return false; }
    s.disasm(b, e).is_ok_and(|ins| record_parts(&ins, size).is_some())
}

/// Where a record constructor puts (label, id): it keeps rdi and rcx in registers O and L first thing, then `movups
/// xmm0, [L]; movups [O + label], xmm0`, `movups [O + id], xmm0`, -1 in the eight bytes at O, and returns O. The label is
/// at +0x1b8 behind the id at +0x1a0; in a record of another size than the runtime knows, wherever the two are.
fn record_parts(ins: &[Ins], size: u64) -> Option<(i64, i64)> {
    let saved = |src: &str| ins.iter().take(8).find_map(|x| (x.mnemonic == "mov")
        .then(|| rmatch(&format!(r"^(r\w+), {src}$"), &x.op_str).map(|m| m[1].to_string())).flatten());
    let (o, l) = (saved("rdi")?, saved("rcx")?);
    let has = |mn: &str, op: String| ins.iter().any(|x| x.mnemonic == mn && x.op_str == op);
    let labels: BTreeSet<i64> = ins.windows(2).filter(|w| w[0].mnemonic == "movups" && w[0].op_str == format!("xmm0, xmmword ptr [{l}]")
        && w[1].mnemonic == "movups")
        .filter_map(|w| rmatch(&format!(r"xmmword ptr \[{o} \+ (0x[0-9a-f]+)\], xmm0$"), &w[1].op_str).and_then(|m| parse_int(&m[1]))).collect();
    let label = *labels.first().filter(|_| labels.len() == 1)?;
    if RECORDS.contains(&size) && label != 0x1b8 { return None; }
    (label + 0x18 <= size as i64 && has("movups", format!("xmmword ptr [{o} + {:#x}], xmm0", label - 0x18))
        && layout::writes(&layout::stores(ins, &o), 0, &[0xff; 8]) && has("mov", format!("rax, {o}")))
        .then_some((label, label - 0x18))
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
    Ok(Chan { channel_build: chan, gdm_build: gdm, items_grow: grow, finish, item_new_inner: first, size })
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

/// Which of the functions `to` a function hands a list on its stack to (`lea rsi, [rsp + D]; call C`).
fn handed_on(ins: &[Ins], to: &BTreeSet<u64>) -> BTreeSet<u64> {
    ins.iter().enumerate()
        .filter_map(|(j, x)| call_target(x).filter(|c| to.contains(c) && reg_slot(ins, j, "rsi").is_some()))
        .collect()
}

/// The user menu's per-kind builder by two of its strings: the only function with both, on every build from
/// 2.0.101989 on. In 2.0.102251 no panic Location of its file is left in it.
pub fn user_kind_by_strings(s: &Scan) -> R<u64> {
    let own = s.string_funcs("make-dm-owner");
    one(s.string_funcs("Mark As Read").intersection(&own).copied(), "menu_user_kind_build (\"Mark As Read\" and \"make-dm-owner\")")
}

fn user_menu(s: &Scan) -> R<User> {
    let kind = match builder(s, "discord-desktop-profile/src\\nav\\user_menu\\builders.rs", "Mark As Read", "menu_user_kind_build") {
        Err(_) => user_kind_by_strings(s)?,
        found => found?,
    };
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
    // The collector: what the user menu builder hands the list to (`lea rsi, [rsp + D]; call C`),
    // as the two other loops do (2.0.101989's per-kind builder collects its submenus with it too;
    // 2.0.101686's does not).
    let (Ok(m), Ok(g)) = (&members, &guild) else { miss!("user menu: the members page's and the server loop are not both known") };
    let common = &callees(s, *m)? & &callees(s, *g)?;
    let collectors = |f: u64| -> R<BTreeSet<u64>> { Ok(handed_on(&body(s, f)?, &common)) };
    let build = match items {
        // 2.0.102218: a page's own menu calls the list builder too, and hands the list back uncollected.
        Some(i) => {
            let mut own = BTreeSet::new();
            for f in callers_of(i) {
                if f != kind && !collectors(f)?.is_empty() { own.insert(f); }
            }
            one(own, "menu_user_build (the item list builder's caller that collects the list)")?
        }
        None => {
            if loops.len() != 3 { miss!("user menu: {} callers of the per-kind builder, not 3", loops.len()); }
            one(loops.iter().copied().filter(|f| f != m && f != g), "menu_user_build (the third loop over the kinds)")?
        }
    };
    let collect = one(collectors(build)?, "menu_user_collect (the list handed on by the user menu builder, collected as the other loops do)")?;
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

    fn code(lines: &str) -> Vec<Ins> {
        lines.lines().enumerate().map(|(k, l)| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: k as u64, size: 1, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }

    #[test]
    fn the_user_menu_hands_its_list_to_the_collector() {
        let to = BTreeSet::from([0x900]);
        let build = "lea rdi, [rsp + 0x20]\ncall 0x800\nlea rdi, [rsp + 0x38]\nlea rsi, [rsp + 0x20]\ncall 0x900\nret";
        assert_eq!(handed_on(&code(build), &to), to);
        // 2.0.102218's page with a menu of its own: the list goes back to its caller as it is.
        assert!(handed_on(&code("lea rdi, [rsp + 0x10]\ncall 0x800\nmovups xmm0, xmmword ptr [rsp + 0x10]\nmovups xmmword ptr [rbx], xmm0\nret"), &to).is_empty());
        assert!(handed_on(&code(&build.replace("lea rsi, [rsp + 0x20]", "mov rsi, r14")), &to).is_empty());
    }

    #[test]
    fn a_list_at_the_very_bottom_of_the_stack_is_slot_0() {
        let slot = |line: &str| list_slot(&code(line)[0]);
        assert_eq!((slot("lea rdi, [rsp + 8]"), slot("lea rdi, [rsp + 0x28]"), slot("mov rdi, rsp")), (Some(8), Some(0x28), Some(0)));
        assert_eq!((slot("mov rdi, rbx"), slot("lea rsi, [rsp + 8]"), slot("mov rdi, qword ptr [rsp + 8]")), (None, None, None));
    }

    #[test]
    fn a_push_multiplies_by_imul_or_by_lea_and_shl() {
        assert_eq!(scaled("rdi, [r14 + r14*4]", "rdi, 8"), Some(0x500));
        assert_eq!(scaled("rdi, [rax + rax*2]", "rdi, 0xa"), Some(0xc00));
        assert_eq!(scaled("rdi, [r14 + r13*4]", "rdi, 8"), None);
        assert_eq!(scaled("rsi, [r14 + r14*4]", "rdi, 8"), None);
        assert_eq!(scaled("rdi, [r14 + r14*4]", "rsi, 8"), None);
    }

    const RECORD: &str = "push r15\npush rbx\nmov r15, rcx\nmov rbx, rdi\nlea rdi, [rsp + 8]\ncall 0x100\nmovups xmm0, xmmword ptr [r15]\n\
        movups xmmword ptr [rbx + 0x200], xmm0\nmov rax, qword ptr [r15 + 0x10]\nmov qword ptr [rbx + 0x210], rax\n\
        movups xmm0, xmmword ptr [rsp + 8]\nmovups xmmword ptr [rbx + 0x1e8], xmm0\nmov rsi, 0xffffffffffffffff\nmov qword ptr [rbx], rsi\n\
        mov byte ptr [rbx + 0x4ec], 0\nmov rax, rbx\nret";

    #[test]
    fn a_records_label_and_id_come_from_its_constructor() {
        assert_eq!(record_parts(&code(RECORD), 0x500), Some((0x200, 0x1e8)));
        // A size the runtime knows has them where the runtime looks.
        assert_eq!(record_parts(&code(RECORD), 0x4b0), None);
        let old = RECORD.replace("0x200", "0x1b8").replace("0x1e8", "0x1a0");
        assert_eq!(record_parts(&code(&old), 0x4b0), Some((0x1b8, 0x1a0)));
        assert_eq!(record_parts(&code(&old.replace("[rbx], rsi", "[rbx], 0xffffffffffffffff")), 0x4b0), Some((0x1b8, 0x1a0)));
        assert_eq!(record_parts(&code(&RECORD.replace("[rbx], rsi", "[rbx], rax")), 0x500), None);
        assert_eq!(record_parts(&code(&RECORD.replace("0x1e8", "0x1d8")), 0x500), None);
        assert_eq!(record_parts(&code(&RECORD.replace("mov r15, rcx", "mov r15, rdx")), 0x500), None);
    }

    #[test]
    fn mark_as_read_stores_the_flipped_flag() {
        let read = "call 0x100\nxor al, 1\nlea rsi, [rsp + 0x40]\nmov byte ptr [rsi + 0x4ec], al\nxor al, 1\nmov byte ptr [rsp + 9], al";
        assert_eq!(flipped(&code(read)), BTreeSet::from([0x4ec]));
        assert!(flipped(&code(&read.replace("xor al, 1\nlea", "xor cl, 1\nlea"))).is_empty());
    }

    #[test]
    fn a_record_is_red_by_the_byte_it_gets_after_its_constructor() {
        let red = "call 0x100\nlea rsi, [rip + 0x500]\nlea rdi, [rsp + 0xb0]\nlea rcx, [rsp + 0x98]\nmov edx, 5\ncall 0x900\n\
            lea rsi, [rsp + 0xb0]\nmov byte ptr [rsi + 0x540], 2\ncall 0x100";
        assert_eq!(reds(&code(red), 0x900), BTreeSet::from([(0x502, 0x540)]));
        assert!(reds(&code(red), 0x800).is_empty());
        for (a, b) in [("0x540], 2", "0x540], 1"), ("lea rsi, [rsp + 0xb0]", "lea rsi, [rsp + 0xb8]"),    // not the look, another record
                       ("lea rsi, [rip + 0x500]\nlea rdi", "lea rdi"), ("mov byte ptr [rsi", "mov byte ptr [rbx")] {
            assert!(reds(&code(&red.replace(a, b)), 0x900).is_empty(), "{b}");
        }
    }

    #[test]
    fn the_emoji_menus_push_says_both_sizes() {
        let push = "mov edx, 0x130\nmov rsi, r15\ncall 0x100\nimul rdi, r12, 0x130\nmov edx, 0x130\ncall 0x100\nmov edx, 0xb8\nmov rdi, r14\ncall 0x100\nret";
        assert_eq!(chain_sizes(&code(push)), Some((0x130, 0xb8)));
        assert_eq!(chain_sizes(&code(&push.replace("mov edx, 0xb8\n", ""))), None);
        assert_eq!(chain_sizes(&code(&push.replace("r12, 0x130", "r12, 0x138"))), None);
        assert_eq!(chain_sizes(&code(&push.replace("ret", "mov edx, 0x10\nret"))), None);
    }

    #[test]
    fn set_click_hands_on_the_whole_slot() {
        let set = "mov r12, rdx\nmov rbx, rsi\nmov r14, rdi\nmov r13, qword ptr [rbx + 8]\nmov qword ptr [r13 + 0x100], r12\n\
            mov rax, qword ptr [rbx + 0x30]\nmov qword ptr [r14 + 0x30], rax\nmovups xmm0, xmmword ptr [rbx]\nmovups xmmword ptr [r14], xmm0\nret";
        assert_eq!(slot_size(&code(set)), Some(0x38));
        assert_eq!(slot_size(&code(&set.replace("[r14 + 0x30]", "[r14 + 0x28]"))), None);
    }

    #[test]
    fn the_second_icon_is_the_one_the_item_just_got() {
        let build = "mov word ptr [rdx + 8], 0x162\nmov qword ptr [rdx], 5\nlea rdi, [rsp + 0x310]\nlea rsi, [rsp + 0x110]\ncall 0x900\n\
            lea rax, [rsp + 0x378]\nlea rdx, [rsp + 0x178]\nmov rcx, qword ptr [rax + 0xa0]\nmov eax, 0xffff0162\nmov dword ptr [rdx + 0xc0], eax\n\
            mov word ptr [rdx + 0xc4], 0\ncall 0x100";
        assert_eq!(chain_icon_2(&code(build), 0x900), BTreeSet::from([0x128]));
        assert!(chain_icon_2(&code(build), 0x800).is_empty());
        assert!(chain_icon_2(&code(&build.replace("eax, 0xffff0162", "eax, 0xffff0163")), 0x900).is_empty());
        assert!(chain_icon_2(&code(&build.replace("mov eax,", "call 0x100\nmov eax,")), 0x900).is_empty());
        let whole = build.replace("mov eax, 0xffff0162\nmov dword ptr [rdx + 0xc0], eax", "mov dword ptr [rdx + 0xc0], 0xffff0162");
        assert_eq!(chain_icon_2(&code(&whole), 0x900), BTreeSet::from([0x128]));
    }

    const PICKER: &str = "cmp qword ptr [rsp + 0x20], -1\nsetne dl\nlea rdi, [rsp + 0x70]\nlea rsi, [rsp + 0xa8]\ncall 0x900\n\
        lea rdi, [rsp + 0x130]\nmov rsi, r14\ncall 0x100\njle 0x200\nmov rax, qword ptr [rsp + 0x80]\nlea rdx, [rsp + 0x130]\n\
        mov qword ptr [rdx + 0x10], rax\nmovups xmm0, xmmword ptr [rsp + 0x70]\nmovaps xmmword ptr [rdx], xmm0\n\
        mov rax, qword ptr [rsp + 0x30]\nmov qword ptr [rdx + 0x88], rax\nmovaps xmm0, xmmword ptr [rsp + 0x20]\n\
        movups xmmword ptr [rdx + 0x78], xmm0\nlea rax, [rsp + 0x18]\nmov qword ptr [rdx + 0xf0], rax\n\
        lea rdi, [rsp + 0x88]\nmov rsi, r13\ncall 0x800\nret";

    #[test]
    fn the_picker_hands_its_list_and_the_url_to_the_opener() {
        let got = |t: &str| handed_args(&code(t), 4);
        let args = got(PICKER).unwrap();
        assert_eq!((args.to, args.list, args.url, args.complete()), (0x800, 0x70, 0x20, true));
        assert!(!got(&PICKER.replace("[rdx + 0x78]", "[rdx + 0x90]")).unwrap().complete());
        assert!(!got(&PICKER.replace("mov qword ptr [rdx + 0x88], rax\n", "")).unwrap().complete());
        // another value than the one loaded from the list's slot
        assert!(!got(&PICKER.replace("lea rdx, [rsp + 0x130]\n", "lea rdx, [rsp + 0x130]\nxor eax, eax\n")).unwrap().complete());
        assert_eq!(got(&PICKER.replace("lea rax, [rsp + 0x18]", "je 0x200")), None);
        assert_eq!(got(&PICKER.replace("setne dl", "setne cl")), None);
        assert_eq!(got(&PICKER.replace("movaps xmmword ptr [rdx], xmm0\n", "")), None);
    }

    #[test]
    fn the_emoji_menus_click_compares_its_ids() {
        let click = "mov rbx, rdx\nmov r14, rdi\nmov rdi, rsi\ncall 0x100\nmovabs rcx, 0x657469726f766166\ncmp qword ptr [rax], rcx\n\
            movabs rcx, 0x2d65646f6d766564\nmovabs rcx, 0x616d692d79706f63\ncmp dword ptr [rax], 0x79706f63\nmovabs rcx, 0x69726f7661666e75\nret";
        assert!(compares(&code(click), &EMOJI_IDS) && id_second(&code(click)));
        assert!(!compares(&code(&click.replace("0x79706f63", "0x79706f64")), &EMOJI_IDS));
        assert!(!id_second(&code(&click.replace("rdi, rsi", "rdi, rdx"))));
        assert!(!id_second(&code(&format!("lea rsi, [rdi + 0x10]\n{click}"))));
    }

    #[test]
    fn a_records_icons_are_stored_in_it_and_in_its_copy() {
        let build = "lea rdi, [rsp + 0x48]\ncall 0x900\nlea rsi, [rsp + 0x48]\nmov word ptr [rsi + 0x4de], 0x259\ncall 0x100\n\
            lea r14, [rsp + 0x48]\nmov word ptr [r14 + 0x4de], r13w\nlea r15, [rsp + 0x548]\nmov rdi, r15\ncall 0x100\n\
            mov word ptr [r15 + 0x4e2], r13w\nret";
        assert_eq!(record_icons(&code(build), 0x900), (BTreeSet::from([0x4de]), BTreeSet::from([0x4e2])));
        assert_eq!(record_icons(&code(build), 0x800).0, BTreeSet::new());
        // a register that a call may have changed says nothing
        assert_eq!(record_icons(&code("lea rdi, [rsp + 0x48]\ncall 0x900\nmov word ptr [rdi + 0x4de], 0x259"), 0x900).0, BTreeSet::new());
    }
}
