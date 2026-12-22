//! Ports `_click_handlers`, `sym_workspace_lookup`, `sym_click_hitbox_is_hovered` and
//! `sym_entity_read_rich_text` (phxpatch.py): the chat pane's Edit and Reply commands and what clicks
//! and modals look up (runtime/ui/click_actions.cpp, modal.cpp, ui_inject.cpp).
use super::{calls_in, has, most_called, ranked_by_calls};
use crate::finders::util::{par_map, parse_int, rmatch, Miss, Scan, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "click_msg_edit_handler" => Ok(handlers(s)?.0),
        "click_msg_reply_handler" => Ok(handlers(s)?.1),
        "workspace_lookup" => workspace_lookup(s),
        "click_hitbox_is_hovered" => hitbox_is_hovered(s),
        "entity_read_rich_text" => entity_read_rich_text(s),
        _ => Err(Miss::Error(format!("the clicks group has no {name}"))),
    }
}

const PANE_NAME: &str = "discord_desktop_chat::chat::pane::ChatPaneView";

/// Whether `f` is one of `targets` or calls one at most `depth` calls down, through functions of at
/// most 0x300 bytes.
fn reaches(s: &Scan, targets: &BTreeSet<u64>, f: u64, depth: usize, memo: &mut BTreeMap<(u64, usize), bool>) -> R<bool> {
    if targets.contains(&f) { return Ok(true); }
    if depth == 0 { return Ok(false); }
    if let Some(&r) = memo.get(&(f, depth)) { return Ok(r); }
    let mut ok = false;
    if let Some((b, e)) = s.lx_fn(f).filter(|r| r.1 - r.0 <= 0x300) {
        for t in calls_in(&s.disasm(b, e)?).collect::<Vec<_>>() {
            if reaches(s, targets, t, depth - 1, memo)? { ok = true; break; }
        }
    }
    memo.insert((f, depth), ok);
    Ok(ok)
}

/// `_click_handlers`: (edit, reply). Each updates the chat pane with a boxed closure whose call
/// function starts editing or replying in app-api's chat.rs, with dl = 1 for edit and 0 for reply.
fn handlers(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_click_handlers", || {
        let targets = s.crate_location_funcs("discord-desktop-app-api", "chat.rs");
        let mut memo = BTreeMap::new();
        // the bool a closure's call function passes to its first call that reaches chat.rs
        let mut flag = |call: u64| -> R<Option<usize>> {
            let ins = s.lx_body(call, None)?;
            for (i, x) in ins.iter().enumerate() {
                let Some(t) = calls_in(std::slice::from_ref(x)).next() else { continue };
                if !reaches(s, &targets, t, 2, &mut memo)? { continue; }
                for y in ins[i.saturating_sub(10)..i].iter().rev() {
                    match (y.mnemonic.as_str(), y.op_str.as_str()) {
                        ("call", _) => break,
                        ("mov", "dl, 1" | "edx, 1") => return Ok(Some(1)),
                        ("xor", "edx, edx" | "dl, dl") | ("mov", "dl, 0") => return Ok(Some(0)),
                        (_, o) if rmatch(r"(rdx|edx|dx|dl),", o).is_some() => break,
                        _ => {}
                    }
                }
                return Ok(None);
            }
            Ok(None)
        };
        let mut found = [BTreeSet::new(), BTreeSet::new()];
        for site in s.strings(PANE_NAME).into_iter().flat_map(|t| s.refs(t)) {
            let Some((b, e)) = s.lx_fn(site).filter(|r| (0x100..=0x200).contains(&(r.1 - r.0))) else { continue };
            for x in s.disasm(b, e)? {
                if x.mnemonic != "lea" { continue; }
                let Some(m) = rmatch(r"r\w+, \[rip \+ (0x[0-9a-f]+)\]", &x.op_str) else { continue };
                let vtable = x.address + x.size as u64 + parse_int(&m[1]).unwrap() as u64;
                let Some(q) = s.words(vtable, 5) else { continue };
                if q[0] != 0 || q[2] != 8 || q[4] <= s.img.base() { continue; }
                if let Ok(Some(f)) = flag(q[4] - s.img.base()) { found[f].insert(b); }
            }
        }
        if found.iter().any(|f| f.len() != 1) { miss!("message commands: {} edit, {} reply", found[1].len(), found[0].len()); }
        Ok((found[1].pop_first().unwrap(), found[0].pop_first().unwrap()))
    })
}

/// `sym_workspace_lookup`: the small function that upgrades its handle with gpui's entity upgrade
/// (the first call of the Edit command), then compares the TypeId (pcmpeqb), and that every workspace
/// action calls.
fn workspace_lookup(s: &Scan) -> R<u64> {
    let edit = handlers(s)?.0;
    let Some(upgrade) = calls_in(&s.lx_body(edit, None)?).next() else { miss!("workspace lookup: the Edit command calls nothing") };
    let funcs = s.functions_sized(0x50..=0xb0)?;
    let fits = par_map(s.img.pool(), &funcs, |&(b, _)| {
        let w = s.img.read(b, 0x60);
        let Some(j) = memchr::memmem::find(&w, b"\x66\x0f\x74\x05") else { return false };
        let Some(k) = memchr::memchr(0xe8, &w[..j]) else { return false };
        k <= 0x20 && b as i64 + k as i64 + 5 + i32::from_le_bytes(w[k + 1..k + 5].try_into().unwrap()) as i64 == upgrade as i64
    });
    let ranked = ranked_by_calls(s, funcs.iter().zip(fits).filter(|x| x.1).map(|x| x.0.0));
    if ranked.is_empty() || ranked[0].0 < 20 || (ranked.len() > 1 && ranked[0].0 < 4 * ranked[1].0) {
        miss!("workspace lookup: callers {:?}", ranked.iter().take(3).map(|x| x.0).collect::<Vec<_>>());
    }
    Ok(ranked[0].1)
}

/// `sym_click_hitbox_is_hovered`: Hitbox::is_hovered(&Hitbox, &Window): `mov rcx, [rcx]`, then a
/// search of the window's hit test, a SmallVec<[_; 8]> (`cmp r8, 9`); the most called of that shape.
pub fn hitbox_is_hovered(s: &Scan) -> R<u64> {
    let r = s.memo("sym_click_hitbox_is_hovered", || {
        let mut funcs = BTreeSet::new();
        for at in s.find_code(b"\x49\x83\xf8\x09") { funcs.extend(s.lx_fn(at).filter(|r| r.1 - r.0 <= 0xc0)); }
        let mut cands = Vec::new();
        for (b, e) in funcs {
            let ins = s.disasm(b, e)?;
            let loads = has(&ins[..ins.len().min(4)], "mov", |o| o == "rcx, qword ptr [rcx]");
            if loads && has(&ins, "cmp", |o| rmatch(r"rcx, qword ptr \[r\w+ \+ r\w+\]$", o).is_some()) { cands.push(b); }
        }
        let ranked = ranked_by_calls(s, cands);
        if ranked.is_empty() || ranked[0].0 < 50 || (ranked.len() > 1 && ranked[1].0 * 2 > ranked[0].0) {
            miss!("click_hitbox_is_hovered: {:x?}", ranked.iter().take(3).map(|x| (x.1, x.0)).collect::<Vec<_>>());
        }
        Ok(ranked[0].1)
    })?;
    Ok(*r)
}

/// phxpatch's _RICH_TEXT_STATE.
pub const RICH_TEXT_STATE: &str = "mana_gpui::components::rich_text::state::RichTextState";

/// `sym_entity_read_rich_text`: Entity<RichTextState>::read(&handle, &App): small copies that look
/// the entity up, compare its TypeId and name RichTextState in their panic; the most called.
fn entity_read_rich_text(s: &Scan) -> R<u64> {
    let funcs: BTreeSet<(u64, u64)> = s.strings(RICH_TEXT_STATE).into_iter().flat_map(|t| s.refs(t)).filter_map(|r| s.lx_fn(r))
        .filter(|r| (0x60..=0xb0).contains(&(r.1 - r.0))).collect();
    let mut hits = Vec::new();
    for (b, e) in funcs {
        if memchr::memmem::find(&s.img.read(b, e - b), b"\x66\x0f\x74\x05").is_none() { continue; }
        // the entity id from the handle in rcx, the entity map from App in rdx, and the state
        // returned right after the TypeId check (a look-alike clones a FocusHandle there)
        let ins = s.disasm(b, e)?;
        let head = &ins[..ins.len().min(8)];
        let reads = |what: &str| head.iter().any(|x| x.op_str.contains(what));
        if !reads("dword ptr [rcx]") || !reads("[rdx + 0x28]") { continue; }
        let Some(k) = ins.iter().position(|x| x.mnemonic == "pcmpeqb") else { continue };
        let ret = ins[k..].iter().position(|x| x.mnemonic == "ret").map_or(ins.len(), |n| k + n);
        if ins[k..ret].iter().any(|x| x.mnemonic == "call") { continue; }
        hits.push(b);
    }
    most_called(s, hits).ok_or_else(|| Miss::Error("entity_read_rich_text: no candidates".into()))
}
