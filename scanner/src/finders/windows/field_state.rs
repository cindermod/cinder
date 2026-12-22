//! Ports the finders of Discord's text field (phxpatch.py): the TextInput builder and FieldState, the
//! entity behind it (runtime/ui/native_page.cpp).
use super::clicks::RICH_TEXT_STATE;
use super::ui::{field_setters, first_most_called, moves_size, switch_row, takes_value_ptr, DIV};
use super::{calls_in, ranked_by_calls};
use crate::finders::util::{bre, par_map, parse_int, rip_target, tre, Miss, Scan, R};
use crate::{miss, patterns};
use std::collections::{BTreeMap, BTreeSet};

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "ui_text_input_placeholder" => text_input_placeholder(s),
        "ui_child_text_input" => child_text_input(s),
        "ui_field_state_new" => field_state_new(s),
        "ui_field_state_text" => field_state_text(s),
        "ui_field_set_value_call" => set_value_call(s),
        _ => Err(Miss::Error(format!("the text field group has no {name}"))),
    }
}

/// sizeof(TextInput).
const TEXT_INPUT: u64 = 0x310;
/// Where it keeps its placeholder.
const PLACEHOLDER: u32 = 0x1d8;

/// `sym_ui_text_input_placeholder`.
fn text_input_placeholder(s: &Scan) -> R<u64> {
    let mut found = Vec::new();
    for f in field_setters(s, PLACEHOLDER, TEXT_INPUT, b"") { if takes_value_ptr(s, f, PLACEHOLDER)? { found.push(f); } }
    let [f] = found[..] else { miss!("ui_text_input_placeholder: expected 1 setter, found {}", found.len()) };
    Ok(f)
}

/// `sym_ui_child_text_input`: Div::child::<TextInput>, among the Div::child copies within 0x1000
/// bytes of the one the Switch row calls last.
fn child_text_input(s: &Scan) -> R<u64> {
    let Some(near) = calls_in(&s.lx_body(switch_row(s)?, None)?).last() else { miss!("ui_child_text_input: the Switch row calls nothing") };
    let starts = &s.img.funcs()?.0;
    let mut found = Vec::new();
    for &f in &starts[starts.partition_point(|&f| (f as u64) + 0x1000 < near)..] {
        let f = f as u64;
        if f >= near + 0x1000 { break; }
        let e = s.func_of(f)?.1;
        if e - f > 0x100 { continue; }
        let c: Vec<u64> = calls_in(&s.disasm(f, e)?).collect();
        if c.len() >= 2 && moves_size(s, f, DIV, e - f) && moves_size(s, c[0], TEXT_INPUT, 0x80) { found.push(f); }
    }
    let [f] = found[..] else { miss!("ui_child_text_input: expected 1 Div::child::<TextInput> near the row's, found {}", found.len()) };
    Ok(f)
}

/// `_stack_args`: the highest argument number a function reads from its caller's frame (4: none), from
/// its `push`/`sub rsp`/`lea rbp, [rsp + X]` prologue; None for another shape.
pub fn stack_args(s: &Scan, f: u64) -> R<Option<u64>> {
    let (mut pushes, mut sub, mut rbp, mut top) = (0i64, None, None, 4);
    let after = |o: &str, p: &str| o.strip_prefix(p).and_then(|t| parse_int(t.trim_end_matches(']')));
    for (n, x) in s.lx_body(f, None)?.iter().enumerate() {
        if n < 16 {
            match x.mnemonic.as_str() {
                "push" => pushes += 1,
                "sub" if x.op_str.starts_with("rsp, 0x") => sub = after(&x.op_str, "rsp, "),
                "mov" if x.op_str.starts_with("eax, 0x") && sub.is_none() => sub = after(&x.op_str, "eax, "),   // for __chkstk
                "lea" if x.op_str.starts_with("rbp, [rsp + 0x") => rbp = after(&x.op_str, "rbp, [rsp + "),
                _ => {}
            }
            continue;
        }
        let (Some(sub), Some(rbp)) = (sub, rbp) else { return Ok(None) };
        for m in tre(r"\[rbp \+ (0x[0-9a-f]+)\]").captures_iter(&x.op_str) {
            let d = parse_int(&m[1]).unwrap() - (sub + 8 * pushes - rbp);
            if (0x28..=8 * 32).contains(&d) && d % 8 == 0 { top = top.max(d as u64 / 8); }
        }
    }
    Ok(Some(top))
}

/// `sym_ui_field_state_new`: App::new::<FieldState> with the plain FieldState::new as its closure: of
/// the copies that call the helper naming FieldState, the most called one with the fewest calls.
fn field_state_new(s: &Scan) -> R<u64> {
    let small: BTreeSet<u64> = s.strings("mana_gpui::field_state::FieldState").into_iter().flat_map(|t| s.refs(t)).filter_map(|r| s.lx_fn(r))
        .filter(|r| (0x50..=0xc0).contains(&(r.1 - r.0))).map(|r| r.0).collect();
    let Some(helper) = first_most_called(s, &small.into_iter().collect::<Vec<_>>()) else { miss!("field_state_new: no FieldState helper") };
    let mut copies: BTreeMap<u64, usize> = BTreeMap::new();
    for c in s.call_sites(helper) {
        let (b, e) = s.func_of(c)?;
        if (0x150..=0x400).contains(&(e - b)) && !copies.contains_key(&b) { copies.insert(b, calls_in(&s.disasm(b, e)?).count()); }
    }
    let Some(&fewest) = copies.values().min() else { miss!("field_state_new: no App::new::<FieldState> copies") };
    let ranked = ranked_by_calls(s, copies.iter().filter(|x| *x.1 == fewest).map(|x| *x.0));
    if ranked[0].0 < 3 || stack_args(s, ranked[0].1)? != Some(4) { miss!("field_state_new: best copy has {} callers", ranked[0].0); }
    Ok(ranked[0].1)
}

/// `_names_rich_text_state`.
fn names_rich_text_state(s: &Scan, f: u64) -> R<bool> {
    let names = s.strings(RICH_TEXT_STATE);
    let Some((b, e)) = s.lx_fn(f).filter(|r| r.1 - r.0 <= 0x600) else { return Ok(false) };
    Ok(s.disasm(b, e)?.iter().any(|x| x.mnemonic == "lea" && x.op_str.contains("rip") && rip_target(x).is_some_and(|t| names.contains(&t))))
}

/// `sym_ui_field_state_text`: its pattern can also fit another function; the right one names
/// RichTextState.
fn field_state_text(s: &Scan) -> R<u64> {
    let mut hits = Vec::new();
    for h in patterns::raw_matches(s, "ui_field_state_text", 16)? { if names_rich_text_state(s, h)? { hits.push(h); } }
    let [f] = hits[..] else { miss!("field_state_text: {} hits name RichTextState", hits.len()) };
    Ok(f)
}

/// The 16 bytes the first `pcmpeqb xmm0, [rip + X]` in the code at `f` compares with.
pub fn compared_type(s: &Scan, f: u64, code: &[u8]) -> Option<Vec<u8>> {
    let j = memchr::memmem::find(code, b"\x66\x0f\x74\x05")?;
    let at = (f as i64 + j as i64 + 8).checked_add(i32::from_le_bytes(code.get(j + 4..j + 8)?.try_into().unwrap()) as i64)?;
    Some(s.img.read(u64::try_from(at).ok()?, 16).into_owned())
}

/// `sym_ui_field_set_value_call`: FieldState::set_value's plain closure: it takes its String, checks
/// FieldState's TypeId (the constant field_state_new loads) and calls a RichTextState setter.
fn set_value_call(s: &Scan) -> R<u64> {
    let new = patterns::symbol(s, "ui_field_state_new").or_else(|_| field_state_new(s))?;
    let (_, e) = s.func_of(new)?;
    let ins = s.disasm(new, e)?;
    let ty = ins.iter().filter(|x| x.mnemonic.starts_with("mov") && x.op_str.contains("xmm") && x.op_str.contains("rip")).filter_map(rip_target).next_back();
    let Some(ty) = ty.map(|t| s.img.read(t, 16).into_owned()) else { miss!("set_value closure: FieldState TypeId not found in field_state_new") };
    let funcs = s.functions_sized(0xa0..=0x160)?;
    let takes = bre(r"\x48\x83[\x08-\x0f]\xff|\x48\xc7[\x00-\x07]\xff\xff\xff\xff");   // `or`/`mov qword [r], -1`
    let fits = par_map(s.img.pool(), &funcs, |&(b, e)| {
        let w = s.img.read(b, e - b);
        compared_type(s, b, &w).is_some_and(|t| t == ty) && takes.is_match(&w[..w.len().min(0x50)])
    });
    let mut found = BTreeSet::new();
    for &(b, e) in funcs.iter().zip(fits).filter(|x| x.1).map(|x| x.0) {
        for t in calls_in(&s.disasm(b, e)?) {
            if s.lx_fn(t).is_some_and(|r| r.1 - r.0 >= 0x180) && names_rich_text_state(s, t)? && s.call_sites(t).len() >= 2 { found.insert((e - b, b)); break; }
        }
    }
    found.pop_first().map(|x| x.1).ok_or_else(|| Miss::Error("set_value closure: none found".into()))
}
