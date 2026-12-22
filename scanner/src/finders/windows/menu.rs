//! Ports the message context menu finders (phxpatch.py): the function that builds one menu item and
//! the one that collects a group of them (runtime/core/context_menu.cpp).
use super::has;
use crate::dis::Ins;
use crate::finders::util::{rmatch, Miss, Scan, R};
use crate::miss;
use std::collections::BTreeMap;
use std::sync::Arc;

/// Only the menu items' ids start this way.
const IDS: &str = "add-reactionreactions";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "message_menu_item" => item(s),
        "message_menu_entry_item" => entry_item(s),
        "message_menu_next" => next(s),
        "message_menu_collect" => match collect_pairs(s) { Err(Miss::Refused(_)) => collect_entries(s), r => r },
        _ => Err(Miss::Error(format!("the message menu has no {name}"))),
    }
}

/// `(out, &ctx, &entry)`: a builder's instructions up to its jump table.
fn head(s: &Scan, f: u64) -> R<Vec<Ins>> {
    let mut ins = s.lx_body(f, Some(0x80))?;
    if let Some(k) = ins.iter().position(|x| x.mnemonic == "jmp") { ins.truncate(k); }
    Ok(ins)
}

fn reads_ctx(ins: &[Ins]) -> bool { has(ins, "mov", |o| rmatch(r"r\w+, qword ptr \[rdx\]$", o).is_some()) }
fn reads_entry(ins: &[Ins]) -> bool { has(ins, "movzx", |o| o.ends_with("byte ptr [r8]")) }

/// `sym_message_menu_item`: the builder that takes an entry's (kind, flag) by value. Refused where
/// it takes the entry by reference (2.0.101989): that is `entry_item`.
fn item(s: &Scan) -> R<u64> {
    let r = s.memo("sym_message_menu_item", || {
        let mut funcs: Vec<Option<u64>> = s.strings(IDS).into_iter().flat_map(|t| s.refs(t)).map(|r| s.lx_fn(r).map(|f| f.0)).collect();
        funcs.sort();
        funcs.dedup();
        let [f] = funcs[..] else { miss!("message_menu_item: expected 1 function using the menu item ids, found {}", funcs.len()) };
        let by_reference = "the builder takes its 16-byte menu entry by reference (2.0.101989): see message_menu_entry_item";
        let Some(f) = f else { return Err(Miss::Refused(format!("message_menu_item: the item ids are in a leaf (kind -> id), {by_reference}"))) };
        if reads_entry(&head(s, f)?) { return Err(Miss::Refused(format!("message_menu_item: {by_reference}"))); }
        Ok(f)
    })?;
    Ok(*r)
}

/// `sym_message_menu_entry_item`: the one caller of the leaf that gives an entry's id (`movzx eax, byte
/// ptr [rcx]; lea rdx, [table]` just before it uses the ids).
fn entry_item(s: &Scan) -> R<u64> {
    let r = s.memo("sym_message_menu_entry_item", || {
        let mut leaves = Vec::new();
        for r in s.strings(IDS).into_iter().flat_map(|t| s.refs(t)) {
            let lo = r.saturating_sub(0x80);
            if let Some(i) = s.img.read(lo, r - lo).windows(6).rposition(|w| w == b"\x0f\xb6\x01\x48\x8d\x15") { leaves.push(lo + i as u64); }
        }
        leaves.sort();
        leaves.dedup();
        let [leaf] = leaves[..] else { miss!("message_menu_entry_item: expected 1 kind -> id leaf, found {}", leaves.len()) };
        let mut funcs: Vec<u64> = s.call_sites(leaf).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
        funcs.dedup();
        funcs.sort();
        funcs.dedup();
        let [f] = funcs[..] else { miss!("message_menu_entry_item: expected 1 function calling the id leaf {leaf:#x}, found {}", funcs.len()) };
        let ins = head(s, f)?;
        if !(reads_ctx(&ins) && reads_entry(&ins)) { miss!("message_menu_entry_item: the builder does not take (&ctx, &entry)"); }
        Ok(f)
    })?;
    Ok(*r)
}

/// `[iter + 8]` up to `[iter + 0x18]` walked, and the empty case's Vec { 0, dangling 8, 0 }.
fn gathers(ins: &[Ins]) -> bool {
    let mov = |pat: &str| has(ins, "mov", |o| rmatch(pat, o).is_some());
    mov(r"r\w+, qword ptr \[rdx \+ 8\]$") && mov(r"r\w+, qword ptr \[rdx \+ 0x18\]$") && mov(r"qword ptr \[r\w+ \+ 8\], 8$")
}

/// `_message_menu_collect_entries`: Vec::from_iter over 16-byte entries.
fn collect_entries(s: &Scan) -> R<u64> {
    let mut out = Vec::new();
    for (b, e) in s.caller_ranges_in(entry_item(s)?) {
        if e - b > 0x200 { continue; }
        let ins = s.disasm(b, e)?;
        if gathers(&ins) && has(&ins, "lea", |o| rmatch(r"r\w+, \[rdx \+ 0x20\]$", o).is_some()) && has(&ins, "add", |o| rmatch(r"r\w+, 0x10$", o).is_some()) { out.push(b); }
    }
    let [f] = out[..] else { miss!("message_menu_collect: expected 1 Vec::from_iter over message_menu_entry_item, found {}", out.len()) };
    Ok(f)
}

/// `_message_menu_loops`: the functions that walk (kind, flag) pairs and build an item for each, with
/// whether they call the builder itself (or a thunk `mov rdx, [rdx]; jmp builder`).
fn loops(s: &Scan) -> R<Arc<BTreeMap<u64, (Vec<Ins>, bool)>>> {
    s.memo("_message_menu_loops", || {
        let item = item(s)?;
        let thunks = s.rel32_sites(0xE9, item).into_iter().map(|j| j - 3).filter(|&t| s.img.bytes(t, 3) == Some(b"\x48\x8b\x12"));
        let mut out = BTreeMap::new();
        for (target, direct) in thunks.map(|t| (t, false)).chain([(item, true)]) {
            for (b, e) in s.caller_ranges_in(target) {
                if e - b > 0x200 { continue; }
                let ins = s.disasm(b, e)?;
                if has(&ins, "mov", |o| rmatch(r"r9b, byte ptr \[r\w+ \+ 1\]$", o).is_some()) && has(&ins, "lea", |o| o == "rdi, [rdx + 0x20]") { out.insert(b, (ins, direct)); }
            }
        }
        Ok(out)
    })
}

/// `sym_message_menu_next`: Iterator::next over the pairs, through the thunk.
fn next(s: &Scan) -> R<u64> {
    let l = loops(s)?;
    let out: Vec<u64> = l.iter().filter(|x| !x.1.1).map(|x| *x.0).collect();
    let [f] = out[..] else { miss!("message_menu_next: expected 1 (kind, flag) iterator over message_menu_item, found {}", out.len()) };
    Ok(f)
}

/// `_message_menu_collect_pairs`.
fn collect_pairs(s: &Scan) -> R<u64> {
    let l = loops(s)?;
    let out: Vec<u64> = l.iter().filter(|x| x.1.1 && gathers(&x.1.0)).map(|x| *x.0).collect();
    let [f] = out[..] else { miss!("message_menu_collect: expected 1 Vec::from_iter over message_menu_item, found {}", out.len()) };
    if !reads_ctx(&head(s, item(s)?)?) { miss!("message_menu_collect: message_menu_item does not take a pointer to the ctx pointer"); }
    Ok(f)
}
