//! The message box on Linux (runtime/ui/composer.cpp, ui_inject.cpp, composer_sticker.cpp and the
//! CharacterCounter, FavoriteEmojiFirst, NoServerEmojis and NoMaskedUrlPaste plugins), and the
//! discord:// link handler (ui/navigate.cpp): no Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). docs/composer-submit-research.md section 9.
//!
//!   - submit_classify(out, client, channel, text, len): the one caller of the function with panic
//!     Locations in client/src/ops/submit.rs, outbox.rs and i18n.rs.
//!   - pane_send, its caller that first asks whether the "/" picker is open (`cmp [pane + S], 2`): field
//!     picker_state. It then asks autocomplete_enter(&box, window, app) and reads the box: `box` is the
//!     Entity<RichTextState> at field pane_composer, checked against RichTextState's TypeId, its text
//!     the String at +0x30.
//!   - entity_read_rich_text(&handle, app), rich_text_set_text, entity_handle_clone, entity_weak_drop:
//!     Entity::read, and what the pane's "clear the box" closure calls.
//!   - picker_enter, picker_move, picker_index, picker_kind: entries 6 and 5 of the picker's static table.
//!   - composer_sticker_draft: the check whether a picked sticker goes in the box.
//!   - char_counter_*: the counter's props and render under the "char-count-host" element.
//!   - emoji_query, emoji_search, emoji_rows_drop; masked_link_paste; deep_link_open.
//!   - gif_picker_chat_pick: the chat box's handler for a GIF picked in the GIF picker.
//!   - composer_plus_clicked, composer_plus_bounds, chat_pane_update: the "+" button's click, the cell
//!     with its place, and what runs a click's closure on the chat pane.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::util::{esc, le32, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, DESKTOP_SRC, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

const STATE: &str = "mana_gpui::components::rich_text::state::RichTextState";
const PANE: &str = "discord_desktop_chat::chat::pane::ChatPaneView";
const CRATES: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/";
/// The String {cap, ptr, len} of RichTextState's text.
const TEXT: i64 = 0x30;
/// One row of the picker and of the emoji autocomplete.
const ROW: &str = "0x130";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "submit_classify" => send(s)?.classify,
        "autocomplete_enter" => send(s)?.commit,
        "entity_read_rich_text" => entity_read(s)?,
        "rich_text_set_text" => clear(s)?.set_text,
        "entity_handle_clone" => clear(s)?.clone,
        "entity_weak_drop" => clear(s)?.drop,
        "picker_enter" => picker(s)?.enter,
        "picker_move" => picker(s)?.go,
        "composer_sticker_draft" => sticker_draft(s)?,
        "char_counter_props" => counter(s)?.props,
        "char_counter_render" => counter(s)?.render,
        "char_counter_number_call" => counter(s)?.number_call,
        "emoji_query" => emoji(s)?.query,
        "emoji_search" => emoji(s)?.search,
        "emoji_rows_drop" => emoji(s)?.rows_drop,
        "masked_link_paste" => masked_link(s)?,
        "deep_link_open" => deep_link(s)?,
        "gif_picker_chat_pick" => gif_pick(s)?,
        "composer_plus_clicked" => plus(s)?.clicked,
        "chat_pane_update" => plus(s)?.update,
        _ => return Err(Miss::Error(format!("composer has no {name}"))),
    })
}

pub fn pane_fields(s: &Scan) -> R<Fields> { Ok(vec![("pane_composer".into(), send(s)?.composer)]) }

pub fn picker_fields(s: &Scan) -> R<Fields> {
    let p = picker(s)?;
    Ok(vec![("picker_state".into(), p.state), ("picker_index".into(), p.state + INDEX), ("picker_kind".into(), p.state + KIND)])
}

pub fn plus_fields(s: &Scan) -> R<Fields> { Ok(vec![("composer_plus_bounds".into(), plus(s)?.bounds)]) }

pub fn counter_fields(s: &Scan) -> R<Fields> {
    let c = counter(s)?;
    let names = ["char_counter_remaining", "char_counter_max", "char_counter_count", "char_counter_flair", "char_counter_upsell"];
    Ok(names.iter().map(|n| n.to_string()).zip(c.fields).collect())
}

// ---------------------------------------------------------------- reading a function

const ARGS: [&str; 6] = ["rdi", "rsi", "rdx", "rcx", "r8", "r9"];

/// The 64-bit name of a general register.
fn wide(r: &str) -> String {
    let base = match r {
        "eax" | "ax" | "al" => "rax", "ebx" | "bx" | "bl" => "rbx", "ecx" | "cx" | "cl" => "rcx", "edx" | "dx" | "dl" => "rdx",
        "esi" | "si" | "sil" => "rsi", "edi" | "di" | "dil" => "rdi", "ebp" | "bp" | "bpl" => "rbp",
        r => r,
    };
    if base.starts_with('r') && base.len() > 2 && base.as_bytes()[1].is_ascii_digit() { return base.trim_end_matches(['d', 'w', 'b']).to_string(); }
    base.to_string()
}

/// (destination, source) of `mov`/`movzx reg, reg`.
fn reg_move(x: &Ins) -> Option<(String, String)> {
    if x.mnemonic != "mov" && x.mnemonic != "movzx" { return None; }
    let m = rmatch(r"(r\w+|e\w\w|[a-d]l|[sd]il|bpl), (r\w+|e\w\w|[a-d]l|[sd]il|bpl)$", &x.op_str)?;
    Some((wide(&m[1]), wide(&m[2])))
}

/// Which argument each register holds before the function's first call: {register: argument}, from the
/// moves of its straight head (up to its first jump or call), the arguments' own registers included
/// until they are overwritten.
fn kept(ins: &[Ins]) -> HashMap<String, &'static str> {
    let mut at: HashMap<String, &'static str> = ARGS.iter().map(|&a| (a.to_string(), a)).collect();
    for x in ins.iter().take_while(|x| x.mnemonic != "call" && x.mnemonic != "ret") {
        if let Some((d, v)) = reg_move(x) {
            match at.get(&v).copied() { Some(a) => at.insert(d, a), None => at.remove(&d) };
        } else if writes(x) {
            at.remove(&wide(dest(x)));
        }
    }
    at
}

fn dest(x: &Ins) -> &str { x.op_str.split(',').next().unwrap_or("") }

/// Whether the instruction changes its first operand (compares, pushes and jumps do not).
fn writes(x: &Ins) -> bool {
    !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "call" | "nop" | "ret" | "ud2") && !x.mnemonic.starts_with('j')
}

/// What the call at `k` gets in the argument register `reg`: its last write in the run before the
/// call (after the call or jump before it), as (mnemonic, source).
fn passed<'a>(ins: &'a [Ins], k: usize, reg: &str) -> Option<(&'a str, &'a str)> {
    ins[..k].iter().rev().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j'))
        .find(|x| writes(x) && wide(dest(x)) == reg)
        .map(|x| (x.mnemonic.as_str(), x.op_str.split_once(", ").map_or("", |v| v.1)))
}

/// The register given to the call at `k` as `reg`.
fn passed_reg(ins: &[Ins], k: usize, reg: &str) -> Option<String> {
    match passed(ins, k, reg)? {
        ("mov" | "movzx", v) if !v.contains('[') && !v.starts_with("0x") => Some(wide(v)),
        _ => None,
    }
}

/// The number given to the call at `k` as `reg` (`mov e.., n` or `xor r, r`).
fn passed_number(ins: &[Ins], k: usize, reg: &str) -> Option<i64> {
    match passed(ins, k, reg)? {
        ("mov", v) if v.starts_with(|c: char| c.is_ascii_digit()) => parse_int(v),
        ("xor", v) if wide(v) == reg => Some(0),
        _ => None,
    }
}

fn target(x: &Ins) -> Option<u64> {
    (x.mnemonic == "call" || x.mnemonic == "jmp").then(|| x.op_str.strip_prefix("0x").and_then(|_| parse_int(&x.op_str))).flatten().map(|v| v as u64)
}

/// The indexes of the calls to `f`.
fn calls_to(ins: &[Ins], f: u64) -> Vec<usize> { (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && target(&ins[k]) == Some(f)).collect() }

/// The function's way out: up to its first `ret`.
fn until_ret(ins: &[Ins]) -> &[Ins] { &ins[..ins.iter().position(|x| x.mnemonic == "ret").map_or(ins.len(), |k| k + 1)] }

fn is_start(s: &Scan, f: u64) -> bool { s.lx_fn(f).is_some_and(|(b, _)| b == f) }

fn size(s: &Scan, f: u64) -> u64 { s.lx_fn(f).map_or(u64::MAX, |(b, e)| e - b) }

/// The functions calling `f`.
fn callers(s: &Scan, f: u64) -> BTreeSet<u64> { s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect() }

/// The bytes a fixed frame adds between rsp and the first word on the stack that is an argument.
fn frame(ins: &[Ins]) -> i64 {
    let mut n = 8;
    for x in ins.iter().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')) {
        match x.mnemonic.as_str() {
            "push" => n += 8,
            "sub" if x.op_str.starts_with("rsp, ") => return n + parse_int(&x.op_str[5..]).unwrap_or(0),
            _ => {}
        }
    }
    n
}

/// The words of its caller's stack a function with a fixed frame reads, 1 for the first (argument 7).
/// Reads between a `push` for a call's own arguments and the call are left out: rsp has moved there.
fn stack_words(ins: &[Ins]) -> BTreeSet<i64> {
    let at = frame(ins);
    let mut out = BTreeSet::new();
    let (mut head, mut pushed) = (true, false);
    for x in ins {
        match x.mnemonic.as_str() {
            "push" if !head => pushed = true,
            "push" => {}
            "add" if x.op_str.starts_with("rsp, ") => pushed = false,
            _ => {
                if x.mnemonic == "sub" && x.op_str.starts_with("rsp, ") { head = false; continue; }
                if pushed { continue; }
                if let Some(o) = rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])) {
                    if (at..at + 0x100).contains(&o) { out.insert((o - at) / 8 + 1); }
                }
            }
        }
    }
    out
}

/// Whether the function returns what it got first (`mov rax, out` before its ret).
fn returns_out(ins: &[Ins]) -> bool {
    let out = keeper(ins, "rdi");
    let body = until_ret(ins);
    out.is_some_and(|r| body[body.len().saturating_sub(10)..].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rax, {r}")))
}

/// The register the function keeps an argument in over its calls.
fn keeper(ins: &[Ins], arg: &str) -> Option<String> {
    let k = kept(ins);
    ["rbx", "rbp", "r12", "r13", "r14", "r15"].iter().find(|r| k.get(**r) == Some(&arg)).map(|r| r.to_string())
}

fn locations(s: &Scan, path: &str) -> BTreeSet<u64> { s.location_funcs_any(path) }

// ---------------------------------------------------------------- Enter: pane_send

struct Send { classify: u64, commit: u64, send: u64, state: i64, composer: i64, type_id: u64, map_get: u64 }

/// `out`'s call passes the five arguments of its caller on, in order.
fn passes_five(ins: &[Ins], k: usize) -> bool {
    let held = kept(ins);
    ARGS[..5].iter().all(|a| passed_reg(ins, k, a).and_then(|r| held.get(&r).copied()) == Some(*a))
}

fn send(s: &Scan) -> R<Arc<Send>> {
    s.memo("_lx_composer_send", || {
        let ops = |f: &str| locations(s, &format!("{CRATES}client/src\\ops\\{f}"));
        let submit = ops("submit.rs");
        let (outbox, i18n) = (ops("outbox.rs"), ops("i18n.rs"));
        let submit = one(submit.into_iter().filter(|f| outbox.contains(f) && i18n.contains(f) && size(s, *f) <= 0x400), "submit (ops/submit.rs, outbox.rs, i18n.rs)")?;
        let classify = one(s.lx_callers(submit), "submit's callers").and_then(|c| s.func_of(c))?;
        let ins = s.disasm(classify.0, classify.1)?;
        let at = calls_to(&ins, submit)[0];
        if classify.1 - classify.0 > 0x100 || !passes_five(&ins, at) || !returns_out(&ins) || !stack_words(&ins).is_empty() {
            miss!("submit_classify: {:#x} does not pass (out, client, channel, text, len) on and return out", classify.0);
        }
        let classify = classify.0;
        // pane_send, the caller that first looks at the picker's state
        let mut hits = Vec::new();
        for f in callers(s, classify) {
            let ins = s.lx_body(f, None)?;
            let Some(first) = ins.iter().find(|x| x.mnemonic == "cmp") else { continue };
            if let Some(m) = rmatch(r"dword ptr \[rdi \+ (0x[0-9a-f]+)\], 2$", &first.op_str) { hits.push((f, parse_int(&m[1]).unwrap())); }
        }
        let (f, state) = one(hits, "pane_send (submit_classify's caller that looks at the picker)")?;
        let ins = s.lx_body(f, None)?;
        outcomes(s, &ins, classify)?;
        let (commit, composer) = commit_call(s, &ins)?;
        let (map_get, type_id) = box_read(&ins, composer)?;
        Ok(Send { classify, commit, send: f, state, composer, type_id, map_get })
    })
}

/// The outcomes composer.cpp answers with (its first word): pane_send's jump table over `outcome - 3`
/// goes for 3 straight to the way out, which drops the outcome (the box stays as it is), and for 4 to
/// `f(pane, window, cx)`, which clears the box, without looking at anything behind the first word.
fn outcomes(s: &Scan, ins: &[Ins], classify: u64) -> R<()> {
    let Some(&at) = calls_to(ins, classify).first() else { miss!("pane_send does not call submit_classify") };
    let Some(out) = passed(ins, at, "rdi").filter(|p| p.0 == "lea").map(|p| p.1.to_string()) else { miss!("pane_send's outcome is not on its stack") };
    let Some(pane) = keeper(ins, "rdi") else { miss!("pane_send does not keep its pane") };
    let after = &ins[at..];
    let from3 = after.iter().any(|x| x.mnemonic == "lea" && rmatch(r"r\w+, \[rax - 3\]$", &x.op_str).is_some());
    let Some(k) = after.iter().position(|x| x.mnemonic == "movsxd") else { miss!("pane_send does not switch on the outcome") };
    let Some(table) = after[..k].iter().rev().take(3).find(|x| x.mnemonic == "lea").and_then(rip_target) else { miss!("pane_send does not switch on the outcome") };
    let way = |i: u64| {
        let to = table.wrapping_add(i32::from_le_bytes(s.img.read(table + 4 * i, 4)[..].try_into().unwrap_or_default()) as i64 as u64);
        ins.iter().position(|x| x.address == to).map(|k| &ins[k..])
    };
    let (Some(keep), Some(clear)) = (way(0), way(1)) else { miss!("pane_send's outcomes go nowhere") };
    let kept_as_is = keep[0].mnemonic == "cmp" && keep[0].op_str.starts_with(&format!("dword ptr {out}, "));
    let clears = clear.iter().position(|x| x.mnemonic == "call").is_some_and(|c| {
        let given: Vec<_> = ARGS[..3].iter().map(|a| passed(clear, c, a).map(|p| p.0)).collect();
        given == [Some("mov"); 3] && passed_reg(clear, c, "rdi").as_deref() == Some(pane.as_str())
            && target(&clear[c + 1]) == Some(keep[0].address)
    });
    if !from3 || !kept_as_is || !clears { miss!("pane_send does not take the outcomes 3 (nothing) and 4 (clear the box) as before"); }
    Ok(())
}

/// pane_send's `lea rdi, [pane + H]; mov rdx, [cx]; mov rsi, window; call F; test al, al; je`, where F
/// updates a RichTextState: (F, H).
fn commit_call(s: &Scan, ins: &[Ins]) -> R<(u64, i64)> {
    let Some(pane) = keeper(ins, "rdi") else { miss!("pane_send does not keep its pane") };
    let mut hits = BTreeSet::new();
    for k in 0..ins.len() {
        let Some(f) = (ins[k].mnemonic == "call").then(|| target(&ins[k])).flatten() else { continue };
        if ins.get(k + 1).is_none_or(|x| x.op_str != "al, al") { continue; }
        let Some(("lea", at)) = passed(ins, k, "rdi") else { continue };
        let Some(m) = rmatch(&format!(r"\[{pane} \+ (0x[0-9a-f]+)\]$"), at) else { continue };
        if !matches!(passed(ins, k, "rdx"), Some(("mov", v)) if v.starts_with("qword ptr [")) { continue; }
        if !is_start(s, f) || size(s, f) > 0x400 { continue; }
        let body = s.lx_body(f, None)?;
        if names(s, &body) && stack_words(&body).is_empty() { hits.insert((f, parse_int(&m[1]).unwrap())); }
    }
    one(hits, "autocomplete_enter (pane_send asks it about the message box)")
}

/// Whether the code names RichTextState.
fn names(s: &Scan, ins: &[Ins]) -> bool {
    ins.iter().any(|x| x.mnemonic == "lea" && rip_target(x).is_some_and(|v| *s.img.read(v, STATE.len() as u64) == *STATE.as_bytes()))
}

/// pane_send's own read of the box at `pane + h`: the entity by its id and generation, its TypeId
/// compared, then ptr and len of the text: (EntityMap::get, RichTextState's TypeId).
fn box_read(ins: &[Ins], h: i64) -> R<(u64, u64)> {
    let mut hits = BTreeSet::new();
    for k in 0..ins.len() {
        let Some(get) = (ins[k].mnemonic == "call").then(|| target(&ins[k])).flatten() else { continue };
        let Some(("mov", id)) = passed(ins, k, "rsi") else { continue };
        let Some(m) = rmatch(r"dword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", id) else { continue };
        if parse_int(&m[2]) != Some(h) || passed(ins, k, "rdx") != Some(("mov", format!("dword ptr [{} + {:#x}]", &m[1], h + 4).as_str())) { continue; }
        let after = &ins[k + 1..(k + 24).min(ins.len())];
        let Some(state) = after.iter().filter_map(reg_move).find(|m| m.1 == "rax").map(|m| m.0) else { continue };
        let Some(c) = after.iter().position(|x| x.mnemonic == "pcmpeqb") else { continue };
        let Some(t) = rip_target(&after[c]) else { continue };
        let reads = |at: i64| after[c..].iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{state} + {at:#x}]")));
        if reads(TEXT + 8) && reads(TEXT + 16) { hits.insert((get, t)); }
    }
    one(hits, "pane_send's read of the message box")
}

// ---------------------------------------------------------------- reading and writing the box

/// Entity<RichTextState>::read(&handle, &App) -> &RichTextState: a small copy that takes the id from
/// the handle in rdi and the entity map from App + 0x28, and returns the state after the TypeId check.
/// Any copy does; the one with the most callers is taken.
fn entity_read(s: &Scan) -> R<u64> {
    let p = send(s)?;
    let mut hits = Vec::new();
    for f in s.string_funcs(STATE) {
        if size(s, f) > 0xa0 { continue; }
        if reads_entity(&s.lx_body(f, None)?, p.map_get, p.type_id) { hits.push((s.lx_ncallers(f), std::cmp::Reverse(f))); }
    }
    match hits.into_iter().max() {
        Some((_, f)) => Ok(f.0),
        None => miss!("entity_read_rich_text: no copy of Entity::read"),
    }
}

fn reads_entity(ins: &[Ins], map_get: u64, type_id: u64) -> bool {
    let body = until_ret(ins);
    let calls: Vec<usize> = (0..body.len()).filter(|&k| body[k].mnemonic == "call").collect();
    if calls.len() != 2 || target(&body[calls[0]]) != Some(map_get) || body[calls[1]].op_str != "qword ptr [rdx + 0x18]" { return false; }
    let head = &body[..calls[0]];
    let has = |o: &str| head.iter().any(|x| x.op_str == o);
    if !has("esi, dword ptr [rdi]") || !has("edx, dword ptr [rdi + 4]") || !head.iter().any(|x| x.mnemonic == "lea" && x.op_str.ends_with("[rsi + 0x28]")) { return false; }
    // the id is read before rdi is overwritten
    let id = head.iter().position(|x| x.op_str == "edx, dword ptr [rdi + 4]");
    if head.iter().position(|x| writes(x) && wide(dest(x)) == "rdi") < id { return false; }
    let Some(state) = body[calls[0]..].iter().filter_map(reg_move).find(|m| m.1 == "rax").map(|m| m.0) else { return false };
    let after = &body[calls[1]..];
    after.iter().any(|x| x.mnemonic == "pcmpeqb" && rip_target(x) == Some(type_id))
        && after.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rax, {state}"))
        && !after.iter().any(|x| x.op_str.contains(&format!("[{state}")))
}

struct Clear { set_text: u64, clone: u64, drop: u64 }

/// The pane's "clear the message box" (reset_composer): it looks at its channel first (`cmp dword ptr
/// [pane], 1`) and updates the box at pane_composer with a closure {&mut Option<()>, &handle, &mut done}
/// that makes Context = {app, clone(&handle)}, calls set_text(state, "", 0, &ctx) and drops the clone.
fn clear(s: &Scan) -> R<Arc<Clear>> {
    s.memo("_lx_composer_clear", || {
        let p = send(s)?;
        let mut hits = BTreeSet::new();
        for f in s.string_funcs(STATE) {
            if size(s, f) > 0x400 { continue; }
            let ins = s.lx_body(f, None)?;
            let Some(pane) = keeper(&ins, "rdi") else { continue };
            if ins.iter().find(|x| x.mnemonic == "cmp").is_none_or(|x| x.op_str != "dword ptr [rdi], 1" && x.op_str != format!("dword ptr [{pane}], 1")) { continue; }
            if !ins.iter().any(|x| x.mnemonic == "lea" && x.op_str.ends_with(&format!(", [{pane} + {:#x}]", p.composer))) { continue; }
            for v in ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
                if v % 8 != 0 || s.qword(v + 8) != 0x18 || s.qword(v + 16) != 8 { continue; }
                let call = s.qword(v + 32);
                if !is_start(s, call) || size(s, call) > 0x140 { continue; }
                if let Some(c) = clears(&s.lx_body(call, None)?, p.type_id) { hits.insert(c); }
            }
        }
        let (set_text, clone, drop) = one(hits, "the message box's clear closure")?;
        for (f, what) in [(set_text, "rich_text_set_text"), (clone, "entity_handle_clone"), (drop, "entity_weak_drop")] {
            if !is_start(s, f) || !stack_words(&s.lx_body(f, Some(0x400))?).is_empty() { miss!("{what}: {f:#x} takes arguments on the stack"); }
        }
        Ok(Clear { set_text, clone, drop })
    })
}

/// (set_text, clone, drop) of a clear closure `call(&env, state, &vtable, app)`.
fn clears(ins: &[Ins], type_id: u64) -> Option<(u64, u64, u64)> {
    let body = until_ret(ins);
    let (state, app, env) = (keeper(body, "rsi")?, keeper(body, "rcx")?, keeper(body, "rdi")?);
    if !body.iter().any(|x| x.mnemonic == "pcmpeqb" && rip_target(x) == Some(type_id)) { return None; }
    let calls: Vec<usize> = (0..body.len()).filter(|&k| body[k].mnemonic == "call").collect();
    let [_, clone, set, drop] = calls[..] else { return None };
    // clone(ctx + 8, env.handle); ctx.app = app
    let cloned = passed(body, clone, "rsi") == Some(("mov", format!("qword ptr [{env} + 8]").as_str()));
    let app_set = body[clone..set].iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with("qword ptr [") && x.op_str.ends_with(&format!(", {app}")));
    // set_text(state, 1, 0, &ctx), then drop(ctx + 0x10)
    let empty = passed_reg(body, set, "rdi")? == state && passed_number(body, set, "rsi") == Some(1) && passed_number(body, set, "rdx") == Some(0)
        && passed_reg(body, set, "rcx").as_deref() == Some("rsp");
    let dropped = passed(body, drop, "rdi") == Some(("lea", "[rsp + 0x10]"));
    (cloned && app_set && empty && dropped).then_some(())?;
    Some((target(&body[set])?, target(&body[clone])?, target(&body[drop])?))
}

// ---------------------------------------------------------------- the "/" picker

const ROWS: i64 = 0x40;
const COUNT: i64 = 0x48;
const INDEX: i64 = 0xa8;
const KIND: i64 = 0xb0;
const CHOSEN: i64 = 0xb4;

struct Picker { enter: u64, go: u64, state: i64 }

/// As phxpatch._picker on Windows: Cinder sets the highlighted row past the last one so that `enter`
/// takes its own "no row" way; that way is checked here.
fn picker(s: &Scan) -> R<Arc<Picker>> {
    s.memo("_lx_composer_picker", || {
        let p = send(s)?;
        let state = p.state;
        let ins = s.lx_body(p.send, None)?;
        if !ins.iter().any(|x| x.mnemonic == "cmp" && rmatch(&format!(r"byte ptr \[\w+ \+ {:#x}\], 0$", state + CHOSEN), &x.op_str).is_some()) {
            miss!("picker: pane_send does not ask for a highlighted row at {:#x}", state + CHOSEN);
        }
        // `mov qword ptr [pane + state], 2` closes the picker
        let needle = [&le32(state, "picker_state")?[..], &[2, 0, 0, 0]].concat();
        let mut hits = BTreeSet::new();
        for &f in s.lx_scan(&esc(&needle), Some(0x500), None).keys() {
            if chooses(s, &s.lx_body(f, None)?, state)? { hits.insert(f); }
        }
        let enter = one(hits, "picker_enter")?;
        let mut slots = s.qword_hits(enter);
        for j in s.rel32_sites(0xE9, enter) { slots.extend(s.qword_hits(j)); }
        let table = one(slots.into_iter().filter(|&q| q >= 0x30).map(|q| q - 0x30).filter(|&t| !s.refs(t).is_empty()), "the picker's table (picker_enter is entry 6)")?;
        let entry = |i: u64| -> R<u64> {
            let f = s.qword(table + 8 * i);
            let to = s.disasm(f, f + 6).ok().and_then(|d| d.first().filter(|x| x.mnemonic == "jmp").and_then(target)).unwrap_or(f);
            if !is_start(s, to) { miss!("the picker's table: entry {i} is no function"); }
            Ok(to)
        };
        // entry 8 is for a picker opened by "@" alone: `kind` holds a character
        let mention = s.lx_body(entry(8)?, Some(0x100))?;
        if !mention.iter().any(|x| x.mnemonic == "cmp" && x.op_str == format!("dword ptr [rdi + {:#x}], 0x40", state + KIND)) {
            miss!("picker_kind: entry 8 does not compare {:#x} with '@'", state + KIND);
        }
        let go = entry(5)?;
        let ins = s.lx_body(go, None)?;
        if size(s, go) > 0x400 || ins.iter().find(|x| x.mnemonic == "cmp").is_none_or(|x| x.op_str != format!("dword ptr [rdi + {state:#x}], 2"))
            || !ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"\w+, qword ptr \[\w+ \+ {:#x}\]$", state + INDEX), &x.op_str).is_some()) {
            miss!("picker_move: {go:#x} does not move the picker's highlighted row");
        }
        for f in [enter, go] {   // the hooks pass on three
            let ins = s.lx_body(f, None)?;
            let more = kept(&ins).into_iter().any(|(r, a)| !ARGS.contains(&r.as_str()) && matches!(a, "rcx" | "r8" | "r9"));
            if more || !stack_words(&ins).is_empty() { miss!("the picker: {f:#x} takes more than three arguments"); }
        }
        Ok(Picker { enter, go, state })
    })
}

/// Whether this is enter(pane, window, cx):
///   row = index < rows.len ? clone(rows[index]) : none; ...
///   if !(chosen && usable(&state)) { drop(state); state = closed; ..; pane_send(pane, window, cx) }
fn chooses(s: &Scan, ins: &[Ins], state: i64) -> R<bool> {
    let first = ins.iter().find(|x| x.mnemonic == "cmp").map_or("", |x| &x.op_str);
    if first != format!("dword ptr [rdi + {state:#x}], 2") { return Ok(false); }
    let is = |x: &Ins, m: &str, re: String| x.mnemonic == m && rmatch(&re, &x.op_str).is_some();
    let Some(k) = ins.iter().position(|x| is(x, "mov", format!(r"rax, qword ptr \[\w+ \+ {:#x}\]$", state + INDEX))) else { return Ok(false) };
    let head = &ins[k..(k + 9).min(ins.len())];
    if !head.iter().any(|x| is(x, "cmp", format!(r"rax, qword ptr \[\w+ \+ {:#x}\]$", state + COUNT)))
        || !head.iter().any(|x| is(x, "add", format!(r"\w+, qword ptr \[\w+ \+ {:#x}\]$", state + ROWS)))
        || !head.iter().any(|x| x.mnemonic == "jae") { return Ok(false); }
    let Some(k) = ins.iter().position(|x| is(x, "cmp", format!(r"byte ptr \[\w+ \+ {:#x}\], 1$", state + CHOSEN))) else { return Ok(false) };
    let ways = &ins[k + 1..];
    let Some(c) = ways.iter().take(6).position(|x| target(x).is_some() && x.mnemonic == "call") else { return Ok(false) };
    if ways[0].mnemonic != "jne" || ways.get(c + 1).is_none_or(|x| x.op_str != "al, al") || ways.get(c + 2).is_none_or(|x| x.mnemonic != "jne") { return Ok(false); }
    // usable(&state): `rax = [state + INDEX]; cmp rax, [state + COUNT]; jae <false>`
    let u = target(&ways[c]).unwrap();
    let leaf = s.disasm(u, u + 0x20)?;
    let ops: Vec<(&str, &str)> = leaf.iter().take(3).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    if ops.len() != 3 || ops[0] != ("mov", format!("rax, qword ptr [rdi + {INDEX:#x}]").as_str())
        || ops[1] != ("cmp", format!("rax, qword ptr [rdi + {COUNT:#x}]").as_str()) || ops[2].0 != "jae" { return Ok(false); }
    let ways = until_ret(ways);
    let closes: Vec<usize> = (0..ways.len()).filter(|&j| is(&ways[j], "mov", format!(r"qword ptr \[\w+ \+ {state:#x}\], 2$"))).collect();
    Ok(closes.len() == 1 && ways[closes[0]..].iter().filter(|x| x.mnemonic == "call").count() >= 2)
}

// ---------------------------------------------------------------- picked stickers

/// bool check(core, channel, u8 source, text, len): whether a picked sticker goes in the message box
/// (phxpatch._composer_sticker_draft). Its one caller ask(pane, source, cx) reads the channel and the
/// box's text; it ends in rule(source, text, len, uploads, stickers): in the box when there are any,
/// else for source 0 when there is text, for 1 when there are two words, for others never. The runtime
/// changes source 0 only: the sticker picker has to pass 0 and the autocomplete 1.
fn sticker_draft(s: &Scan) -> R<u64> {
    let p = send(s)?;
    let mut hits = BTreeSet::new();
    for f in s.string_funcs(STATE) {
        if size(s, f) > 0x240 { continue; }
        let ins = s.lx_body(f, None)?;
        let body = until_ret(&ins);
        let Some(source) = keeper(body, "rsi") else { continue };
        if !body.iter().any(|x| x.op_str == format!("esi, dword ptr [rdi + {:#x}]", p.composer)) { continue; }
        for k in 0..body.len() {
            let Some(c) = (body[k].mnemonic == "call").then(|| target(&body[k])).flatten() else { continue };
            if passed_reg(body, k, "rdx").as_deref() != Some(source.as_str()) || !is_start(s, c) || size(s, c) > 0x180 { continue; }
            if ends_in_rule(s, &s.lx_body(c, None)?)? && callers(s, c).len() == 1 { hits.insert((c, f)); }
        }
    }
    let (check, ask) = one(hits, "composer_sticker_draft")?;
    let mut picker = BTreeSet::new();
    let mut auto = BTreeSet::new();
    let autocomplete = locations(s, &format!("{DESKTOP_SRC}discord-desktop-chat/src\\chat\\autocomplete.rs"));
    for site in s.lx_callers(ask) {
        let Some((b, e)) = s.lx_fn(site) else { continue };
        let ins = s.disasm(b, e)?;
        let Some(k) = ins.iter().position(|x| x.address == site) else { continue };
        let n = passed_number(&ins, k, "rsi");
        if autocomplete.contains(&b) { auto.insert(n); }
        if names_picker(s, &ins) { picker.insert(n); }
    }
    if picker != BTreeSet::from([Some(0)]) || auto != BTreeSet::from([Some(1)]) {
        miss!("composer_sticker_draft: the sticker picker passes {picker:?} and the autocomplete {auto:?}, not 0 and 1");
    }
    Ok(check)
}

/// Whether the code has a panic Location in one of the expression picker's files.
fn names_picker(s: &Scan, ins: &[Ins]) -> bool {
    ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target).any(|v| {
        let (at, len) = (s.qword(v), s.qword(v + 8));
        v % 8 == 0 && (0x40..0x100).contains(&len) && s.img.read(at, len).windows(26).any(|w| w == b"/expression_picker_refresh")
    })
}

fn ends_in_rule(s: &Scan, ins: &[Ins]) -> R<bool> {
    let body = until_ret(ins);
    let held = kept(body);
    let Some(k) = body.iter().rposition(|x| x.mnemonic == "call") else { return Ok(false) };
    let from = |r: &str| passed_reg(body, k, r).and_then(|v| held.get(&v).copied());
    let Some(rule) = target(&body[k]) else { return Ok(false) };
    // rule(source, text, len, uploads, stickers)
    if from("rdi") != Some("rdx") || from("rsi") != Some("rcx") || from("rdx") != Some("r8") || !is_start(s, rule) || size(s, rule) > 0x80 { return Ok(false); }
    let r = s.lx_body(rule, None)?;
    let ops: Vec<(&str, &str)> = r.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    let at = |o: (&str, &str)| ops.iter().position(|&x| x == o);
    let (Some(any), Some(zero), Some(one)) = (at(("or", "ecx, r8d")), at(("test", "dil, dil")), at(("cmp", "eax, 1"))) else { return Ok(false) };
    Ok(any < zero && zero < one && ops[any..zero].iter().any(|x| x.0 == "jne") && ops[zero + 1].0 == "je" && ops[one + 1].0 == "jne")
}

// ---------------------------------------------------------------- picked GIFs

/// picked(pane, url, _, _, bool insert, window, cx), the pane's handler for a picked GIF
/// (phxpatch._gif_paste): without `insert` it calls the one function that sends the GIF's link
/// (submit_classify's other caller), with it it updates the message box with a closure that inserts a
/// space and the link, and sends nothing. GifPaste (runtime/plugins/gifPaste) sets `insert`.
fn gif_pick(s: &Scan) -> R<u64> {
    let p = send(s)?;
    let update = super::native::symbol(s, "ui_update_entity")?;
    let mut hits = BTreeSet::new();
    for sender in callers(s, p.classify).into_iter().filter(|&f| f != p.send) {
        let sites = s.lx_callers(sender);
        let [site] = sites[..] else { continue };
        let Some((b, e)) = s.lx_fn(site) else { continue };
        let ins = s.disasm(b, e)?;
        let Some(path) = insert_path(&ins, site, p.composer) else { continue };
        if calls_to(path, update).len() != 1 { continue; }
        let links = path.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target)
            .filter(|&v| v % 8 == 0 && s.qword(v + 16) == 8 && is_start(s, s.qword(v + 32)));
        let mut inserts = 0;
        for v in links {
            if inserts_link(s, &s.lx_body(s.qword(v + 32), Some(0x200))?) { inserts += 1; }
        }
        if inserts == 1 { hits.insert(b); }
    }
    one(hits, "gif_picker_chat_pick (a picked GIF: sent, or its link put in the message box)")
}

/// The handler's way with `insert` set, which has the message box in it and leaves before the send at
/// `site`; None when it is no such handler. The flag's only other use is handing it to the callback that
/// opened the picker (`movzx ecx, flag`), and there is one argument on the stack (cx).
fn insert_path(ins: &[Ins], site: u64, composer: i64) -> Option<&[Ins]> {
    let flag = keeper(ins, "r8")?;
    let pane = keeper(ins, "rdi")?;
    if stack_words(ins) != BTreeSet::from([1]) { return None; }
    let is_flag = |x: &Ins| x.op_str.split(|c: char| !c.is_ascii_alphanumeric()).any(|r| !r.is_empty() && wide(r) == flag);
    let test = ins.iter().position(|x| x.mnemonic == "test" && is_flag(x))?;
    if ins[..test].iter().skip_while(|x| x.mnemonic != "call").filter(|x| is_flag(x)).any(|x| x.mnemonic != "movzx" || wide(dest(x)) != "rcx") { return None; }
    let send = ins.iter().position(|x| x.address == site)?;
    if ins[test + 1].mnemonic != "je" { return None; }
    let to = ins.iter().position(|x| Some(x.address as i64) == parse_int(&ins[test + 1].op_str))?;
    if to <= test || send < to || ins[to..send].iter().any(|x| matches!(x.mnemonic.as_str(), "ret" | "jmp")) { return None; }
    // the insert's way out is before the send's block
    let path = until_ret(&ins[test + 2..to]);
    let boxed = path.iter().any(|x| x.mnemonic == "lea" && x.op_str.ends_with(&format!(", [{pane} + {composer:#x}]")));
    (boxed && path.last()?.mnemonic == "ret").then_some(path)
}

/// Whether the closure inserts " " and then, with the same function, another text.
fn inserts_link(s: &Scan, ins: &[Ins]) -> bool {
    let body = until_ret(ins);
    (0..body.len()).any(|k| {
        body[k].mnemonic == "call" && passed_number(body, k, "rdx") == Some(1)
            && body[..k].iter().rev().take_while(|x| x.mnemonic != "call").find(|x| x.mnemonic == "lea" && x.op_str.starts_with("rsi, "))
                .and_then(rip_target).is_some_and(|v| *s.img.read(v, 1) == *b" ")
            && target(&body[k]).is_some_and(|f| calls_to(&body[k + 1..], f).len() == 1)
    })
}

// ---------------------------------------------------------------- the "+" button

struct Plus { clicked: u64, update: u64, bounds: i64 }

/// plus_clicked(pane, clicks, window, cx), where the pane keeps the Rc cell with the button's bounds, and
/// update(&weak pane, window, app, &closure, vtable), which runs a closure on the pane if it is still
/// there. The message box's render makes the button keyed "ta-attach"; right after the key it clones the
/// cell and gives the button a click listener, which hands update a closure whose call is a thunk to
/// plus_clicked (phxpatch.sym_composer_plus_clicked). BetterUploadButton (runtime/plugins/betterUploadButton).
fn plus(s: &Scan) -> R<Arc<Plus>> {
    s.memo("_lx_composer_plus", || {
        const KEY: &str = "ta-attach";
        let render = one(s.string_funcs(KEY), "the message box's render (uses \"ta-attach\")")?;
        let ins = s.lx_body(render, None)?;
        let is_key = |x: &Ins| x.mnemonic == "lea" && rip_target(x).is_some_and(|v| *s.img.read(v, KEY.len() as u64) == *KEY.as_bytes());
        let Some(k) = ins.iter().rposition(is_key) else { miss!("composer_plus_clicked: no \"ta-attach\" in {render:#x}") };
        let Some(bounds) = cloned_cell(&ins[k..(k + 400).min(ins.len())], send(s)?.composer) else { miss!("composer_plus_bounds: the \"+\" button's cell is not taken from the pane") };
        // on_click(button, listener) -> the listener's call -> .. -> update(.., the closure with the thunk)
        let mut level: BTreeSet<u64> = s.lx_direct(&ins[k..(k + 60).min(ins.len())]).into_iter().collect();
        let mut seen = level.clone();
        let mut hits = BTreeSet::new();
        for _ in 0..4 {
            let mut next = BTreeSet::new();
            for &f in &level {
                if !is_start(s, f) || size(s, f) > 0x200 { continue; }
                let body = s.lx_body(f, None)?;
                for (i, x) in body.iter().enumerate().filter(|(_, x)| x.mnemonic == "lea") {
                    let Some(v) = rip_target(x).filter(|v| v % 8 == 0) else { continue };
                    let call = s.qword(v + 40);
                    if is_start(s, call) && size(s, call) < 0x40 {
                        if let Some(to) = click_thunk(&s.lx_body(call, None)?) {
                            let c = i + body[i..].iter().position(|x| x.mnemonic == "call").unwrap_or(0);
                            if let Some(update) = target(&body[c]).filter(|_| dest(x) == "r8") { hits.insert((to, update)); }
                        }
                    }
                    if is_start(s, s.qword(v + 32)) { next.insert(s.qword(v + 32)); }
                }
                next.extend(s.lx_direct(&body).into_iter().chain(body.iter().filter_map(target)));
            }
            if !hits.is_empty() { break; }
            level = next.into_iter().filter(|&c| seen.insert(c)).collect();
        }
        let (clicked, update) = one(hits, "composer_plus_clicked (the \"+\" button's click listener)")?;
        if !is_start(s, clicked) || size(s, clicked) > 0x200 || !counts_clicks(&s.lx_body(clicked, None)?) {
            miss!("composer_plus_clicked: {clicked:#x} is not (pane, clicks, window, cx)");
        }
        let entity = super::native::symbol(s, "ui_update_entity")?;
        if !is_start(s, update) || size(s, update) > 0x200 || !s.string_funcs(PANE).contains(&update) || !updates(&s.lx_body(update, None)?, entity) {
            miss!("chat_pane_update: {update:#x} is not (&weak pane, window, app, &closure, vtable)");
        }
        Ok(Plus { clicked, update, bounds })
    })
}

/// Whether it upgrades the weak handle in its first argument, and only then updates the entity: with the
/// App in its third argument and a closure that keeps the other three.
fn updates(ins: &[Ins], entity: u64) -> bool {
    let kept_in = |a: &str| keeper(ins, a);
    let (Some(window), Some(app), Some(env), Some(vtable)) = (kept_in("rsi"), kept_in("rdx"), kept_in("rcx"), kept_in("r8")) else { return false };
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").collect();
    let at = calls_to(ins, entity);
    let (Some(&up), [at]) = (calls.first(), &at[..]) else { return false };
    let at = *at;
    let stored: Vec<&str> = ins[up..at.max(up)].iter().filter(|x| x.mnemonic == "mov" && dest(x).starts_with("qword ptr [rsp")).filter_map(|x| x.op_str.split_once(", ").map(|v| v.1)).collect();
    passed(ins, up, "rsi") == Some(("mov", "rdi")) && passed_reg(ins, at, "rdi") == Some(app)
        && stored.windows(3).any(|w| w == [env.as_str(), vtable.as_str(), window.as_str()])
        && ins[up..at].windows(2).any(|w| w[0].op_str == "eax, eax" && w[1].mnemonic == "je") && stack_words(ins).is_empty()
}

/// `mov pane, slot; mov cell, [pane + H]; inc qword ptr [cell]` first after the button's key: H. The slot
/// is the pane's when the code that follows reads the message box (`[pane + composer]`) from it too,
/// before anything else is stored there.
fn cloned_cell(after: &[Ins], composer: i64) -> Option<i64> {
    let i = after.iter().position(|x| x.mnemonic == "inc")?;
    let cell = rmatch(r"qword ptr \[(r\w+)\]$", &after[i].op_str)?[1].to_string();
    let m = rmatch(&format!(r"{cell}, qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$"), &after[i.checked_sub(1)?].op_str)?;
    let from = &after[i.checked_sub(2)?];
    let slot = from.op_str.split_once(", ")?.1;
    if from.mnemonic != "mov" || dest(from) != &m[1] || !slot.starts_with("qword ptr [rsp + ") { return None; }
    let same = &after[i..];
    let same = &same[..same.iter().position(|x| writes(x) && dest(x) == slot).unwrap_or(same.len())];
    let boxed = same.windows(2).any(|w| w[0].mnemonic == "mov" && w[0].op_str.ends_with(&format!(", {slot}"))
        && w[1].op_str.contains(&format!("[{} + {composer:#x}]", dest(&w[0]))));
    boxed.then(|| parse_int(&m[2]))?
}

/// `click(&env, pane, window, cx)`, which gives its event's click count on: 1 for a click that is not the
/// mouse's, else the mouse event's. Its jump's target.
fn click_thunk(ins: &[Ins]) -> Option<u64> {
    let ops: Vec<String> = ins.iter().map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    let [a, b, c, d, e, f, g, h] = &ops[..] else { return None };
    let shape = a == "mov rax, rsi" && rmatch(r"mov rdi, qword ptr \[rdi \+ (0x[0-9a-f]+|\d)\]$", b).is_some() && c == "mov esi, 1"
        && rmatch(r"cmp byte ptr \[rdi \+ 0x[0-9a-f]+\], 2$", d).is_some() && e.starts_with("je ")
        && rmatch(r"mov rsi, qword ptr \[rdi \+ (0x[0-9a-f]+|\d)\]$", f).is_some() && g == "mov rdi, rax" && h.starts_with("jmp 0x");
    (shape && parse_int(&ins[4].op_str)? as u64 == ins[6].address).then(|| target(&ins[7]))?
}

/// Whether it looks at the pane's channel first, compares its second argument with 2 (a double click)
/// and takes four arguments.
fn counts_clicks(ins: &[Ins]) -> bool {
    let held = kept(ins);
    let Some(count) = keeper(ins, "rsi") else { return false };
    ins.iter().find(|x| x.mnemonic == "cmp").is_some_and(|x| x.op_str == "dword ptr [rdi], 1")
        && ins.iter().any(|x| x.mnemonic == "cmp" && x.op_str == format!("{count}, 2"))
        && stack_words(ins).is_empty() && !held.iter().any(|(r, a)| !ARGS.contains(&r.as_str()) && matches!(*a, "r8" | "r9"))
}

// ---------------------------------------------------------------- the character counter

struct Counter { props: u64, render: u64, number_call: u64, fields: [i64; 5] }

/// The message box's counter: chat/composer.rs builds "char-count-host" with counter_props(out, text,
/// len, max) and counter_render(&props, ..) (phxpatch.sym_char_counter_*). The render makes the number
/// with its first SmolStr::new, whose call Cinder replaces (number_call) to show count/max.
fn counter(s: &Scan) -> R<Arc<Counter>> {
    s.memo("_lx_char_counter", || {
        let hosts = s.string_funcs("char-count-host");
        let composer = locations(s, &format!("{DESKTOP_SRC}discord-desktop-chat/src\\chat\\composer.rs"));
        let mut props = BTreeSet::new();
        for f in hosts.iter().flat_map(|&h| callers(s, h)).filter(|f| composer.contains(f)).collect::<BTreeSet<_>>() {
            for c in s.lx_direct(&s.lx_body(f, None)?).into_iter().collect::<BTreeSet<_>>() {
                if !is_start(s, c) || size(s, c) > 0x200 { continue; }
                if let Some(v) = counts(&s.lx_body(c, None)?) { props.insert((c, v)); }
            }
        }
        let (props, fields) = one(props, "char_counter_props")?;
        // the render: the nearest "SlateCharacterCount" function under each host, all the same one
        let renders = s.string_funcs("SlateCharacterCount");
        let mut hits = BTreeSet::new();
        for &h in &hosts {
            let (mut level, mut seen) = (BTreeSet::from([h]), BTreeSet::from([h]));
            for _ in 0..4 {
                if level.len() > 256 { break; }
                let mut next = BTreeSet::new();
                for &f in &level {
                    if let Some((b, e)) = s.lx_fn(f) { next.extend(s.lx_direct(&s.disasm(b, e)?).into_iter().filter(|c| seen.insert(*c))); }
                }
                let found: Vec<u64> = next.intersection(&renders).copied().collect();
                if !found.is_empty() { hits.extend(found); break; }
                level = next;
            }
        }
        let render = one(hits, "char_counter_render (under char-count-host)")?;
        let ins = s.lx_body(render, None)?;
        let kind = ins.iter().find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"(e\w+), dword ptr \[rdi\]$", &x.op_str).map(|m| m[1].to_string())).flatten());
        let first = ins.iter().find(|x| x.mnemonic == "cmp").map(|x| x.op_str.clone());
        let left = ins.iter().take(24).any(|x| x.mnemonic == "mov" && rmatch(r"r\w+, qword ptr \[rdi \+ (0x[0-9a-f]+|\d)\]$", &x.op_str).and_then(|m| parse_int(&m[1])) == Some(fields[0]));
        if kind.is_none() || first != kind.map(|r| format!("{r}, 1")) || !left { miss!("char_counter_render: {render:#x} does not take the counter's props"); }
        let new = super::modal::symbol(s, "smol_str_new")?;
        let Some(&k) = calls_to(&ins, new).first() else { miss!("char_counter_render: no SmolStr::new") };
        // before it: the number's to_string only
        if ins[..k].iter().filter(|x| x.mnemonic == "call").count() != 1 { miss!("char_counter_render: the number is not its first text"); }
        Ok(Counter { props, render, number_call: ins[k].address, fields })
    })
}

/// counter_props' offsets in what it fills: remaining, max, count, flair, upsell.
fn counts(ins: &[Ins]) -> Option<[i64; 5]> {
    let body = until_ret(ins);
    let (out, max) = (keeper(body, "rdi")?, keeper(body, "rcx")?);
    if !body.iter().any(|x| x.mnemonic == "cmp" && x.op_str.ends_with(", 0x7d1")) || !body.iter().any(|x| x.op_str == format!("qword ptr [{out}], 2")) { return None; }
    // count(text, len), then `left = max - count`
    let c = body.iter().position(|x| x.mnemonic == "call")?;
    let held = kept(body);
    let given = |r: &str| passed_reg(body, c, r).or(Some(r.to_string())).and_then(|v| match v.as_str() { "rsi" => Some("rsi"), "rdx" => Some("rdx"), v => held.get(v).copied() });
    if given("rdi") != Some("rsi") || given("rsi") != Some("rdx") { return None; }
    let count = body[c + 1..].iter().filter_map(reg_move).find(|m| m.1 == "rax")?.0;
    let left = body[c + 1..].iter().find(|x| x.mnemonic == "sub" && x.op_str.ends_with(", rax")).map(|x| dest(x).to_string())?;
    // the stores: mov [out + at], register
    let mut words = HashMap::new();
    let mut bytes = Vec::new();
    for x in body.iter().filter(|x| x.mnemonic == "mov") {
        if let Some(m) = rmatch(&format!(r"qword ptr \[{out} \+ (0x[0-9a-f]+|\d)\], (r\w+)$"), &x.op_str) {
            if words.insert(m[2].to_string(), parse_int(&m[1])?).is_some() { return None; }
        } else if let Some(m) = rmatch(&format!(r"byte ptr \[{out} \+ (0x[0-9a-f]+)\], (\w+)$"), &x.op_str) {
            bytes.push((m[2].to_string(), parse_int(&m[1])?));
        }
    }
    // upsell: the byte that is 2, or 0xff for none; flair: the other
    let none = body.iter().find(|x| x.mnemonic == "mov" && x.op_str.ends_with("l, 0xff")).map(|x| dest(x).to_string())?;
    let [a, b] = &bytes[..] else { return None };
    let (upsell, flair) = if a.0 == none { (a.1, b.1) } else if b.0 == none { (b.1, a.1) } else { return None };
    (words.len() == 3).then_some(())?;
    Some([*words.get(&left)?, *words.get(&max)?, *words.get(&count)?, flair, upsell])
}

// ---------------------------------------------------------------- the ":" autocomplete

struct Emoji { query: u64, search: u64, rows_drop: u64 }

/// emoji_query(&mut Vec<Row>, store, channel, ..) hands its Vec to its one search(out, store, channel,
/// text, len, .., limit, ..) of twelve arguments; the limit, the tenth, is only the count its matches
/// are cut to, and 0 cuts nothing (phxpatch.sym_emoji_search). emoji_rows_drop(rows, n) is what a
/// caller of emoji_query cuts that Vec with.
fn emoji(s: &Scan) -> R<Arc<Emoji>> {
    s.memo("_lx_emoji_query", || {
        let mut hits = BTreeSet::new();
        for f in locations(s, &format!("{CRATES}expressions/src\\autocomplete.rs")) {
            let sites = s.lx_callers(f);
            let [site] = sites[..] else { continue };
            let Some((q, e)) = s.lx_fn(site) else { continue };
            if e - q > 0x300 { continue; }
            if asks(&s.disasm(q, e)?, site) && cuts_to(s, &s.lx_body(f, None)?)? { hits.insert((q, f)); }
        }
        let (query, search) = one(hits, "emoji_search (called with the query's own Vec)")?;
        // `imul rdi, n, 0x130; add rdi, [vec.ptr]; ..; call drop`
        let mut drops = BTreeSet::new();
        for site in s.lx_callers(query) {
            let Some((b, e)) = s.lx_fn(site) else { continue };
            let ins = s.disasm(b, e)?;
            let Some(at) = ins.iter().position(|x| x.address == site) else { continue };
            let Some(("lea", v)) = passed(&ins, at, "rdi") else { continue };
            let Some(vec) = rmatch(r"\[rsp \+ (0x[0-9a-f]+)\]$", v).and_then(|m| parse_int(&m[1])) else { continue };
            for w in ins.windows(5) {
                if w[0].mnemonic != "imul" || !w[0].op_str.starts_with("rdi, ") || !w[0].op_str.ends_with(&format!(", {ROW}")) { continue; }
                if w[1].op_str != format!("rdi, qword ptr [rsp + {:#x}]", vec + 8) { continue; }
                if let Some(c) = w[2..].iter().find(|x| x.mnemonic == "call").and_then(target) { drops.insert(c); }
            }
        }
        let rows_drop = one(drops, "emoji_rows_drop (what emoji_query's Vec is cut with)")?;
        let ins = s.lx_body(rows_drop, None)?;
        let body = until_ret(&ins);
        if !is_start(s, rows_drop) || size(s, rows_drop) > 0x100 || !body.iter().take(8).any(|x| x.mnemonic == "test" && x.op_str == "rsi, rsi")
            || body.iter().filter(|x| x.mnemonic == "call").count() != 1 || !body.iter().any(|x| x.mnemonic == "add" && x.op_str.ends_with(&format!(", {ROW}"))) {
            miss!("emoji_rows_drop: {rows_drop:#x} is not a loop over {ROW}-byte rows");
        }
        Ok(Emoji { query, search, rows_drop })
    })
}

/// Whether emoji_query gives the call at `site` its own Vec, six words on the stack, and neither writes
/// to the Vec nor uses the result afterwards.
fn asks(ins: &[Ins], site: u64) -> bool {
    let Some(k) = ins.iter().position(|x| x.address == site) else { return false };
    // the Vec is kept in a register or a stack slot
    let slot = ins.iter().take(24).find_map(|x| rmatch(r"qword ptr \[(rsp(?: \+ 0x[0-9a-f]+)?)\], rdi$", &x.op_str).map(|m| m[1].to_string()));
    let own = match passed(ins, k, "rdi") {
        Some(("mov", v)) => slot.as_ref().is_some_and(|m| v == format!("qword ptr [{m}]")) || keeper(ins, "rdi").is_some_and(|r| v == r),
        _ => false,
    };
    let words = ins[..k].iter().rev().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')).filter(|x| x.mnemonic == "push").count();
    let after = until_ret(&ins[k + 1..]);
    let uses = |x: &Ins| x.op_str.split_once(", ").is_some_and(|v| rmatch(r"(.*\W)?(rax|eax|al|rdx|edx|dl|xmm0)\b", v.1).is_some());
    own && words == 6 && !after.iter().take_while(|x| x.mnemonic != "call").any(uses)
        && !after.iter().any(|x| rmatch(r"\w+ ptr \[(rax|rbx|rbp|r1[2-5])", &x.op_str).is_some())
}

/// Whether the search's tenth argument is only `truncate(&matches, limit)`, which skips a limit of 0.
fn cuts_to(s: &Scan, ins: &[Ins]) -> R<bool> {
    let words = stack_words(ins);
    let slot = format!("[rsp + {:#x}]", frame(ins) + 8 * 3);   // the stack's fourth word
    if words.iter().any(|&w| w > 6) || !words.contains(&4) { return Ok(false); }
    let uses: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].op_str.contains(&slot)).collect();
    let [k] = uses[..] else { return Ok(false) };
    if ins[k].op_str != format!("rsi, qword ptr {slot}") { return Ok(false); }
    let Some(f) = ins.get(k + 1).and_then(target) else { return Ok(false) };
    if !is_start(s, f) { return Ok(false); }
    let body = s.lx_body(f, Some(0x100))?;
    let Some(limit) = keeper(&body, "rsi") else { return Ok(false) };
    // `test limit, limit; je past`, past being after its drop call
    Ok(body.windows(2).any(|w| {
        let past = w[1].op_str.strip_prefix("0x").and(parse_int(&w[1].op_str)).unwrap_or(0) as u64;
        w[0].mnemonic == "test" && w[0].op_str == format!("{limit}, {limit}") && w[1].mnemonic == "je"
            && body.iter().any(|c| c.mnemonic == "call" && c.address > w[1].address && c.address < past)
            && body.iter().any(|c| c.address == past)
    }))
}

// ---------------------------------------------------------------- pasted links, discord:// links

/// format!("[{}]({})") as Rust stores it: a literal piece "[", an argument, "](", an argument, ")".
const LINK_TEMPLATE: &[u8] = b"\x01[\xc0\x02](\xc0\x01)\x00";

/// masked(out, selection, len, pasted, len) -> Option<String>: the one user of that template which
/// parses both texts with the same parser, checks each for None and answers None as -1
/// (phxpatch._masked_link_paste). It is only called through the editors' trait object.
fn masked_link(s: &Scan) -> R<u64> {
    let (at, n) = s.img.rodata;
    let mut hits = BTreeSet::new();
    for (prva, piece) in s.img.file_pieces(at, n) {
        for i in memchr::memmem::find_iter(piece, LINK_TEMPLATE) {
            for f in s.refs(prva + i as u64).into_iter().filter_map(|r| s.lx_fn(r)).map(|f| f.0).collect::<BTreeSet<_>>() {
                if masks(&s.lx_body(f, None)?) && s.lx_callers(f).is_empty() { hits.insert(f); }
            }
        }
    }
    one(hits, "masked_link_paste (format!(\"[{}]({})\"))")
}

fn masks(ins: &[Ins]) -> bool {
    let body = until_ret(ins);
    let (Some(out), Some(sel), Some(len)) = (keeper(body, "rdi"), keeper(body, "rsi"), keeper(body, "rdx")) else { return false };
    // the pasted text is trimmed first: (rcx, r8)
    let Some(c) = body.iter().position(|x| x.mnemonic == "call") else { return false };
    if passed_reg(body, c, "rdi").as_deref() != Some("rcx") || passed_reg(body, c, "rsi").as_deref() != Some("r8") || !returns_out(body) { return false; }
    if !body.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("qword ptr [{out}], 0xffffffffffffffff")) || !stack_words(body).is_empty() { return false; }
    let checked: Vec<usize> = (0..body.len()).filter(|&k| body[k].mnemonic == "call" && target(&body[k]).is_some()
        && body.get(k + 1).is_some_and(|x| x.mnemonic == "cmp" && x.op_str.starts_with("qword ptr [rsp") && x.op_str.ends_with(", -1"))).collect();
    let [a, b] = checked[..] else { return false };
    target(&body[a]) == target(&body[b]) && passed_reg(body, b, "rsi") == Some(sel) && passed_reg(body, b, "rdx") == Some(len)
}

/// open(url, len, app): Phoenix's handler for a discord:// link the OS hands it (phxpatch.sym_deep_link_open).
/// It resolves the active window and passes (window, url, len, false, app) to the dispatcher, the
/// function logging "deep link: nothing in the app". The dispatcher's other callers pass true.
fn deep_link(s: &Scan) -> R<u64> {
    let dispatch = one(s.string_funcs("deep link: nothing in the app"), "the deep link dispatcher")?;
    let mut hits = BTreeSet::new();
    for site in s.lx_callers(dispatch) {
        let Some((b, e)) = s.lx_fn(site) else { continue };
        if e - b > 0x200 { continue; }
        if opens(&s.disasm(b, e)?, site) { hits.insert(b); }
    }
    one(hits, "deep_link_open (hands a link to the dispatcher)")
}

fn opens(ins: &[Ins], site: u64) -> bool {
    let held = kept(ins);
    let Some(k) = ins.iter().position(|x| x.address == site) else { return false };
    let from = |r: &str| passed_reg(ins, k, r).and_then(|v| held.get(&v).copied());
    from("rsi") == Some("rdi") && from("rdx") == Some("rsi") && from("r8") == Some("rdx") && passed_number(ins, k, "rcx") == Some(0)
        && stack_words(ins).is_empty() && !held.iter().any(|(r, a)| !ARGS.contains(&r.as_str()) && matches!(*a, "rcx" | "r8" | "r9"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    /// The same with one line changed.
    fn but<'a>(lines: &[&'a str], from: &str, to: &'a str) -> Vec<Ins> {
        assert!(lines.contains(&from), "{from}");
        code(&lines.iter().map(|&l| if l == from { to } else { l }).collect::<Vec<_>>())
    }

    #[test]
    fn arguments_are_followed_into_a_call() {
        const F: [&str; 14] = ["push rbx", "sub rsp, 0x20", "mov rbx, r8", "mov r15, rcx", "mov r12, rdx", "mov r13, rsi", "mov r14, rdi",
                               "call 0x1000", "mov rdi, r14", "mov rsi, r13", "mov rdx, r12", "mov rcx, r15", "mov r8, rbx", "call 0x2000"];
        assert!(passes_five(&code(&F), 13));
        assert!(!passes_five(&but(&F, "mov rcx, r15", "mov rcx, rbx"), 13));      // two of them swapped
        assert!(!passes_five(&but(&F, "mov r12, rdx", "lea r12, [rdx + 8]"), 13)); // another value
        assert!(!passes_five(&but(&F, "mov rdx, r12", "nop"), 13));               // the call before left it
        let ins = code(&["xor ecx, ecx", "mov esi, 1", "movzx edx, bl", "lea rdi, [rsp + 8]", "call 0x1000"]);
        assert_eq!((passed_number(&ins, 4, "rcx"), passed_number(&ins, 4, "rsi"), passed_number(&ins, 4, "rdx")), (Some(0), Some(1), None));
        assert_eq!((passed_reg(&ins, 4, "rdx").as_deref(), passed(&ins, 4, "rdi")), (Some("rbx"), Some(("lea", "[rsp + 8]"))));
        assert_eq!((wide("r9d"), wide("bpl"), wide("r12b"), wide("rsp")), ("r9".into(), "rbp".into(), "r12".into(), "rsp".into()));
    }

    #[test]
    fn stack_arguments_are_counted() {
        let ins = code(&["push rbp", "sub rsp, 0x100", "mov rax, qword ptr [rsp + 0x110]", "mov qword ptr [rsp + 0x40], rax",
                         "push qword ptr [rsp + 0x118]", "mov rcx, qword ptr [rsp + 0x130]", "call 0x1000", "add rsp, 8",
                         "mov rdx, qword ptr [rsp + 0x120]"]);
        assert_eq!(stack_words(&ins), BTreeSet::from([1, 3]));
    }

    const READ: [&str; 18] = ["push rbx", "sub rsp, 0x18", "lea rax, [rsi + 0x28]", "mov esi, dword ptr [rdi]", "mov edx, dword ptr [rdi + 4]",
        "mov rdi, rax", "call 0x1000", "test rax, rax", "je 0x40", "mov rbx, rax", "mov rsi, rax", "call qword ptr [rdx + 0x18]",
        "pcmpeqb xmm0, xmmword ptr [rip + 0x100]", "pmovmskb eax, xmm0", "jne 0x40", "mov rax, rbx", "add rsp, 0x18", "ret "];

    #[test]
    fn entity_read_is_the_plain_copy() {
        let type_id = 12 + 1 + 0x100;
        assert!(reads_entity(&code(&READ), 0x1000, type_id));
        assert!(!reads_entity(&code(&READ), 0x2000, type_id));
        assert!(!reads_entity(&code(&READ), 0x1000, type_id + 0x10));                              // another entity
        assert!(!reads_entity(&but(&READ, "mov rax, rbx", "mov rax, qword ptr [rbx + 0x38]"), 0x1000, type_id));   // a field of it
        assert!(!reads_entity(&but(&READ, "mov esi, dword ptr [rdi]", "mov esi, dword ptr [rsi]"), 0x1000, type_id));
    }

    const CLEAR: [&str; 19] = ["push rbx", "sub rsp, 0x40", "mov rbx, rcx", "mov r14, rsi", "mov r15, rdi", "mov rdi, rsi", "call qword ptr [rdx + 0x18]",
        "pcmpeqb xmm0, xmmword ptr [rip + 0x100]", "mov rsi, qword ptr [r15 + 8]", "lea rdi, [rsp + 8]", "call 0x1000", "mov qword ptr [rsp], rbx",
        "mov rcx, rsp", "mov rdi, r14", "mov esi, 1", "xor edx, edx", "call 0x2000", "lea rdi, [rsp + 0x10]", "call 0x3000"];

    #[test]
    fn the_clear_closure_names_its_three_functions() {
        let type_id = 7 + 1 + 0x100;
        assert_eq!(clears(&code(&CLEAR), type_id), Some((0x2000, 0x1000, 0x3000)));
        assert_eq!(clears(&but(&CLEAR, "xor edx, edx", "mov rdx, r15"), type_id), None);              // sets a text
        assert_eq!(clears(&but(&CLEAR, "lea rdi, [rsp + 0x10]", "lea rdi, [rsp + 8]"), type_id), None);
        assert_eq!(clears(&but(&CLEAR, "mov qword ptr [rsp], rbx", "nop"), type_id), None);          // no app in the context
        assert_eq!(clears(&code(&CLEAR), type_id + 0x10), None);
    }

    const PICK: [&str; 18] = ["push rbp", "sub rsp, 0x100", "mov r13, r9", "mov r15d, r8d", "mov r12, rdi", "call 0x1000", "mov rbp, qword ptr [rsp + 0x110]",
        "movzx ecx, r15b", "call 0x2000", "test r15b, r15b", "je 0x0000000f", "lea rsi, [r12 + 0x1a90]", "call 0x3000", "call 0x4000", "ret ",
        "mov rdi, r12", "call 0x5000", "ret "];

    #[test]
    fn a_picked_gif_is_put_in_the_box_with_the_flag_set() {
        assert_eq!(insert_path(&code(&PICK), 16, 0x1a90).map(|p| p.len()), Some(4));
        assert!(insert_path(&code(&PICK), 16, 0x1aa8).is_none());                                       // another box
        assert!(insert_path(&code(&PICK), 12, 0x1a90).is_none());                                       // the send is on the flag's way
        assert!(insert_path(&but(&PICK, "movzx ecx, r15b", "cmp r15b, 2"), 16, 0x1a90).is_none());      // the flag decides something else
        assert!(insert_path(&but(&PICK, "mov rbp, qword ptr [rsp + 0x110]", "mov rbp, qword ptr [rsp + 0x118]"), 16, 0x1a90).is_none());
    }

    const THUNK: [&str; 8] = ["mov rax, rsi", "mov rdi, qword ptr [rdi + 8]", "mov esi, 1", "cmp byte ptr [rdi + 0x2e], 2", "je 0x00000006",
        "mov rsi, qword ptr [rdi + 8]", "mov rdi, rax", "jmp 0x1000"];

    #[test]
    fn the_plus_button_gets_its_click_count() {
        assert_eq!(click_thunk(&code(&THUNK)), Some(0x1000));
        assert_eq!(click_thunk(&but(&THUNK, "je 0x00000006", "je 0x00000007")), None);
        assert_eq!(click_thunk(&but(&THUNK, "mov esi, 1", "mov esi, 2")), None);
        const CLICKED: [&str; 8] = ["push rbx", "cmp dword ptr [rdi], 1", "jne 0x40", "mov rbx, rcx", "mov r15, rdx", "mov r12, rsi", "call 0x1000", "cmp r12, 2"];
        assert!(counts_clicks(&code(&CLICKED)));
        assert!(!counts_clicks(&but(&CLICKED, "cmp r12, 2", "cmp r15, 2")));               // not the count
        assert!(!counts_clicks(&but(&CLICKED, "mov rbx, rcx", "mov rbx, r8")));             // a fifth argument
    }

    #[test]
    fn a_closure_runs_on_a_pane_that_is_still_there() {
        const F: [&str; 18] = ["sub rsp, 0x88", "mov r14, r8", "mov r12, rcx", "mov rbx, rdx", "mov r15, rsi", "mov rsi, rdi", "lea rdi, [rsp + 0x68]", "call 0x1000",
            "mov eax, dword ptr [rsp + 0x28]", "test eax, eax", "je 0x40", "mov qword ptr [rsp], r12", "mov qword ptr [rsp + 8], r14",
            "mov qword ptr [rsp + 0x10], r15", "mov byte ptr [rsp + 0x28], 0", "mov rdi, rbx", "call 0x2000", "ret "];
        assert!(updates(&code(&F), 0x2000));
        assert!(!updates(&code(&F), 0x3000));
        assert!(!updates(&but(&F, "test eax, eax", "nop"), 0x2000));                       // no look at whether it is there
        assert!(!updates(&but(&F, "mov rdi, rbx", "mov rdi, r15"), 0x2000));               // the window for the App
        assert!(!updates(&but(&F, "mov qword ptr [rsp + 8], r14", "mov qword ptr [rsp + 8], r15"), 0x2000));
    }

    #[test]
    fn the_plus_buttons_cell_is_the_panes() {
        const F: [&str; 6] = ["mov rax, qword ptr [rsp + 0x28]", "mov rdx, qword ptr [rax + 0x478]", "inc qword ptr [rdx]", "call 0x1000",
            "mov rax, qword ptr [rsp + 0x28]", "mov esi, dword ptr [rax + 0x1a90]"];
        assert_eq!(cloned_cell(&code(&F), 0x1a90), Some(0x478));
        assert_eq!(cloned_cell(&code(&F), 0x1aa8), None);                                              // another object's
        assert_eq!(cloned_cell(&but(&F, "call 0x1000", "mov qword ptr [rsp + 0x28], rbx"), 0x1a90), None);
        assert_eq!(cloned_cell(&but(&F, "mov rdx, qword ptr [rax + 0x478]", "mov rcx, qword ptr [rax + 0x478]"), 0x1a90), None);
    }

    const COUNTS: [&str; 27] = ["push rbx", "sub rsp, 0x28", "mov r14, rcx", "mov rbx, rdi", "mov rdi, rsi", "mov rsi, rdx", "call 0x1000",
        "mov r15, rax", "mov r12, r14", "sub r12, rax", "jae 0x10", "cmp r15, 0x7d1", "mov al, 2", "jbe 0x20", "call 0x2000", "mov al, 0xff",
        "mov qword ptr [rbx], r13", "mov qword ptr [rbx + 8], r12", "mov byte ptr [rbx + 0x28], al", "mov qword ptr [rbx + 0x30], r14",
        "mov qword ptr [rbx + 0x38], r15", "mov byte ptr [rbx + 0x40], bpl", "jmp 0x18", "mov qword ptr [rbx], 2", "mov rax, rbx", "pop rbx", "ret "];

    #[test]
    fn the_counters_offsets_are_read_from_its_stores() {
        assert_eq!(counts(&code(&COUNTS)), Some([8, 0x30, 0x38, 0x40, 0x28]));
        assert_eq!(counts(&but(&COUNTS, "mov qword ptr [rbx + 0x30], r14", "mov qword ptr [rbx + 0x50], r14")), Some([8, 0x50, 0x38, 0x40, 0x28]));
        assert_eq!(counts(&but(&COUNTS, "mov qword ptr [rbx], 2", "mov qword ptr [rbx], 3")), None);   // no "no counter"
        assert_eq!(counts(&but(&COUNTS, "mov al, 0xff", "mov al, 3")), None);
        assert_eq!(counts(&but(&COUNTS, "mov rdi, rsi", "mov rdi, rcx")), None);                      // counts something else
    }

    const MASKS: [&str; 24] = ["push rbx", "sub rsp, 0x80", "mov r14, rdx", "mov r15, rsi", "mov rbx, rdi", "mov rdi, rcx", "mov rsi, r8", "call 0x1000",
        "lea rdi, [rsp + 0x38]", "mov rsi, rax", "call 0x2000", "cmp qword ptr [rsp + 0x38], -1", "je 0x20", "lea rdi, [rsp + 8]", "mov rsi, r15", "mov rdx, r14",
        "call 0x2000", "cmp qword ptr [rsp + 8], -1", "je 0x30", "mov qword ptr [rbx], 0xffffffffffffffff", "mov rax, rbx", "add rsp, 0x80", "pop rbx", "ret "];

    #[test]
    fn the_masked_link_answers_none_as_minus_one() {
        assert!(masks(&code(&MASKS)));
        assert!(!masks(&but(&MASKS, "mov rax, rbx", "nop")));                                            // out is not returned
        assert!(!masks(&but(&MASKS, "mov qword ptr [rbx], 0xffffffffffffffff", "mov qword ptr [rbx], 0")));  // another None
        assert!(!masks(&but(&MASKS, "mov rsi, r15", "mov rsi, r14")));                                   // not the selection
    }

    const OPENS: [&str; 13] = ["push rbx", "sub rsp, 0x78", "mov rbx, rdx", "mov r14, rsi", "mov r15, rdi", "lea rdi, [rsp + 8]", "call 0x1000",
        "lea rdi, [rsp + 8]", "mov rsi, r15", "mov rdx, r14", "xor ecx, ecx", "mov r8, rbx", "call 0x2000"];

    #[test]
    fn a_link_goes_on_whole_and_unconfirmed() {
        assert!(opens(&code(&OPENS), 12));
        assert!(!opens(&but(&OPENS, "xor ecx, ecx", "mov ecx, 1"), 12));
        assert!(!opens(&but(&OPENS, "mov r8, rbx", "mov r8, r14"), 12));
        assert!(!opens(&but(&OPENS, "push rbx", "mov r12, rcx"), 12));                                   // takes a fourth argument
    }

    #[test]
    fn emoji_querys_own_vec_goes_to_the_search() {
        const Q: [&str; 16] = ["push rbx", "sub rsp, 0x68", "mov qword ptr [rsp], rdi", "call 0x1000", "je 0x10", "mov rdi, qword ptr [rsp]",
            "push rax", "push qword ptr [rsp + 0xa8]", "push qword ptr [rsp + 0x18]", "push 0", "push r10", "push rax", "call 0x2000",
            "add rsp, 0x30", "mov rax, qword ptr [rsp]", "ret "];
        assert!(asks(&code(&Q), 12));
        assert!(!asks(&but(&Q, "mov rdi, qword ptr [rsp]", "lea rdi, [rsp + 0x10]"), 12));               // a Vec of its own
        assert!(!asks(&but(&Q, "push 0", "nop"), 12));                                                   // five words
        assert!(!asks(&but(&Q, "add rsp, 0x30", "mov rcx, qword ptr [rax + 8]"), 12));                   // it looks at the result
    }
}
