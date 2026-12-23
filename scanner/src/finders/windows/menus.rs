//! Ports the finders of the other context menus (phxpatch.py; runtime/ui/nav_menus.cpp): the channel,
//! group DM and server menus, whose builders push records onto a list, the emoji picker's menu, built
//! as a chain, and the role menu. All work from the builders and what those do with their items.
use super::user_menu::{builder, frame_slot, grow, small_callees, pushes};
use super::{callee, calls_in, has, int0, is, naming, ranked, small};
use crate::dis::Ins;
use crate::finders::util::{one, parse_int, rmatch, rsearch, Miss, Scan, DESKTOP, R};
use crate::{miss, refuse};
use crate::patterns::same_instructions;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    const LISTS: &[&str] = &["menu_channel_build", "menu_gdm_build"];
    const SERVER: &[&str] = &["menu_guild_build"];
    match name {
        "menu_items_grow" => grow(s, LISTS).map(|x| x.0),
        "menu_guild_items_grow" => grow(s, SERVER).map(|x| x.0),
        "menu_item_new_inner" => item_new_inner(s, LISTS),
        "menu_finish" => finisher(s, LISTS),
        "menu_guild_finish" => finisher(s, SERVER),
        "menu_guild_item_new" => guild_item_new(s, SERVER),
        "menu_guild_click" => guild_click(s),
        "menu_emoji_build" => emoji_build_checked(s),
        "menu_chain_item_new" => Ok(chain(s)?.item_new),
        "menu_chain_icon" => Ok(chain(s)?.icon),
        "menu_chain_push" => Ok(chain(s)?.push),
        "menu_chain_set_click" => Ok(chain(s)?.set_click),
        "menu_role_item" => Ok(role(s)?.0),
        "menu_role_open" => Ok(role(s)?.1),
        "menu_profile_actions_build" => profile_actions_build(s),
        _ => Err(Miss::Error(format!("the menus group has no {name}"))),
    }
}

/// `sym_menu_profile_actions_build`: the profile's "..." menu, the one function of user_menu.rs naming
/// full_profile_overflow_menu, with one caller.
fn profile_actions_build(s: &Scan) -> R<u64> {
    let here = s.location_funcs_any(&format!("{DESKTOP}discord-desktop-profile/src\\nav\\user_menu.rs"));
    let hits: Vec<u64> = s.funcs_referencing("full_profile_overflow")?.into_iter().map(|f| f.0).filter(|f| here.contains(f)).collect();
    let [f] = hits[..] else { miss!("menu_profile_actions_build: {} user_menu.rs functions name full_profile_overflow", hits.len()) };
    if s.call_sites(f).len() != 1 { miss!("menu_profile_actions_build: expected 1 caller"); }
    Ok(f)
}

// ---------------------------------------------------------------- the pushed records

/// `_is_item_ctor`: a constructor writing a `size`-byte item: closure data at +0x10, its vtable at
/// +0x18, the item's body copied to +0x20.
fn is_item_ctor(s: &Scan, f: u64, size: u64) -> R<bool> {
    let Some((b, e)) = small(s, f, 0x100) else { return Ok(false) };
    let ins = s.disasm(b, e)?;
    let body = size - 0x30;
    let copies = has(&ins, "mov", |o| o == format!("ecx, {body:#x}") || o == format!("r8d, {body:#x}"));
    let vtable = ins.windows(2).any(|w| w[0].mnemonic == "lea" && w[0].op_str.contains("[rip + ") && w[1].mnemonic == "mov" && w[1].op_str.contains("+ 0x18], "));
    Ok(copies && vtable && has(&ins, "lea", |o| o.ends_with(" + 0x20]")) && has(&ins, "mov", |o| o.starts_with("qword ptr [r") && o.contains("+ 0x10], r")))
}

/// `_rc_u64_new`: Rc::new(u64): an 0x18-byte box with the value at +0x10.
fn is_rc_u64_new(s: &Scan, f: u64) -> R<bool> {
    let Some((b, e)) = small(s, f, 0x60) else { return Ok(false) };
    let ins = s.disasm(b, e)?;
    Ok(has(&ins, "mov", |o| o == "ecx, 0x18" || o == "edx, 0x18") && has(&ins, "mov", |o| o == "qword ptr [rax + 0x10], rsi") && has(&ins, "mov", |o| o == "qword ptr [rax + 8], rcx"))
}

/// `sym_menu_item_new_inner`: the constructor of an item whose click captures a u64, as the channel
/// menu calls it: itself, or through a wrapper (2.0.101321). There is one copy per closure type, the
/// same but for the vtable, and any will do.
fn item_new_inner(s: &Scan, builders: &[&str]) -> R<u64> {
    let (_, size) = grow(s, builders)?;
    let u64_ctor = |f: u64| -> R<bool> {
        if !is_item_ctor(s, f, size)? { return Ok(false); }
        for c in calls_in(&s.lx_body(f, None)?) { if is_rc_u64_new(s, c)? { return Ok(true); } }
        Ok(false)
    };
    let mut cands = BTreeSet::new();
    for t in calls_in(&s.lx_body(builder(s, "menu_channel_build")?, None)?) {
        if u64_ctor(t)? { cands.insert(t); continue; }
        let Some((b, e)) = small(s, t, 0x30) else { continue };
        let ins = s.disasm(b, e)?;
        if !has(&ins, "mov", |o| o == "qword ptr [rsp + 0x20], r8") || !has(&ins, "xor", |o| o == "r8d, r8d") { continue; }
        if let [inner] = calls_in(&ins).collect::<Vec<_>>()[..] { if u64_ctor(inner)? { cands.insert(inner); } }
    }
    let cands: Vec<u64> = cands.into_iter().collect();
    if cands.is_empty() || !cands.iter().all(|&c| same_instructions(s, cands[0], c)) {
        miss!("menu_item_new_inner: expected 1 u64 item constructor in the channel menu, found {cands:x?}");
    }
    Ok(cands[0])
}

/// D of an operand `<prefix>[rbp + D]`.
fn rbp_slot(op: &str, prefix: &str) -> Option<i64> { op.strip_prefix(prefix)?.strip_prefix("[rbp + ")?.strip_suffix(']').and_then(parse_int) }

/// `_vec_moves`: the calls that get a Vec moved into a temporary as their second argument, as (the
/// Vec's slot, the function, thunks followed).
fn vec_moves(s: &Scan, ins: &[Ins]) -> R<Vec<(i64, u64)>> {
    let mut out = Vec::new();
    for i in 4..ins.len() {
        // mov rax, [rbp + V + 0x10]; lea rdx, [rbp + T]; mov [rdx + 0x10], rax; movups xmm0, [rbp + V]; movaps [rdx], xmm0
        if !is(&ins[i], "movaps", "xmmword ptr [rdx], xmm0") || ins[i - 1].mnemonic != "movups" { continue; }
        let Some(v) = rbp_slot(&ins[i - 1].op_str, "xmm0, xmmword ptr ") else { continue };
        if ins[i - 2].op_str != "qword ptr [rdx + 0x10], rax" || !ins[i - 3].op_str.starts_with("rdx, ") || rbp_slot(&ins[i - 4].op_str, "rax, qword ptr ") != Some(v + 0x10) { continue; }
        let call = ins[i + 1..ins.len().min(i + 9)].iter().find(|y| y.mnemonic == "call");
        let Some(f) = call.and_then(callee) else { continue };
        let first = s.disasm(f, f + 8)?;
        let through = first.first().filter(|x| x.mnemonic == "jmp" && x.op_str.starts_with("0x")).and_then(|x| parse_int(&x.op_str));
        out.push((v, through.map_or(f, |t| t as u64)));
    }
    Ok(out)
}

/// `_menu_finisher`: the function each builder hands its item list to. Where a builder pushes inline,
/// only moves of the list it pushes to count.
fn finisher(s: &Scan, builders: &[&str]) -> R<u64> {
    let mut found: Option<BTreeSet<u64>> = None;
    for name in builders {
        let f = builder(s, name)?;
        let ins = s.lx_body(f, None)?;
        let lists: BTreeSet<i64> = pushes(s, f)?.iter().filter(|p| p.at > 0 && ins[p.at - 1].mnemonic == "lea").filter_map(|p| rbp_slot(&ins[p.at - 1].op_str, "rcx, ")).collect();
        let got: BTreeSet<u64> = vec_moves(s, &ins)?.into_iter().filter(|m| lists.is_empty() || lists.contains(&m.0)).map(|m| m.1).collect();
        found = Some(match found { Some(f) => &f & &got, None => got });
    }
    let found = found.unwrap_or_default();
    if found.len() != 1 { miss!("{}: expected 1 finishing function, found {found:x?}", builders.join("/")); }
    Ok(found.into_iter().next().unwrap())
}

/// `sym_menu_guild_item_new`: the server menu's record constructor, the function most pushed records
/// come from: the call that writes the record a push copies, following copies of it.
fn guild_item_new(s: &Scan, builders: &[&str]) -> R<u64> {
    let f = builder(s, builders[0])?;
    let (_, size) = grow(s, builders)?;
    let ins = s.lx_body(f, None)?;
    let length = |k: usize, regs: &[&str]| ins[k.saturating_sub(4)..k].iter().any(|z| regs.iter().any(|r| z.op_str == format!("{r}, {size:#x}")));
    let mut records = Vec::new();   // (a push's place, the slot of the record it copies)
    for p in pushes(s, f)? {
        // inline: ..; mov r8d, size; call memcpy (rdx: the record)
        let Some(j) = (p.at + 1..ins.len().min(p.at + 12)).find(|&j| ins[j].mnemonic == "call") else { continue };
        if length(j, &["r8d"]) { records.extend(frame_slot(&ins, j, "rdx").map(|y| (p.at, y))); }
    }
    if records.is_empty() {   // a push function (2.0.101321)
        let mut push = BTreeSet::new();
        for g in small_callees(s, &ins) { if !pushes(s, g)?.is_empty() { push.insert(g); } }
        for (i, x) in ins.iter().enumerate() {
            if callee(x).is_some_and(|t| push.contains(&t)) { records.extend(frame_slot(&ins, i, "rdx").map(|y| (i, y))); }
        }
    }
    let mut counts: BTreeMap<u64, usize> = BTreeMap::new();
    for (i, mut y) in records {
        for k in (i.saturating_sub(80) + 1..i).rev() {
            let x = &ins[k];
            let copies = length(k, &["r8d", "ecx"]);
            if x.mnemonic == "rep movsb" || x.mnemonic == "movsb" || x.op_str.starts_with("byte ptr [rdi], byte ptr [rsi]") {
                if copies && frame_slot(&ins, k, "rdi") == Some(y) {
                    match frame_slot(&ins, k, "rsi") { Some(from) => y = from, None => break }
                }
                continue;
            }
            let Some(t) = callee(x) else { continue };
            if frame_slot(&ins, k, "rcx") != Some(y) { continue; }
            if copies {   // memcpy(&record, &other, size)
                match frame_slot(&ins, k, "rdx") { Some(from) => { y = from; continue; } None => break }
            }
            *counts.entry(t).or_default() += 1;
            break;
        }
    }
    let top = ranked(counts);
    if top.is_empty() || top[0].0 < 5 || (top.len() > 1 && top[0].0 < 2 * top[1].0) { miss!("menu_guild_item_new: no dominant record constructor: {:x?}", &top[..top.len().min(4)]); }
    Ok(top[0].1)
}

/// `sym_menu_guild_click`: the server menu's click dispatcher, the one function using both id prefixes.
fn guild_click(s: &Scan) -> R<u64> {
    let both = &naming(s, "move-to-folder-")? & &naming(s, "guild-notify-")?;
    if both.len() != 1 { miss!("menu_guild_click: expected 1 function using both id prefixes, found {both:x?}"); }
    Ok(both.into_iter().next().unwrap())
}

// ---------------------------------------------------------------- the emoji picker's menu

/// `_EMOJI_FAVORITE`, `_EMOJI_COPY`: the emoji picker menu's own labels and action ids (not the
/// sticker ones, not the analytics name only some builders log). A builder of that menu has some of
/// both groups; the message menu's reaction items have one group each.
const EMOJI_FAVORITE: &[&str] = &["Favorite Emoji", "Unfavorite Emoji", "FAVORITE_EMOJI", "UNFAVORITE_EMOJI"];
const EMOJI_COPY: &[&str] = &["Copy Emoji ID", "Copy Emoji Image Link", "COPY_ID_EMOJI", "COPY_EMOJI_IMAGE_LINK"];

/// How many of `texts` each function references (sites outside any function are skipped).
fn label_counts(s: &Scan, texts: &[&str]) -> BTreeMap<u64, usize> {
    let mut got: BTreeMap<u64, usize> = BTreeMap::new();
    for t in texts {
        let fs: BTreeSet<u64> = s.strings(t).into_iter().take(64).flat_map(|at| s.refs(at)).filter_map(|site| s.lx_fn(site).map(|f| f.0)).collect();
        for f in fs { *got.entry(f).or_default() += 1; }
    }
    got
}

/// `_emoji_menu_builders`: functions with at least two of each group, called or jumped to from somewhere.
pub fn emoji_menu_builders(s: &Scan) -> Vec<u64> {
    let (fav, copy) = (label_counts(s, EMOJI_FAVORITE), label_counts(s, EMOJI_COPY));
    fav.iter().filter(|&(f, &n)| n >= 2 && copy.get(f).copied().unwrap_or(0) >= 2).map(|(&f, _)| f)
        .filter(|&f| !s.call_sites(f).is_empty() || !s.rel32_sites(0xE9, f).is_empty()).collect()
}

/// `_emoji_build_uncached`: the one emoji menu builder, which its pattern (where it fits) must agree on.
/// 2.0.101989 has two: the old chain builder (still called) and a new one making the server menu's kind of record, which Cinder can't fill yet.
/// Which one a picker uses can't be told from the code, so with two (or none) it is refused.
fn pick_emoji_build(builders: &[u64], pattern: Option<u64>) -> R<u64> {
    let list = builders.iter().map(|b| format!("{b:#x}")).collect::<Vec<_>>().join(", ");
    match (builders, pattern) {
        ([f], None) => Ok(*f),
        ([f], Some(p)) if p == *f => Ok(*f),
        _ => refuse!("menu_emoji_build: the emoji menu is built by {} functions ({}){}: which one the picker uses is not known",
            builders.len(), if list.is_empty() { "none".to_string() } else { list },
            pattern.map(|p| format!(", its pattern fits {p:#x}")).unwrap_or_default()),
    }
}

/// `_emoji_build`, once per scan.
fn emoji_build(s: &Scan) -> R<u64> {
    s.memo("_emoji_build", || pick_emoji_build(&emoji_menu_builders(s), crate::patterns::symbol(s, "menu_emoji_build").ok())).map(|f| *f)
}

/// `sym_menu_emoji_build`: the builder, only if it builds the chain the runtime fills (a refusal, so no
/// anchor rule stands in for it).
pub fn emoji_build_checked(s: &Scan) -> R<u64> {
    let f = emoji_build(s)?;
    chain(s).map_err(|e| Miss::Refused(e.msg().to_string()))?;
    Ok(f)
}

struct Chain { item_new: u64, icon: u64, push: u64, set_click: u64 }

/// `_chain_fns`: each item of the emoji picker's menu is made with item_new, given an icon and a click,
/// and pushed, one call after another on the same slots.
fn chain(s: &Scan) -> R<Arc<Chain>> {
    s.memo("_chain_fns", || {
        let ins = s.lx_body(emoji_build(s)?, None)?;
        let mut items: Vec<[u64; 4]> = Vec::new();   // item_new, icon, the click's wrapper, push
        for (i, _) in ins.iter().enumerate().filter(|(_, x)| is(x, "mov", "qword ptr [r8], 5")) {
            let call = |mut r: std::ops::Range<usize>| r.find(|&k| ins[k].mnemonic == "call");
            let (Some(a), Some(b)) = ((i.saturating_sub(7)..i).rev().find(|&k| ins[k].mnemonic == "call"), call(i + 1..ins.len().min(i + 10))) else { continue };
            let end = ins.len().min(b + 40);
            let Some(c) = call(b + 1..end) else { continue };
            let Some(d) = call(c + 1..end) else { continue };
            let (Some(new), Some(icon), Some(click), Some(push)) = (callee(&ins[a]), callee(&ins[b]), callee(&ins[c]), callee(&ins[d])) else { continue };
            let item = frame_slot(&ins, a, "rcx");
            if item.is_some() && frame_slot(&ins, b, "rdx") == item && frame_slot(&ins, d, "r8") == item { items.push([new, icon, click, push]); }
        }
        // one item (Favorite) comes from another constructor; the icon and push functions are shared
        let mut news: BTreeMap<u64, usize> = BTreeMap::new();
        for x in &items { *news.entry(x[0]).or_default() += 1; }
        let shared: BTreeSet<(u64, u64)> = items.iter().map(|x| (x[1], x[3])).collect();
        let (n, item_new) = ranked(news).first().copied().unwrap_or((0, 0));
        if items.len() < 2 || n < 2 || shared.len() != 1 { miss!("menu_emoji_build: expected one item_new/icon/push chain, found {items:x?}"); }
        let (icon, push) = shared.into_iter().next().unwrap();
        items.retain(|x| x[0] == item_new);

        // push rsi; sub rsp, 0x20; mov rsi, rcx; add rcx, SLOT; call the element's constructor; .. tag 2 at +0x18
        let head = s.disasm(item_new, item_new + 0x40)?;
        let slot = head.get(3).filter(|x| x.mnemonic == "add").and_then(|x| x.op_str.strip_prefix("rcx, ")).and_then(parse_int);
        let starts = head.len() > 4 && is(&head[0], "push", "rsi") && is(&head[1], "sub", "rsp, 0x20") && is(&head[2], "mov", "rsi, rcx");
        let Some(slot @ (0x30 | 0x38)) = slot.filter(|_| starts && has(&head, "mov", |o| o == "byte ptr [rsi + 0x18], 2")) else { miss!("menu_chain_item_new: {item_new:#x} is not an item constructor") };
        // push copies the item (0xb0 bytes past the slot) onto the menu's list and moves the 0xb0-byte menu out
        let size = slot + 0xb0;
        let pushes = match small(s, push, 0x140) {
            Some((b, e)) => { let ins = s.disasm(b, e)?; has(&ins, "imul", |o| o.ends_with(&format!(", {size:#x}"))) && has(&ins, "mov", |o| o == "ecx, 0xb0" || o == "r8d, 0xb0") }
            None => false,
        };
        if !pushes { miss!("menu_chain_push: {push:#x} does not push {size:#x}-byte items"); }
        if small(s, icon, 0x200).is_none() { miss!("menu_chain_icon: {icon:#x} is not a small function"); }
        let mut clicks = BTreeSet::new();
        for x in &items { clicks.extend(set_click_in(s, x[2], true)?); }
        if clicks.len() != 1 { miss!("menu_chain_set_click: expected 1, found {clicks:x?}"); }
        let set_click = clicks.pop_first().unwrap();
        let (b, e) = s.func_of(set_click)?;
        if b != set_click { refuse!("menu_chain_set_click: {set_click:#x} does not keep its result's address"); }
        check_set_click(set_click, &s.disasm(b, e)?)?;
        Ok(Chain { item_new, icon, push, set_click })
    })
}

/// `_check_set_click`: refused unless set_click writes exactly the 0x38 bytes of an item's slot to its result,
/// which is the room the runtime gives it. It writes only there (one register, kept from rcx), to its own frame
/// and to the element's click (+0x100, +0x108), and hands its result's address to nobody else.
fn check_set_click(f: u64, ins: &[Ins]) -> R<()> {
    let kept: Vec<&str> = ins.iter().take(12).filter(|x| x.mnemonic == "mov" && !x.op_str.contains('[')).filter_map(|x| x.op_str.strip_suffix(", rcx")).collect();
    let [out] = kept[..] else { refuse!("menu_chain_set_click: {f:#x} does not keep its result's address") };
    let mut wrote = BTreeSet::new();
    for (k, x) in ins.iter().enumerate() {
        let (m, o) = (x.mnemonic.as_str(), x.op_str.as_str());
        if m == "call" && !ins[k.saturating_sub(3)..k].iter().any(|y| (y.mnemonic == "lea" || y.mnemonic == "mov") && y.op_str.starts_with("rcx, ")) {
            refuse!("menu_chain_set_click: its result's address may still be in rcx at a call");
        }
        let to = if m.starts_with("mov") { rmatch(r"(\w+) ptr \[(\w+)(?: \+ (0x[0-9a-f]+|\d+))?\], ", o) } else { None };
        if let Some(to) = to {
            let at = to.get(3).map_or(Some(0), |v| int0(v.as_str())).unwrap_or(u32::MAX as u64);
            if &to[2] == out {
                let n = match &to[1] { "xmmword" => 16, "qword" => 8, "dword" => 4, "word" => 2, "byte" => 1, _ => 0x1000 };
                wrote.extend(at..at + n);
                continue;
            }
            if at != 0x100 && at != 0x108 {
                if &to[2] != "rbp" && &to[2] != "rsp" { refuse!("menu_chain_set_click: an unknown write, {m} {o}"); }
                continue;
            }
        }
        let known = (m == "mov" && (o == format!("{out}, rcx") || o == format!("rax, {out}"))) || ((m == "push" || m == "pop") && o == out);
        if !known && rsearch(&format!(r"\b{out}\b"), o).is_some() { refuse!("menu_chain_set_click: its result's address goes elsewhere, {m} {o}"); }
    }
    if !wrote.iter().copied().eq(0..0x38) { refuse!("menu_chain_set_click: writes {:#x} bytes to its result, not 0x38", wrote.len()); }
    Ok(())
}

/// set_click(out, slot, rc, vtable): what an item's click wrapper calls, itself or one call `deeper`,
/// with the closure's vtable in r9, and that checks for the boxed element (tag 0x1a) first.
fn set_click_in(s: &Scan, wrapper: u64, deeper: bool) -> R<BTreeSet<u64>> {
    let (b, e) = s.func_of(wrapper)?;
    let ins = s.disasm(b, e)?;
    let mut found = BTreeSet::new();
    for (k, y) in ins.iter().enumerate() {
        let Some(t) = callee(y) else { continue };
        if has(&ins[k.saturating_sub(4)..k], "lea", |o| o.starts_with("r9, [rip + ")) {
            let head = s.disasm(t, t + 0x40)?;
            if has(&head[..head.len().min(12)], "cmp", |o| o == "byte ptr [rdx], 0x1a") { found.insert(t); }
        } else if deeper && e - b < 0x400 {
            found.extend(set_click_in(s, t, false)?);
        }
    }
    Ok(found)
}

// ---------------------------------------------------------------- the role menu

/// `_role_fns`: (role_item(out, role id), what opens a menu with it): role_item uses the label "Copy
/// Role ID" stored right before its id; its one caller moves the item into a Vec and opens the menu
/// with the next call, which takes the click position in xmm2 and xmm3 and the Vec as 5th argument.
fn role(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_role_fns", || {
        let mut users = BTreeSet::new();
        for r in s.strings("Copy Role IDCOPY_ID_ROLE").into_iter().flat_map(|h| s.refs(h)) { users.insert(s.func_of(r)?.0); }
        let mut found = Vec::new();
        for item in users {
            let [site] = s.call_sites(item)[..] else { continue };
            let (b, e) = s.func_of(site)?;
            let ins = s.disasm(b, e)?;
            let Some(k) = ins.iter().position(|y| y.address == site) else { continue };
            let opens = (k + 1..ins.len().min(k + 40)).find_map(|j| {
                let before = &ins[j.saturating_sub(4)..j];
                let position = |x: &str| has(before, "movaps", |o| o.split(", ").next() == Some(x));
                let fifth = ins[j.saturating_sub(8)..j].iter().any(|z| z.op_str.starts_with("qword ptr [rsp + 0x20], "));
                callee(&ins[j]).filter(|_| position("xmm2") && position("xmm3") && fifth)
            });
            found.extend(opens.map(|o| (item, o)));
        }
        one(found.iter().copied(), "role").map_err(|_| Miss::Error(format!("menu_role_item: expected 1 role item opened as a menu, found {found:x?}")))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // as test_emoji_menu_build.py
    #[test]
    fn one_emoji_menu_builder_or_none() {
        assert_eq!(pick_emoji_build(&[0x5000], None).ok(), Some(0x5000));
        assert_eq!(pick_emoji_build(&[0x5000], Some(0x5000)).ok(), Some(0x5000));
        for (b, p, why) in [(&[0x5000u64, 0x9000][..], None, "built by 2 functions (0x5000, 0x9000)"),
                            (&[][..], None, "built by 0 functions (none)"),
                            (&[0x5000][..], Some(0x6000), "its pattern fits 0x6000")] {
            match pick_emoji_build(b, p) {
                Err(Miss::Refused(m)) => assert!(m.contains(why), "{m}"),
                r => panic!("{b:x?} {p:x?}: {r:?}"),
            }
        }
    }

    // as test_set_click.py: the known code, shortened
    const CODE: &str = "push rbp; push rsi; mov rsi, rcx; mov qword ptr [rbp - 0x30], r8; cmp byte ptr [rdx], 0x1a; dec qword ptr [rax]; lea rcx, [rax + 0x100]; call 0xa7226e0; \
mov qword ptr [rcx + 0x100], rax; mov qword ptr [rcx + 0x108], rax; mov rax, qword ptr [rcx + 0x30]; mov qword ptr [rsi + 0x30], rax; movups xmm2, xmmword ptr [rcx + 0x20]; \
movups xmmword ptr [rsi + 0x20], xmm2; movups xmmword ptr [rsi + 0x10], xmm1; movups xmmword ptr [rsi], xmm0; mov rax, rsi; pop rsi; ret";

    fn check(code: &str) -> R<()> {
        let ins: Vec<Ins> = code.split("; ").map(|l| { let (m, o) = l.split_once(' ').unwrap_or((l, "")); Ins { address: 0, size: 1, mnemonic: m.into(), op_str: o.into() } }).collect();
        check_set_click(0x1000, &ins)
    }

    #[test]
    fn set_click_writes_an_items_slot_and_nothing_else() {
        assert!(check(CODE).is_ok());
        for (old, new) in [
            ("mov rax, rsi", "mov qword ptr [rsi + 0x38], rax; mov rax, rsi"),   // a larger slot
            ("[rsi + 0x10], xmm1", "[rsi + 0x40], xmm1"),
            ("mov qword ptr [rsi + 0x30], rax; ", ""),                          // a smaller one
            ("mov rax, rsi", "mov rcx, rsi; call 0x5000; mov rax, rsi"),         // another function writes
            ("lea rcx, [rax + 0x100]; ", ""),
            ("mov rax, rsi", "lea rdx, [rsi + 0x38]; mov rax, rsi"),
            ("movups xmmword ptr [rsi], xmm0", "movups xmmword ptr [rdi], xmm0"), // not to its result
            ("mov rsi, rcx; ", ""),
        ] {
            assert!(CODE.contains(old), "{old}");
            assert!(matches!(check(&CODE.replace(old, new)), Err(Miss::Refused(_))), "{old} -> {new}");
        }
    }
}
