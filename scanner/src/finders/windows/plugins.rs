//! Ports finders single plugins and struct offsets need (phxpatch.py): SpotifyCrack's auto-pause poll,
//! ShowAllMessageButtons' hover bar, CharacterCounter, PinDMs, the channel list's rows, the message
//! box (what clears it) and the text of a message.
use super::field_state::{compared_type, stack_args};
use super::{by_pattern, calls_in, has};
use crate::finders::util::{one, parse_int, rmatch, Miss, Scan, DESKTOP, R};
use crate::miss;
use crate::patterns::refers_to;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "spotify_auto_pause_poll" => spotify_poll(s).map(|x| x.0),
        "hover_bar_render" => hover_bar_render(s),
        "char_counter_render" => char_counter_render(s),
        "char_counter_props" => char_counter_props(s),
        "dm_order_update" => dm_order_update(s),
        "dm_order_rebuild" => Ok(dm_order(s)?.0),
        "dm_sort_key" => Ok(dm_order(s)?.1),
        "channel_list_item" => channel_list_item(s),
        "reset_composer" => reset_composer(s),
        "rich_text_set_text" => Ok(composer_clear(s)?.1),
        "msg_text_build" => msg_text_build(s),
        _ => Err(Miss::Error(format!("the plugins group has no {name}"))),
    }
}

/// The functions with a reference to `text`, by start.
fn naming(s: &Scan, text: &str) -> R<BTreeSet<u64>> { Ok(s.funcs_referencing(text)?.into_iter().map(|f| f.0).collect()) }

/// `_callees(img, f)`: what the function calls.
fn callees(s: &Scan, f: u64) -> R<BTreeSet<u64>> { Ok(calls_in(&s.lx_body(f, None)?).collect()) }

/// `_spotify_poll`: (the auto-pause task's poll, its state byte's offset): the one function naming the
/// task and the request it makes whose head switches on the state.
pub fn spotify_poll(s: &Scan) -> R<(u64, u64)> {
    let r = s.memo("_spotify_poll", || {
        let pause = naming(s, "/me/player/pause")?;
        let mut hits = Vec::new();
        for (b, e) in s.funcs_referencing("spotify: auto pause")? {
            if !pause.contains(&b) { continue; }
            let head = s.disasm(b, e.min(b + 0x60))?;
            for (i, x) in head.iter().take(16).enumerate() {
                let Some(m) = rmatch(r"eax, byte ptr \[rcx \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "movzx") else { continue };
                if has(&head[i + 1..head.len().min(i + 6)], "jmp", |o| o == "rax") { hits.push((b, parse_int(&m[1]).unwrap() as u64)); break; }
            }
        }
        let [hit] = hits[..] else { miss!("spotify_auto_pause_poll: expected 1 auto-pause poll, found {hits:x?}") };
        Ok(hit)
    })?;
    Ok(*r)
}

/// `_smol_funcs`: the functions referring to an inline SmolStr static holding `text` (its length, then
/// the text): how the node API's keys are written.
pub fn smol_funcs(s: &Scan, text: &str) -> BTreeSet<u64> {
    let statics = s.strings(text).into_iter().filter(|&t| s.img.bytes(t - 1, 1) == Some(&[text.len() as u8])).map(|t| t - 1);
    statics.flat_map(|t| s.refs(t)).filter_map(|r| s.lx_fn(r)).map(|f| f.0).collect()
}

/// `sym_hover_bar_render`: the function keying its buttons "msg-bar-" that first tests the delete-only
/// flag, tail-calls the delete-only bar, and walks the extra button kinds.
fn hover_bar_render(s: &Scan) -> R<u64> {
    let mut hits = Vec::new();
    for f in smol_funcs(s, "msg-bar-") {
        let Some((b, e)) = s.lx_fn(f) else { continue };
        let head = s.disasm(b, e.min(b + 0xc0))?;
        let Some(k) = head.iter().take(24).position(|x| x.mnemonic == "cmp" && rmatch(r"byte ptr \[rcx \+ 0x[0-9a-f]+\], 0$", &x.op_str).is_some()) else { continue };
        if head.get(k + 1).is_none_or(|x| x.mnemonic != "je") { continue; }
        let tail = head[(k + 2).min(head.len())..head.len().min(k + 20)].iter().find(|x| x.mnemonic == "jmp" && x.op_str.starts_with("0x")).and_then(|x| parse_int(&x.op_str));
        if tail.is_none_or(|t| (b as i64..e as i64).contains(&t)) { continue; }
        let walks = head.windows(3).any(|w| w[2].mnemonic == "add" && w[2].op_str == "rdx, rax" && w[1].op_str.starts_with("rdx, qword ptr [") && w[0].op_str.starts_with("rax, qword ptr ["));
        if walks { hits.push(b); }
    }
    let [f] = hits[..] else { miss!("hover_bar_render: expected 1 hover bar render, found {hits:x?}") };
    Ok(f)
}

/// `sym_char_counter_render`: the function referring to "SlateCharacterCount" that every
/// "char-count-host" builder reaches first, at most four calls down.
fn char_counter_render(s: &Scan) -> R<u64> {
    let renders = naming(s, "SlateCharacterCount")?;
    let mut hits = BTreeSet::new();
    for host in naming(s, "char-count-host")? {
        let (mut level, mut seen, mut found) = (BTreeSet::from([host]), BTreeSet::from([host]), BTreeSet::new());
        for _ in 0..4 {
            if level.len() > 256 { break; }   // a wide fan-out is not the builder's chain
            let mut next = BTreeSet::new();
            for &f in &level {
                let Some((b, e)) = s.lx_fn(f) else { continue };
                for c in calls_in(&s.disasm(b, e)?) {
                    if renders.contains(&c) { found.insert(c); } else if seen.insert(c) { next.insert(c); }
                }
            }
            if !found.is_empty() || next.is_empty() { break; }
            level = next;
        }
        hits.extend(found);
    }
    if hits.len() != 1 { miss!("char_counter_render: expected 1 counter render under char-count-host, found {hits:x?}"); }
    Ok(hits.pop_first().unwrap())
}

/// `sym_char_counter_props`: the callee of the chat composer's "char-count-host" builder's caller that
/// compares a count with 2001 and can write "no counter" (kind 2).
fn char_counter_props(s: &Scan) -> R<u64> {
    let hosts: BTreeSet<u64> = naming(s, "char-count-host")?.into_iter().flat_map(|b| s.call_sites(b)).filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
    let mut hits = BTreeSet::new();
    for f in &hosts & &s.location_funcs_any(&format!("{DESKTOP}discord-desktop-chat/src\\chat\\composer.rs")) {
        for t in callees(s, f)? {
            let Some((b, e)) = s.lx_fn(t).filter(|r| r.0 == t && r.1 - r.0 <= 0x200) else { continue };
            let ins = s.disasm(b, e)?;
            let none = |o: &str| o.starts_with("qword ptr [r") && o.ends_with("], 2") && !o.contains('+');
            if has(&ins, "cmp", |o| o.ends_with(", 0x7d1")) && has(&ins, "mov", none) { hits.insert(t); }
        }
    }
    if hits.len() != 1 { miss!("char_counter_props: expected 1 counter props builder, found {hits:x?}"); }
    Ok(hits.pop_first().unwrap())
}

/// state-core's dm_order.rs, which names only the helper that sorts the DM channels.
fn dm_helpers(s: &Scan) -> BTreeSet<u64> {
    s.location_funcs_any("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/state-core/src\\dm_order.rs")
}

/// `sym_dm_order_update`: the caller of that helper that reports a change: `mov byte ptr [r], 0xff;
/// mov byte ptr [r + K], 8`.
fn dm_order_update(s: &Scan) -> R<u64> {
    let funcs: BTreeSet<(u64, u64)> = dm_helpers(s).into_iter().flat_map(|h| s.caller_ranges_in(h)).collect();
    let mut hits = Vec::new();
    for &(b, e) in &funcs {
        let reports = s.disasm(b, e)?.windows(2).any(|w| {
            w[0].mnemonic == "mov" && w[1].mnemonic == "mov" && rmatch(r"byte ptr \[(r\w+)\], 0xff$", &w[0].op_str)
                .is_some_and(|m| rmatch(&format!(r"byte ptr \[{} \+ 0x[0-9a-f]+\], 8$", &m[1]), &w[1].op_str).is_some())
        });
        if reports { hits.push(b); }
    }
    let [f] = hits[..] else { miss!("dm_order_update: expected 1 caller of the dm_order.rs helper reporting a change, found {hits:x?} of {:x?}", funcs.iter().map(|f| f.0).collect::<Vec<_>>()) };
    Ok(f)
}

/// `_dm_order`: (dm_order_rebuild, dm_sort_key): the update's first call, and what the sorting helper
/// makes each key with (`lea rcx, [rbp + K]; mov rdx, ..; mov r8, rax; call`), marking a missing
/// channel's key with `mov byte ptr [rbp + K + 0x10], 2`.
fn dm_order(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_dm_order", || {
        let update = by_pattern(s, "dm_order_update")?;
        let (b, e) = s.func_of(update)?;
        let calls: Vec<u64> = calls_in(&s.disasm(b, e)?).collect();
        let Some(&rebuild) = calls.first() else { miss!("dm_order_update: no calls") };
        let sites = s.call_sites(rebuild);
        if sites.len() < 2 || sites.iter().any(|c| !(b..e).contains(c)) { miss!("dm_order_rebuild: {rebuild:#x} is also called outside dm_order_update"); }
        let mut keys = BTreeSet::new();
        for h in dm_helpers(s).into_iter().filter(|h| calls.contains(h)) {
            let ins = s.lx_body(h, None)?;
            for (i, w) in ins.windows(4).enumerate() {
                let Some(t) = calls_in(&w[3..]).next() else { continue };
                if w[2].mnemonic != "mov" || w[2].op_str != "r8, rax" || w[1].mnemonic != "mov" || !w[1].op_str.starts_with("rdx, ") || w[0].mnemonic != "lea" { continue; }
                let Some(m) = rmatch(r"rcx, \[rbp(?: ([+-]) (0x[0-9a-f]+))?\]$", &w[0].op_str) else { continue };
                let k = m.get(2).map_or(0, |n| parse_int(n.as_str()).unwrap()) * if m.get(1).is_some_and(|x| x.as_str() == "-") { -1 } else { 1 } + 0x10;
                let missing = if k == 0 { "byte ptr [rbp], 2".to_string() } else { format!("byte ptr [rbp {} {:#x}], 2", if k < 0 { '-' } else { '+' }, k.unsigned_abs()) };
                if has(&ins[i + 4..ins.len().min(i + 11)], "mov", |o| o == missing) { keys.insert(t); }
            }
        }
        if keys.len() != 1 { miss!("dm_sort_key: expected 1 key builder in the dm_order.rs helper, found {keys:x?}"); }
        Ok((rebuild, keys.pop_first().unwrap()))
    })
}

/// `sym_channel_list_item`: of the two functions with the sidebar channel row strings, the one taking 7
/// arguments (the voice row takes 4).
fn channel_list_item(s: &Scan) -> R<u64> {
    let mut hits = Vec::new();
    for f in &naming(s, "sidebar-channel")? & &naming(s, "APP_CHANNEL_APP_RUNNING")? { if stack_args(s, f)? == Some(7) { hits.push(f); } }
    let [f] = hits[..] else { miss!("expected 1 channel list item builder, found {}", hits.len()) };
    Ok(f)
}

/// `_closure_builders`: the functions that refer to a closure vtable whose call_mut (+0x20) is `closure`.
fn closure_builders(s: &Scan, closure: u64) -> BTreeSet<u64> {
    let (lo, n) = s.img.rdata();
    s.pointers_to(closure).into_iter().filter(|p| (lo..lo + n).contains(p)).flat_map(|p| s.refs(p - 0x20)).filter_map(|r| s.lx_fn(r)).map(|f| f.0).collect()
}

/// `_composer_clear`: (the closure that clears the message box, RichTextState::set_text): it checks
/// the RichTextState TypeId, clones the entity handle, calls set_text with an empty string (`xor r8d,
/// r8d`) and drops the clone; set_text has no other caller.
fn composer_clear(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_composer_clear", || {
        let (clone, drop) = (by_pattern(s, "entity_handle_clone")?, by_pattern(s, "entity_weak_drop")?);
        let read = by_pattern(s, "entity_read_rich_text")?;
        let ty = compared_type(s, read, &s.img.read(read, 0xb0));
        let mut found = BTreeSet::new();
        for (b, e) in s.functions_sized(0x90..=0xd0)? {
            let w = s.img.read(b, e - b);
            if memchr::memmem::find(&w, b"\x45\x31\xc0").is_none() || compared_type(s, b, &w).is_none_or(|t| Some(t) != ty) { continue; }
            let ins = s.disasm(b, e)?;
            let calls: BTreeSet<u64> = calls_in(&ins).collect();
            if !calls.contains(&clone) || !calls.contains(&drop) { continue; }
            for (i, x) in ins.iter().enumerate() {
                let Some(t) = calls_in(std::slice::from_ref(x)).next().filter(|t| *t != clone && *t != drop) else { continue };
                if has(&ins[i.saturating_sub(6)..i], "xor", |o| o == "r8d, r8d") && s.call_sites(t).len() == 1 { found.insert((b, t)); }
            }
        }
        if found.len() > 1 {
            // 2.0.101989 has three such closures: the composer's is built by the pane's own function,
            // which first looks at its Option<ChannelId> and reads no entity of another type.
            let mut kept = BTreeSet::new();
            for &(c, t) in &found {
                for f in closure_builders(s, c) {
                    let head = s.disasm(f, f + 0x40)?;
                    if has(&head, "cmp", |o| o.starts_with("dword ptr [rcx], 1")) && !refers_to(s, f)?.iter().any(|r| r.starts_with("S:read")) { kept.insert((c, t)); break; }
                }
            }
            found = kept;
        }
        if found.len() != 1 { miss!("composer clear closure: {} candidates {found:x?}", found.len()); }
        Ok(found.pop_first().unwrap())
    })
}

/// `sym_reset_composer`: the function that builds that closure and runs it on the composer.
fn reset_composer(s: &Scan) -> R<u64> {
    let mut out = closure_builders(s, composer_clear(s)?.0);
    if out.len() != 1 { miss!("reset_composer: {} functions build the clear closure", out.len()); }
    Ok(out.pop_first().unwrap())
}

/// `sym_msg_text_build`: the function the message body builder calls, itself or through a thunk, that
/// sets the text's font sizes 16 and 22 as one immediate.
fn msg_text_build(s: &Scan) -> R<u64> {
    let bodies = s.funcs_referencing("age-verification-retry")?;
    if bodies.len() != 1 { miss!("msg_text_build: expected 1 message body builder, found {}", bodies.len()); }
    let mut hits = BTreeSet::new();
    for t in callees(s, bodies.into_iter().next().unwrap().0)? {
        let Some((b, e)) = s.lx_fn(t).filter(|r| r.0 == t) else { continue };
        let through = if e - b >= 0x80 { BTreeSet::from([t]) } else { callees(s, t)? };
        for c in through {
            let Some((b, e)) = s.lx_fn(c).filter(|r| r.0 == c) else { continue };
            if memchr::memmem::find(&s.img.read(b, e - b), &[0, 0, 0x80, 0x41, 0, 0, 0xb0, 0x41]).is_some() { hits.insert(c); }
        }
    }
    one(hits, "msg_text_build")
}
