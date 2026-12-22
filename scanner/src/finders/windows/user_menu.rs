//! Ports the user menu's finders (phxpatch.py: `_menu_grow`, `sym_menu_user_collect`,
//! `_user_menu_kinds`, `_user_menu_route`): the menu's builder and the function that collects its items,
//! by the two shapes Phoenix has had (runtime/ui/nav_menus.cpp).
use super::{calls_in, small};
use crate::dis::Ins;
use crate::finders::util::{parse_int, rmatch, Miss, Scan, DESKTOP, R};
use crate::miss;
use crate::patterns::{self, refers_to};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let part = |p: Option<u64>, which: &str| p.ok_or_else(|| Miss::Error(format!("user menu kinds: no {which} builder (expected two besides the list builder's caller)")));
    match name {
        "menu_user_build" => Ok(kinds(s)?.build),
        "menu_user_collect" => route(s).map(|x| x.1),
        "menu_user_kind_build" => Ok(kinds(s)?.kind),
        "menu_user_build_guild" => part(kinds(s)?.guild, "guild"),
        "menu_user_build_members" => part(kinds(s)?.members, "members"),
        _ => Err(Miss::Error(format!("the user menu group has no {name}"))),
    }
}

/// `_user_menu_route`: (1 if the menu is built kind by kind, the items' collector). 0: one builder
/// makes the whole menu and has a collector of its own (2.0.101321, 2.0.101652). 1: a list of item
/// kinds goes to a collector shared with the submenus (2.0.101989).
pub fn route(s: &Scan) -> R<(u64, u64)> {
    let r = s.memo("_user_menu_route", || match collect_in_builder(s) {
        Ok(f) => Ok((0, f)),
        Err(e) => match kinds(s) { Ok(k) => Ok((1, k.collect)), Err(e2) => miss!("{}; kinds: {}", e.msg(), e2.msg()) },
    })?;
    Ok(*r)
}

/// `_menu_fn`: a menu builder by its pattern, else by its anchor rule.
pub fn builder(s: &Scan, name: &str) -> R<u64> {
    patterns::symbol(s, name).or_else(|e| match patterns::by_anchor(s, name) {
        Some(Ok(f)) => Ok(f),
        Some(Err(why)) => miss!("{name} not found ({}; anchors: {})", e.msg(), why.msg()),
        None => miss!("{name} not found ({}; anchors: none)", e.msg()),
    })
}

/// `_grow_one_size`: the element size of a RawVec::grow_one, from its start; None for anything else.
fn grow_one_size(s: &Scan, f: u64) -> R<Option<u64>> {
    let Some((b, e)) = s.lx_fn(f).filter(|r| r.0 == f && r.1 - r.0 <= 0x60) else { return Ok(None) };
    let ins = s.disasm(b, e.min(b + 0x20))?;
    let is = |k: usize, m: &str, o: &str| ins[k].mnemonic == m && ins[k].op_str == o;
    if ins.len() < 5 || !is(0, "sub", "rsp, 0x28") || !is(1, "mov", "rdx, qword ptr [rcx]") || !is(3, "mov", "r8d, 1") || ins[2].mnemonic != "mov" { return Ok(None); }
    Ok(ins[2].op_str.strip_prefix("qword ptr [rsp + 0x20], ").and_then(parse_int).map(|n| n as u64))
}

/// An inline Vec::push: where its call of grow_one is among the function's instructions.
pub struct Push { pub at: usize, pub grow: u64, pub size: u64 }

/// `_push_sites`: the inline pushes in `f`: a call of a grow_one, then `imul r, r, size` of its element
/// size within 4 instructions.
pub fn pushes(s: &Scan, f: u64) -> R<Vec<Push>> {
    let ins = s.lx_body(f, None)?;
    let mut out = Vec::new();
    for (i, x) in ins.iter().enumerate() {
        let Some(grow) = calls_in(std::slice::from_ref(x)).next() else { continue };
        let strides = ins[i + 1..ins.len().min(i + 5)].iter().filter(|y| y.mnemonic == "imul").map(|y| y.op_str.split(", ").collect::<Vec<_>>());
        let Some(size) = strides.filter(|p| p.len() == 3).map(|p| parse_int(p[2])).next().flatten().map(|n| n as u64) else { continue };
        if (0x100..=0x800).contains(&size) && grow_one_size(s, grow)? == Some(size) { out.push(Push { at: i, grow, size }); }
    }
    Ok(out)
}

/// `_menu_small_callees`: the functions of at most 0x80 bytes these instructions call.
pub fn small_callees(s: &Scan, ins: &[Ins]) -> BTreeSet<u64> {
    calls_in(ins).filter(|&t| small(s, t, 0x80).is_some()).collect()
}

/// `_menu_grow`: the (grow_one, element size) of the item list the builders push to, themselves or in
/// a small push function they call. All must agree.
pub fn grow(s: &Scan, builders: &[&str]) -> R<(u64, u64)> {
    let mut found = BTreeSet::new();
    for name in builders {
        let f = builder(s, name)?;
        let mut funcs = small_callees(s, &s.lx_body(f, None)?);
        funcs.insert(f);
        for g in funcs { found.extend(pushes(s, g)?.iter().map(|p| (p.grow, p.size))); }
    }
    if found.len() != 1 { miss!("{}: expected 1 item list grow_one, found {found:x?}", builders.join("/")); }
    Ok(found.pop_first().unwrap())
}

/// `sym_menu_user_collect`: the callee the user menu's builder calls twice with the list's address in
/// rdx, called nowhere else, that steps by the item size.
fn collect_in_builder(s: &Scan) -> R<u64> {
    let (_, size) = grow(s, &["menu_channel_build", "menu_gdm_build"])?;
    let ins = s.lx_body(builder(s, "menu_user_build")?, None)?;
    let mut calls: BTreeMap<u64, usize> = BTreeMap::new();
    for w in ins.windows(3) {
        let Some(t) = calls_in(&w[2..]).next() else { continue };
        if w[..2].iter().any(|y| y.mnemonic == "lea" && y.op_str.starts_with("rdx, [rbp + ")) { *calls.entry(t).or_default() += 1; }
    }
    let mut cands = Vec::new();
    for t in calls.into_iter().filter(|c| c.1 == 2).map(|c| c.0) {
        let Some((b, e)) = s.lx_fn(t).filter(|r| r.0 == t && r.1 - r.0 <= 0x400) else { continue };
        let end = format!(", {size:#x}");
        if s.call_sites(t).len() == 2 && s.disasm(b, e)?.iter().any(|y| y.mnemonic == "imul" && y.op_str.ends_with(&end)) { cands.push(t); }
    }
    let [f] = cands[..] else { miss!("menu_user_collect: expected 1 collector, found {cands:x?}") };
    Ok(f)
}

/// The user menu built from a list of item kinds.
pub struct Kinds { pub build: u64, pub kind: u64, pub collect: u64, pub members: Option<u64>, pub guild: Option<u64> }

/// `_direct_callees`: what `f` calls; nothing where `f` is no function start.
fn callees(s: &Scan, f: u64) -> R<BTreeSet<u64>> {
    if s.lx_fn(f).is_none_or(|r| r.0 != f) { return Ok(BTreeSet::new()); }
    Ok(calls_in(&s.lx_body(f, None)?).collect())
}

/// `{img.func_of(c)[0] for c in _call_sites(img, f)}`.
fn callers(s: &Scan, f: u64) -> R<BTreeSet<u64>> { super::caller_funcs(s, f) }

/// `_user_menu_kinds_find`: the per-kind builder is builders.rs's function labelling "Mark As Read"; the
/// one it calls that calls it back builds the list; that one's other caller is the menu's builder,
/// which hands the list to the collector right after. The two other callers of the per-kind builder
/// are the server settings' members page and the server's user menu.
fn kinds(s: &Scan) -> R<Arc<Kinds>> {
    s.memo("_user_menu_kinds", || {
        let here = s.location_funcs_any(&format!("{DESKTOP}discord-desktop-profile/src\\nav\\user_menu\\builders.rs"));
        let labels: Vec<u64> = s.funcs_referencing("Mark As Read")?.into_iter().map(|f| f.0).filter(|f| here.contains(f)).collect();
        let [kind] = labels[..] else { miss!("user menu kinds: {} builders.rs functions label Mark As Read", labels.len()) };
        let mut items = Vec::new();
        for t in callees(s, kind)? { if callees(s, t)?.contains(&kind) { items.push(t); } }
        let [items] = items[..] else { miss!("user menu kinds: {items:x?} call the per-kind builder back") };
        let mut builds = callers(s, items)?;
        builds.remove(&kind);
        if builds.len() != 1 { miss!("user menu kinds: the list builder's callers {builds:x?}"); }
        let build = builds.pop_first().unwrap();
        let ins = s.lx_body(build, None)?;
        let calls = |x: &Ins, f: u64| calls_in(std::slice::from_ref(x)).next() == Some(f);
        let at: Vec<usize> = ins.iter().enumerate().filter(|(_, x)| calls(x, items)).map(|(i, _)| i).collect();
        let [at] = at[..] else { miss!("user menu kinds: {} list builds in the user menu builder", at.len()) };
        let slot = frame_slot(&ins, at, "rcx");
        let next = (at + 1..ins.len().min(at + 12)).find(|&j| ins[j].mnemonic == "call");
        let collect = next.filter(|&j| slot.is_some() && frame_slot(&ins, j, "rdx") == slot).and_then(|j| calls_in(&ins[j..=j]).next());
        let collect = match collect { Some(c) if callees(s, kind)?.contains(&c) => c, _ => miss!("user menu kinds: no collector takes the list right after it is built") };
        let mut out = Kinds { build, kind, collect, members: None, guild: None };
        let mut others = callers(s, kind)?;
        others.remove(&items);
        let mut members = Vec::new();
        for &f in &others {
            let mut page = false;
            for c in callers(s, f)? { page |= refers_to(s, c)?.iter().any(|r| r.starts_with("S:guild settings members")); }
            if page { members.push(f); }
        }
        if let ([m], 2) = (&members[..], others.len()) {
            let g = *others.iter().find(|f| *f != m).unwrap();
            if callees(s, *m)?.contains(&collect) && callees(s, g)?.contains(&collect) && hands_on_r8(s, g, kind)? { (out.members, out.guild) = (Some(*m), Some(g)); }
        }
        Ok(out)
    })
}

/// `_reg_slot`: D of the [rbp + D] that `reg` holds at instruction k, from a `lea` at most 15
/// instructions before it, perhaps through moves. None if a call or another write comes first.
pub fn frame_slot(ins: &[Ins], k: usize, reg: &str) -> Option<i64> {
    for j in (0..k).rev().take(15) {
        let x = &ins[j];
        if x.mnemonic == "call" { return None; }
        let Some(from) = x.op_str.strip_prefix(&format!("{reg}, ")) else { continue };
        return match x.mnemonic.as_str() {
            "lea" => from.strip_prefix("[rbp + ").and_then(|t| t.strip_suffix(']')).and_then(parse_int),
            "mov" if !from.is_empty() && from.chars().all(|c| c.is_ascii_alphanumeric()) => frame_slot(ins, j, from),
            _ => None,
        };
    }
    None
}

/// `_r8_some_to`: whether `f` builds Option{Some, its own r8} on its stack and passes it to `callee` as
/// r8: r8 kept in a callee-saved register at the start, then `mov [rbp + X], 1; mov [rbp + X + 8], R`
/// with R unchanged, and `lea r8, [rbp + X]` shortly before the call.
fn hands_on_r8(s: &Scan, f: u64, callee: u64) -> R<bool> {
    let ins = s.lx_body(f, None)?;
    let same = |r: &str, o: &str| o == r || if r.as_bytes()[1].is_ascii_digit() { o == format!("{r}d") } else { o == format!("e{}", &r[1..]) };
    let first = |x: &Ins| x.op_str.split(", ").next().unwrap_or("").to_string();
    let writes = |x: &Ins, r: &str| !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push") && same(r, &first(x));
    let mut copies: BTreeMap<String, usize> = BTreeMap::new();
    for (i, x) in ins.iter().enumerate().take(32) {
        let kept = x.op_str.strip_suffix(", r8").filter(|r| x.mnemonic == "mov" && matches!(*r, "rbx" | "rsi" | "rdi" | "r12" | "r13" | "r14" | "r15"));
        if let Some(r) = kept { copies.insert(r.to_string(), i); } else if x.mnemonic == "call" || writes(x, "r8") { break; }
    }
    let store = |x: &Ins| rmatch(r"qword ptr \[rbp \+ (0x[0-9a-f]+)\], (\w+)$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| (parse_int(&m[1]).unwrap(), m[2].to_string()));
    let mut slots = BTreeSet::new();
    for i in 1..ins.len().saturating_sub(1) {
        let (Some((at, tag)), Some((next, r))) = (store(&ins[i]), store(&ins[i + 1])) else { continue };
        let before = &ins[i - 1];
        let one = tag == "1" || (before.mnemonic == "mov" && before.op_str.ends_with(", 1") && before.op_str.matches(", ").count() == 1 && tag.starts_with('r') && tag.len() > 1 && same(&tag, &first(before)));
        let Some(&copied) = copies.get(&r).filter(|&&c| c < i) else { continue };
        if one && next == at + 8 && !ins[copied + 1..=i].iter().any(|y| writes(y, &r)) { slots.insert(format!("r8, [rbp + {at:#x}]")); }
    }
    for (j, x) in ins.iter().enumerate() {
        if x.mnemonic != "lea" || !slots.contains(&x.op_str) { continue; }
        for y in &ins[j + 1..ins.len().min(j + 7)] {
            if y.mnemonic == "call" { if calls_in(std::slice::from_ref(y)).next() == Some(callee) { return Ok(true); } break; }
            if writes(y, "r8") { break; }
        }
    }
    Ok(false)
}
