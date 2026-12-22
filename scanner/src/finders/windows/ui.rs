//! Ports the finders of the gpui and leyline functions Cinder's own pages are built with (phxpatch.py;
//! runtime/ui/native_page.cpp): Div and its children, Switch, Button and Select, with the layout each
//! constructor writes. They stand in where a symbol's byte pattern fits nothing.
use super::{calls_in, has, most_called, ranked, ranked_by_calls};
use crate::dis::Ins;
use crate::finders::util::{bre, esc, one, parse_int, rip_target, rmatch, rsearch, Miss, Scan, DESKTOP, R};
use crate::miss;
use crate::patterns::{self, refers_to, same_code};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "ui_switch_inner_label" => switch_inner_label(s),
        "ui_switch_inner_description" => switch_inner_description(s),
        "ui_flex" => flex(s),
        "ui_child_div" => child_div(s),
        "ui_div_into_any" => div_into_any(s),
        "ui_deferred_into_any" => deferred_into_any(s),
        "ui_gpui_wndproc" => wndproc(s),
        "ui_switch_new" => switch_new(s),
        "ui_switch_row" => switch_row(s),
        "ui_spacing" => spacing(s),
        "ui_button_new" => Ok(button(s)?.new),
        "ui_child_button" => child_button(s),
        "ui_select_new" => either(old_select_new(s), || Ok(select(s)?.new)),
        "ui_select_label" => either(old_select_setters(s).map(|x| x[0]), || Ok(select(s)?.label)),
        "ui_select_value" => either(old_select_setters(s).map(|x| x[1]), || Ok(select(s)?.value)),
        "ui_select_options" => either(old_select_setters(s).map(|x| x[2]), || Ok(select(s)?.options)),
        "ui_select_option_new" => Ok(select(s)?.option_new),
        "ui_select_into_any" => Ok(select(s)?.into_any),
        "paint_svg" => paint_svg(s),
        "smolstr_new" | "smol_str_new" => dominant_copy(s, name),
        _ => Err(Miss::Error(format!("the ui group has no {name}"))),
    }
}

/// `_either`: the first of two finders that succeeds; both errors when neither does.
fn either(first: R<u64>, second: impl FnOnce() -> R<u64>) -> R<u64> {
    first.or_else(|e| second().map_err(|e2| Miss::Error(format!("{}; {}", e.msg(), e2.msg()))))
}

pub fn head<'s>(s: &'s Scan, f: u64, span: u64) -> Cow<'s, [u8]> { s.img.read(f, span) }

pub fn contains(hay: &[u8], needle: &[u8]) -> bool { memchr::memmem::find(hay, needle).is_some() }

/// Whether `code` loads `size` as a move's length: `mov r8d, size` (memcpy) or `mov ecx, size` (rep
/// movsb).
fn loads_size(code: &[u8], size: u64) -> bool {
    let le = (size as u32).to_le_bytes();
    contains(code, &[&b"\x41\xb8"[..], &le].concat()) || contains(code, &[&b"\xb9"[..], &le].concat())
}

/// `_moves_size(img, f, size, span)`: whether f copies `size` bytes near its start.
pub fn moves_size(s: &Scan, f: u64, size: u64, span: u64) -> bool { loads_size(&head(s, f, span), size) }

/// Python's `max(found, key=callers)` where equally called ones have no order worth keeping (a set's):
/// the lowest of the most called.
pub fn first_most_called(s: &Scan, funcs: &[u64]) -> Option<u64> {
    let r = ranked_by_calls(s, funcs.iter().copied());
    r.iter().filter(|x| x.0 == r[0].0).map(|x| x.1).min()
}

/// sizeof(Div).
pub const DIV: u64 = 0x88;

// ---------------------------------------------------------------- Div

/// `_style_mut`: gpui's Styled::style() for Div, the one callee of ui_items_center, and where the Div's
/// state keeps the boxed style it returns: (function, offset).
pub fn style_mut(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_style_mut", || {
        let center = patterns::symbol(s, "ui_items_center")?;
        let Some(f) = calls_in(&s.lx_body(center, None)?).next() else { miss!("style_mut: ui_items_center calls nothing") };
        let mut ins = s.disasm(f, f + 0x40)?;
        ins.truncate(12);
        let is = |x: &Ins, o: &str| x.mnemonic == "mov" && x.op_str == o;
        let boxed = ins.windows(2).find(|w| is(&w[0], "rax, qword ptr [rcx + 8]")).filter(|w| w[1].mnemonic == "mov")
            .and_then(|w| rmatch(r"rax, qword ptr \[rax \+ (0x[0-9a-f]+)\]$", &w[1].op_str)).and_then(|m| parse_int(&m[1]));
        match boxed {
            Some(at @ 0x100..=0xfff) if ins.iter().take(3).any(|x| is(x, "rax, qword ptr [rcx]")) => Ok((f, at as u64)),
            _ => miss!("style_mut: {f:#x} is not Div's style()"),
        }
    })
}

/// `sym_ui_flex`: the small function that calls style() and sets display flex before moving the Div
/// out; the most called of the identical copies.
fn flex(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for c in s.call_sites(style_mut(s)?.0) {
        let ins = s.disasm(c, c + 0x18)?;
        let sets = ins.len() >= 4 && ins[1].mnemonic == "nop" && ins[2].mnemonic == "mov" && ins[2].op_str == "byte ptr [rax + 0x277], 1";
        if !sets || ins[3].op_str != "r8d, 0x88" { continue; }
        let (b, e) = s.func_of(c)?;
        if e - b <= 0x60 { hits.insert(b); }
    }
    first_most_called(s, &hits.into_iter().collect::<Vec<_>>()).ok_or_else(|| Miss::Error("ui_flex: no style() caller stores display flex".into()))
}

/// `_div_children`: Div::child::<T>(out, parent, child) for each T, by the into_any::<T> it calls
/// first. All push with the function Div::child::<&str> pushes with, then move the Div out.
fn div_children(s: &Scan) -> R<Arc<BTreeMap<u64, u64>>> {
    s.memo("_div_children", || {
        let child_str = patterns::symbol(s, "ui_child_str")?;
        let calls: Vec<u64> = calls_in(&s.disasm(child_str, child_str + 0x80)?).collect();
        let [_, push, _] = calls[..] else { miss!("child_str: expected 3 calls, found {}", calls.len()) };
        let mut out = BTreeMap::new();
        for site in s.call_sites(push) {
            let Some((f, e)) = s.lx_fn(site) else { continue };
            let c: Vec<u64> = calls_in(&s.disasm(f, e.min(f + 0x80))?).collect();
            if c.len() == 3 && c[1] == push && moves_size(s, f, DIV, 0x80) { out.insert(c[0], f); }
        }
        Ok(out)
    })
}

/// `sym_ui_div_into_any`: of the into_any functions Div::child calls, the one that moves a Div.
fn div_into_any(s: &Scan) -> R<u64> {
    let found: Vec<u64> = div_children(s)?.keys().copied().filter(|&a| moves_size(s, a, DIV, 0x70)).collect();
    let [f] = found[..] else { miss!("ui_div_into_any: expected 1 into_any moving a Div, found {}", found.len()) };
    Ok(f)
}

fn child_div(s: &Scan) -> R<u64> { Ok(div_children(s)?[&div_into_any(s)?]) }

/// `sym_ui_deferred_into_any`: the arena into_any that stores Deferred's element vtable, the one with
/// the methods that call elements/deferred.rs.
fn deferred_into_any(s: &Scan) -> R<u64> {
    let located = s.location_funcs_any(&format!("{DESKTOP}vendor/gpui-pre/src\\elements\\deferred.rs"));
    if located.is_empty() { miss!("ui_deferred_into_any: no deferred.rs Locations"); }
    let methods: BTreeSet<u64> = located.iter().flat_map(|&d| s.call_sites(d)).filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
    // the methods, or the one-jmp thunks to them
    let mut entries = methods.clone();
    for &m in &methods { entries.extend(s.rel32_sites(0xE9, m).into_iter().filter(|j| s.img.bytes(j - 1, 1) == Some(&[0xCC]))); }
    let mut vtables = BTreeSet::new();
    for at in entries.iter().flat_map(|&e| s.pointers_to(e)) {
        // drop, size, align, then the methods from slot 3 on
        for k in 3..10 {
            let slot = |i: i64| s.qword_after(at, i - k);
            if slot(0).is_some() && slot(1).is_some_and(|n| n <= 0x400) && slot(2).is_some_and(|n| n == 8 || n == 16) { vtables.insert(at - 8 * k as u64); }
        }
    }
    let mut hits = BTreeSet::new();
    for site in vtables.iter().flat_map(|&v| s.refs(v)) {
        let Some((b, e)) = s.lx_fn(site).filter(|r| r.1 - r.0 <= 0x300) else { continue };
        let ins = s.disasm(b, e)?;
        let Some(k) = ins.iter().position(|x| x.address == site).filter(|&k| ins[k].mnemonic == "lea") else { continue };
        let stored = format!("+ 0x10], {}", ins[k].op_str.split(',').next().unwrap());
        let stores = has(&ins[k + 1..ins.len().min(k + 3)], "mov", |o| o.ends_with(&stored));
        if stores && has(&ins, "mov", |o| o.ends_with("+ 0x20]") && o.starts_with('r')) { hits.insert(b); }
    }
    // Two store it: the arena path, and the boxed one it falls back to, which it calls.
    if hits.len() == 2 {
        let v: Vec<u64> = hits.iter().copied().collect();
        let calls = |f: u64, g: u64| -> R<bool> { Ok(calls_in(&s.lx_body(f, None)?).any(|t| t == g)) };
        let (ab, ba) = (calls(v[0], v[1])?, calls(v[1], v[0])?);
        if ab != ba { hits = BTreeSet::from([if ab { v[0] } else { v[1] }]); }
    }
    if hits.len() != 1 { miss!("ui_deferred_into_any: {} into_any functions store Deferred's vtable: {:x?}", hits.len(), hits); }
    Ok(hits.pop_first().unwrap())
}

/// `sym_ui_gpui_wndproc`: the one function pointer gpui's window-class registration loads.
pub fn wndproc(s: &Scan) -> R<u64> {
    let mut found = BTreeSet::new();
    for r in s.strings("Unable to get module handle").into_iter().flat_map(|t| s.refs(t)) {
        let (f, e) = s.func_of(r)?;
        let ins = s.disasm(f, e)?;
        let leas = ins.iter().filter(|x| x.mnemonic == "lea" && x.op_str.contains("rip")).filter_map(rip_target);
        found.extend(leas.filter(|&t| s.lx_fn(t).is_some_and(|x| x.0 == t)));
    }
    if found.len() != 1 { miss!("ui_gpui_wndproc: expected 1 function pointer in the window class registration, found {}", found.len()); }
    Ok(found.pop_first().unwrap())
}

// ---------------------------------------------------------------- Switch

/// What Switch::new writes: where `checked` goes, the size of the inner part and of the Switch, and
/// the on_change slot.
pub struct Switch { pub new: u64, pub checked: u64, pub inner: u64, pub size: u64, pub slot: u64 }

/// Whether `f` is the (&'static str, bool) copy of a leyline constructor: the id stored as a static
/// SharedString (tag 0x18) straight from rdx and r8, and the bool from r9b.
fn takes_id_and_bool(s: &Scan, f: u64) -> R<bool> {
    let ins = s.disasm(f, f + 0x60)?;
    let mov = |pat: &str| has(&ins, "mov", |o| rmatch(pat, o).is_some());
    Ok(mov(r"byte ptr \[rbp \+ 0x[0-9a-f]+\], 0x18$") && mov(r"qword ptr \[rbp \+ 0x[0-9a-f]+\], rdx$")
        && mov(r"qword ptr \[rbp \+ 0x[0-9a-f]+\], r8$") && has(&ins, "mov", |o| o.ends_with(", r9b")))
}

/// `_win_switch`.
pub fn switch(s: &Scan) -> R<Arc<Switch>> {
    s.memo("_win_switch", || {
        let mut found: BTreeMap<u64, Switch> = BTreeMap::new();
        // mov byte ptr [r + C + 3], 2
        for (at, _) in s.match_code(r"\xc6[\x80-\x87]..\x00\x00\x02") {
            let two = u16::from_le_bytes(s.img.read(at + 2, 2)[..2].try_into().unwrap()) as u64;
            if !(0x200..0x400).contains(&two) { continue; }
            let Some((f, e)) = s.lx_fn(at) else { continue };
            if at - f > 0x180 || e - f > 0x200 || found.contains_key(&f) || !takes_id_and_bool(s, f)? { continue; }
            let body = s.disasm(f, e)?;
            let (checked, slot) = (two - 3, two - 3 - 0x10);
            let mov = |pat: String| has(&body, "mov", |o| rmatch(&pat, o).is_some());
            let inner = body.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"r8d, (0x1[0-9a-f]{2})$", &x.op_str)).filter_map(|m| parse_int(&m[1])).next_back();
            let Some(inner) = inner.map(|n| n as u64).filter(|&n| n <= slot) else { continue };
            if mov(format!(r"byte ptr \[r\w+ \+ {checked:#x}\], \w+$")) && mov(format!(r"qword ptr \[r\w+ \+ {slot:#x}\], (0|r\w+)$")) {
                found.insert(f, Switch { new: f, checked, inner, size: (checked + 4 + 7) & !7, slot });
            }
        }
        // Copies: the most called. Where their code differs, every one must write the same layout and
        // build the inner part with the same function (its second call).
        let funcs: Vec<u64> = found.keys().copied().collect();
        let mut f = funcs.first().copied().filter(|_| funcs.len() == 1);
        if funcs.len() > 1 && found.values().map(|v| (v.checked, v.inner)).collect::<BTreeSet<_>>().len() == 1 {
            let mut inners = BTreeSet::new();
            for &x in &funcs { inners.insert(calls_in(&s.lx_body(x, None)?).nth(1)); }
            if same_code(s, &funcs)? || (inners.len() == 1 && !inners.contains(&None)) { f = first_most_called(s, &funcs); }
        }
        match f.and_then(|f| found.remove(&f)) {
            Some(v) => Ok(v),
            None => miss!("ui_switch_new: expected 1 Switch::new(&str, bool), found {}", funcs.len()),
        }
    })
}

/// `sym_ui_switch_new`: 2.0.101321's finder (a 0x258-byte Switch) where `switch` finds none.
fn switch_new(s: &Scan) -> R<u64> {
    either(switch(s).map(|x| x.new), || {
        let mut found = BTreeSet::new();
        for (at, _) in s.match_code(r"\xc6[\x80-\x87]\x53\x02\x00\x00\x02") {
            let Some((f, e)) = s.lx_fn(at) else { continue };
            if at - f <= 0xc0 && e - f <= 0x180 && moves_size(s, f, 0x1e8, e - f) && takes_id_and_bool(s, f)? { found.insert(f); }
        }
        let found: Vec<u64> = found.into_iter().collect();
        if found.len() > 1 && same_code(s, &found)? { return Ok(first_most_called(s, &found).unwrap()); }
        let [f] = found[..] else { miss!("ui_switch_new: expected 1 Switch::new(&str, bool), found {}", found.len()) };
        Ok(f)
    })
}

/// `_switch_sizes`: (inner part, whole Switch); 2.0.101321's where Switch::new is not found.
fn switch_sizes(s: &Scan) -> (u64, u64) { switch(s).map_or((0x1e8, 0x258), |x| (x.inner, x.size)) }

/// `_switch_inner_setter`: the candidate whose call sites most often move a whole Switch right after.
fn switch_inner_setter(s: &Scan, cands: BTreeSet<u64>, what: &str) -> R<u64> {
    let whole = (switch_sizes(s).1 as u32).to_le_bytes();
    let score = |f: u64| s.call_sites(f).into_iter().filter(|&c| contains(&head(s, c, 0xa0), &whole)).count();
    let top = ranked(cands.into_iter().map(|f| (f, score(f))));
    if top.is_empty() || top[0].0 == 0 { miss!("{what}: no setter on Switch's inner part ({} candidates)", top.len()); }
    if top.len() > 1 && top[1].0 == top[0].0 && !same_code(s, &[top[0].1, top[1].1])? { miss!("{what}: {:#x} and {:#x} tie", top[0].1, top[1].1); }
    Ok(top[0].1)
}

/// `sym_ui_switch_inner_label`: sets Option<SharedString> at +0x98, testing the old value's tag first.
fn switch_inner_label(s: &Scan) -> R<u64> {
    let cands = s.find_code(b"\x0f\xb6\x82\x98\x00\x00\x00\x3c\xff").into_iter().filter_map(|at| s.lx_fn(at).filter(|f| at - f.0 < 0x40)).map(|f| f.0).collect();
    switch_inner_setter(s, cands, "ui_switch_inner_label")
}

/// `sym_ui_switch_inner_description`: sets the SharedString at +0xb0, resets +0x30 to -1 and moves
/// the inner part out.
fn switch_inner_description(s: &Scan) -> R<u64> {
    let inner = switch_sizes(s).0;
    let cands = s.find_code(b"\x48\x8d\x8a\xb0\x00\x00\x00").into_iter().filter_map(|at| s.lx_fn(at).filter(|f| at - f.0 <= 0x40)).map(|f| f.0).filter(|&f| {
        let body = head(s, f, 0xa0);
        (contains(&body, b"\x48\x83\x48\x30\xff") || contains(&body, b"\x48\xc7\x40\x30\xff\xff\xff\xff")) && loads_size(&body, inner)
    }).collect();
    switch_inner_setter(s, cands, "ui_switch_inner_description")
}

/// `_is_spacing`: movzx eax, cl; cvtsi2ss xmm0, eax.
fn is_spacing(s: &Scan, f: u64) -> bool { s.img.bytes(f, 7) == Some(b"\x0f\xb6\xc1\xf3\x0f\x2a\xc0") }

/// `sym_ui_switch_row`: leyline's forms.rs row around a Switch, a short caller of Div::new that sets a
/// gap from the spacing scale (its fourth call) and moves a whole Switch.
pub fn switch_row(s: &Scan) -> R<u64> {
    let r = s.memo("sym_ui_switch_row", || {
        let div = patterns::symbol(s, "ui_div")?;
        let whole = switch_sizes(s).1;
        let mut found = Vec::new();
        for (f, e) in s.caller_ranges_in(div) {
            if e - f > 0x200 { continue; }
            let c: Vec<u64> = calls_in(&s.disasm(f, e)?).collect();
            if c.len() < 4 || c[0] != div || !is_spacing(s, c[3]) || !moves_size(s, f, whole, e - f) { continue; }
            if refers_to(s, f)?.iter().any(|r| r.ends_with("forms.rs")) { found.push(f); }
        }
        if found.len() > 1 && same_code(s, &found)? { return Ok(first_most_called(s, &found).unwrap()); }
        let [f] = found[..] else { miss!("ui_switch_row: expected 1 forms.rs row around a Switch, found {}", found.len()) };
        Ok(f)
    })?;
    Ok(*r)
}

/// `sym_ui_spacing`: the spacing scale, the Switch row's fourth call.
fn spacing(s: &Scan) -> R<u64> {
    let Some(f) = calls_in(&s.lx_body(switch_row(s)?, None)?).nth(3) else { miss!("ui_spacing: the Switch row has fewer than 4 calls") };
    if !is_spacing(s, f) { miss!("ui_spacing: {f:#x} does not start with movzx eax, cl; cvtsi2ss"); }
    Ok(f)
}

// ---------------------------------------------------------------- Button and Select

/// `_win_type_into_any`: (AnyElement::new::<T>, sizeof(T)): the short function that names T and moves
/// one in.
fn type_into_any(s: &Scan, type_name: &str, what: &str) -> R<(u64, u64)> {
    let mut found = BTreeSet::new();
    for (f, e) in s.funcs_referencing(type_name)? {
        if e - f > 0xa0 { continue; }
        let size = s.disasm(f, e)?.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(r"r8d, (0x[0-9a-f]+)$", &x.op_str).and_then(|m| parse_int(&m[1])));
        found.extend(size.map(|n| (f, n as u64)));
    }
    if found.len() != 1 { miss!("{what}: expected 1 short into_any naming {type_name}, found {}", found.len()); }
    Ok(found.pop_first().unwrap())
}

/// `_win_rc_slot`: where a value of `size` bytes keeps the Rc<dyn Fn> its setters fill most often.
fn rc_slot(s: &Scan, size: u64, what: &str) -> R<u64> {
    // mov [r + X], r; .. lea r, [vtable]; .. mov [r + X + 8], r
    const PAIR: &str = r"[\x48\x49\x4c\x4d]\x89[\x80-\xbf](....)(?:.{0,24}?)\x48\x8d[\x05\x0d\x15\x1d\x35\x3d]....(?:.{0,16}?)[\x48\x4c]\x89[\x80-\xbf](....)";
    let pairs = s.memo("_win_rc_slot pairs", || {
        let pair = bre(PAIR);
        Ok(s.match_code(PAIR).into_iter().filter_map(|(at, end)| {
            let code = s.img.read(at, end - at);
            let m = pair.captures(&code)?;
            let word = |k: usize| u32::from_le_bytes(m[k].try_into().unwrap()) as u64;
            (word(2) == word(1) + 8 && word(1) < 0x10000).then(|| (word(1), end))
        }).collect::<Vec<_>>())
    })?;
    let le = (size as u32).to_le_bytes();
    let mut n: BTreeMap<u64, usize> = BTreeMap::new();
    for &(slot, end) in pairs.iter() {
        if slot < size && contains(&head(s, end, 0x30), &le) { *n.entry(slot).or_default() += 1; }
    }
    match ranked(n)[..] {
        [] => miss!("{what}: no Rc setter on a {size:#x}-byte value"),
        [(n, slot)] if n >= 20 => Ok(slot),
        [(n, slot), (next, _), ..] if n >= 20 && next * 4 <= n => Ok(slot),
        [(n, slot), ..] => miss!("{what}: slot {slot:#x} ({n} setters) is not clear"),
    }
}

/// Mana's Button: Button::new, its into_any, its size, and where it keeps its click handler and style.
pub struct Button { pub new: u64, pub into_any: u64, pub size: u64, pub slot: u64, pub style: Option<ButtonStyle> }
#[derive(Clone, Copy)]
pub struct ButtonStyle { pub icon: u64, pub scale: u64, pub variant: u64 }

/// `_win_button`: Button::new is a leaf that starts by moving the label (r9) in; the style fields are
/// the ones it writes first after the icon.
pub fn button(s: &Scan) -> R<Arc<Button>> {
    s.memo("_win_button", || {
        let (into_any, size) = type_into_any(s, "mana_gpui::components::button::Button", "ui_button")?;
        let mut news: BTreeMap<u64, i64> = BTreeMap::new();
        for (at, _) in s.match_code(r"\x48\x89\xc8\x49\x8b\x49\x10\x48\x89\x88..\x00\x00\x41\x0f\x10\x01\x0f\x11\x80") {
            news.insert(at, u16::from_le_bytes(s.img.read(at + 10, 2)[..2].try_into().unwrap()) as i64 - 0x10);
        }
        let funcs: Vec<u64> = news.keys().copied().collect();
        if funcs.is_empty() { miss!("ui_button_new: no Button::new"); }
        if funcs.len() > 1 && !same_code(s, &funcs)? { miss!("ui_button_new: {} different label-moving leaves: {funcs:x?}", funcs.len()); }
        let new = most_called(s, funcs).unwrap();
        if news[&new] + 0x18 > size as i64 { miss!("ui_button_new: label +{:#x} does not fit a {size:#x}-byte Button", news[&new]); }
        let (mut icon, mut scale, mut variant, mut zeros) = (None, None, None, 0);
        for x in s.disasm(new, new + 0x140)? {
            if x.mnemonic == "ret" { break; }
            let Some(m) = rmatch(r"(byte|word) ptr \[rax \+ (0x[0-9a-f]+)\], (\w+)$", &x.op_str).filter(|_| x.mnemonic == "mov") else { continue };
            let off = parse_int(&m[2]).unwrap() as u64;
            match (icon, &m[1], &m[3]) {
                (None, "word", "dx") => icon = Some(off),
                (Some(_), "byte", "cl") if scale.is_none() => scale = Some(off),
                (Some(_), "byte", "r8b") => { zeros += 1; if zeros == 2 { variant = Some(off); } }
                _ => {}
            }
        }
        let style = match (icon, scale, variant) {
            (Some(icon), Some(scale), Some(variant)) if icon < scale.min(variant) && scale.max(variant) < size => Some(ButtonStyle { icon, scale, variant }),
            _ => None,
        };
        Ok(Button { new, into_any, size, slot: rc_slot(s, size, "ui_button on_click")?, style })
    })
}

/// `sym_ui_child_button`: Div::child::<Button>, a short caller of Button's into_any that pushes with
/// Div::child::<AnyElement>'s push.
fn child_button(s: &Scan) -> R<u64> {
    let into_any = button(s)?.into_any;
    let child_any = patterns::symbol(s, "ui_child_any")?;
    let Some(push) = calls_in(&s.lx_body(child_any, None)?).nth(1) else { miss!("ui_child_button: Div::child::<AnyElement> has no push") };
    let mut found = Vec::new();
    for (f, e) in s.caller_ranges_in(into_any) {
        if e - f >= 0x100 { continue; }
        let c: Vec<u64> = calls_in(&s.disasm(f, e)?).collect();
        if c.len() >= 2 && c[0] == into_any && c[1] == push && moves_size(s, f, DIV, e - f) { found.push(f); }
    }
    first_most_called(s, &found).ok_or_else(|| Miss::Error("ui_child_button: no Div::child::<Button>".into()))
}

/// Leyline's Select.
pub struct Select {
    pub new: u64, pub label: u64, pub value: u64, pub options: u64, pub option_new: u64, pub into_any: u64,
    pub size: u64, pub slot: u64, pub option_size: u64,
}

/// `_str_id_ctors`: leyline builders' new(out, id: &'static str, ..): they store the id as a static
/// SharedString and call the builder of the inner part, Switch::new's second call.
fn str_id_ctors(s: &Scan) -> R<Arc<BTreeSet<u64>>> {
    s.memo("_str_id_ctors", || {
        let Some(inner) = calls_in(&s.lx_body(switch_new(s)?, None)?).nth(1) else { miss!("Switch::new: expected the inner part's builder as its second call") };
        let mut out = BTreeSet::new();
        for (f, e) in s.caller_ranges_in(inner) {
            if e - f > 0x300 { continue; }
            let ins = s.disasm(f, f + 0x60)?;
            let any = |ok: &dyn Fn(&str) -> bool| ins.iter().any(|x| ok(&x.op_str));
            if any(&|o| o.contains("byte ptr [rbp") && o.ends_with(", 0x18")) && any(&|o| o.ends_with("], rdx")) && any(&|o| o.ends_with("], r8")) { out.insert(f); }
        }
        Ok(out)
    })
}

/// The constructors among them that refer to leyline's hosted/select.rs.
fn select_ctors(s: &Scan) -> R<Vec<u64>> {
    let mut out = Vec::new();
    for &f in str_id_ctors(s)?.iter() { if refers_to(s, f)?.iter().any(|r| r.ends_with("hosted\\select.rs")) { out.push(f); } }
    Ok(out)
}

/// The 64-bit register `name` is part of; any other operand as it is.
fn reg64(name: &str) -> &str {
    const LOW: &[&str] = &["rax eax ax al ah", "rbx ebx bx bl bh", "rcx ecx cx cl ch", "rdx edx dx dl dh", "rsi esi si sil", "rdi edi di dil", "rbp ebp bp bpl", "rsp esp sp spl"];
    if let Some(f) = LOW.iter().find(|f| f.split(' ').any(|n| n == name)) { return &f[..3]; }
    let whole = name.trim_end_matches(['d', 'w', 'b']);
    if whole.strip_prefix('r').is_some_and(|n| n.parse::<u8>().is_ok()) { whole } else { name }
}

/// `_select_option_takes_label`: whether a constructor of Select's options is the one Cinder calls,
/// new(out, value: *const u8, len, label: &SharedString): its one call makes the value (rdx and r8 as
/// they came in), and the label's 24 bytes go from [r9] to [out + 0x40] unchanged. Discord has several
/// more that end the same way: with the label as (ptr, len), the most called of all, or as an owned
/// String it converts. The label's pointer and out are followed through registers and stack slots.
fn takes_label(ins: &[Ins]) -> bool {
    const VOLATILE: &[&str] = &["rax", "rcx", "rdx", "r8", "r9", "r10", "r11"];
    let operand = |o: &str| rmatch(r"(xmm|q)word ptr \[(\w+)(?: \+ (0x[0-9a-f]+))?\]$", o).map(|m| (m[1].to_string(), m[2].to_string(), m.get(3).map_or("", |x| x.as_str()).to_string()));
    // where each is: the label's pointer, out, and the label's first 16 and last 8 bytes
    let mut held = [BTreeSet::from(["r9"]), BTreeSet::from(["rcx"]), BTreeSet::new(), BTreeSet::new()];
    const LABEL: usize = 0; const OUT: usize = 1; const LO: usize = 2; const HI: usize = 3;
    let (mut calls, mut lo, mut hi) = (0, false, false);
    for x in ins {
        if x.mnemonic == "call" {
            calls += 1;
            held[LO].clear();
            for h in &mut held { h.retain(|r| !VOLATILE.contains(r)); }
            continue;
        }
        if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push") { continue; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let reg = reg64(dst);
        if calls == 0 && matches!(reg, "rdx" | "r8") { return false; }   // the value is not handed on as it came in
        if let Some((size, _, off)) = operand(dst).filter(|o| held[OUT].contains(o.1.as_str())) {
            lo |= (size.as_str(), off.as_str()) == ("xmm", "0x40") && held[LO].contains(src);
            hi |= (size.as_str(), off.as_str()) == ("q", "0x50") && held[HI].contains(src);
        }
        let part = operand(src).filter(|o| held[LABEL].contains(o.1.as_str())).and_then(|(size, _, off)| match (size.as_str(), off.as_str()) { ("xmm", "") => Some(LO), ("q", "0x10") => Some(HI), _ => None });
        let gets: Vec<usize> = [LABEL, OUT].into_iter().filter(|&h| x.mnemonic == "mov" && held[h].contains(src)).chain(part).collect();
        for h in &mut held { h.remove(reg); }
        for h in gets { held[h].insert(reg); }
    }
    calls == 1 && lo && hi
}

/// `_win_select`: Select::new by its file and callers, then the setters that follow it, each moving
/// the whole Select, told apart by how they read their argument.
pub fn select(s: &Scan) -> R<Arc<Select>> {
    s.memo("_win_select", || {
        let (into_any, size) = type_into_any(s, "leyline::hosted::select::Select", "ui_select")?;
        let calls = ranked_by_calls(s, select_ctors(s)?);
        if calls.is_empty() { miss!("ui_select_new: no &str constructor in hosted/select.rs"); }
        if calls.len() > 1 && calls[0].0 == calls[1].0 { miss!("ui_select_new: {:#x} and {:#x} are called equally often", calls[0].1, calls[1].1); }
        let new = calls[0].1;
        let (mut label, mut value, mut options, mut option_size) = (None, None, None, 0);
        let starts = &s.img.funcs()?.0;
        for &f in &starts[starts.partition_point(|&f| f as u64 <= new)..] {
            let f = f as u64;
            if f >= new + 0x2000 { break; }
            let e = s.func_of(f)?.1;
            if e - f > 0x200 || !moves_size(s, f, size, e - f) { continue; }
            let ins = s.disasm(f, e.min(f + 0x80))?;
            let counts = has(&ins, "imul", |o| rmatch(r"rcx, qword ptr \[r8 \+ 0x10\], 0x[0-9a-f]+$", o).is_some());
            if value.is_none() && has(&ins, "mov", |o| o == "al, byte ptr [r8]") && has(&ins, "cmp", |o| o == "al, 0xff") {
                value = Some(f);
            } else if options.is_none() && counts {
                options = Some(f);
                option_size = ins.iter().find(|x| x.mnemonic == "imul").and_then(|x| parse_int(x.op_str.rsplit(", ").next()?)).unwrap_or(0) as u64;
            } else if label.is_none() {
                for x in ins.iter().take(12) {
                    if x.op_str.contains("r9") { break; }
                    if x.mnemonic == "lea" && rmatch(r"rcx, \[rdx \+ 0x[0-9a-f]+\]$", &x.op_str).is_some() { label = Some(f); break; }
                }
            }
        }
        let (Some(label), Some(value), Some(options)) = (label, value, options) else {
            miss!("ui_select setters after {new:#x}: label {label:x?}, value {value:x?}, options {options:x?}")
        };
        if label >= value || value >= options || option_size < 8 { miss!("ui_select setters after {new:#x}: label {label:#x}, value {value:#x}, options {options:#x}"); }
        // SelectOption::new(out, value, len, label: r9) ends the option with `mov word [r + size - 8], 0xffff`
        let mut ctors = BTreeSet::new();
        for (at, _) in s.match_code(&format!(r"\x66\xc7[\x80-\x87]{}\xff\xff", esc(&((option_size - 8) as u32).to_le_bytes()))) {
            let Some((f, e)) = s.lx_fn(at).filter(|r| r.1 - r.0 < 0x100) else { continue };
            if takes_label(&s.disasm(f, e)?) { ctors.insert(f); }
        }
        // Copies of one function are fine; two that differ are not told apart by who is called more.
        let ctors: Vec<u64> = ctors.into_iter().collect();
        let Some(option_new) = first_most_called(s, &ctors).filter(|_| ctors.len() == 1 || same_code(s, &ctors).unwrap_or(false)) else {
            miss!("ui_select_option_new: expected 1 constructor that takes the label as it is, found {}", ctors.len())
        };
        Ok(Select { new, label, value, options, option_new, into_any, size, slot: rc_slot(s, size, "ui_select on_change")?, option_size })
    })
}

/// `_field_setters`: builder setters fn(out, self, value) that store into self + field and move the
/// `size`-byte builder out, with `must` in their first 0xc0 bytes.
pub fn field_setters(s: &Scan, field: u32, size: u64, must: &[u8]) -> BTreeSet<u64> {
    s.match_code(&format!(r"[\x48\x49]\x8d[\x88-\x8b\x8d-\x8f]{}", esc(&field.to_le_bytes()))).into_iter()
        .filter_map(|(at, _)| s.lx_fn(at).filter(|f| at - f.0 <= 0x80)).map(|f| f.0)
        .filter(|&f| { let body = head(s, f, 0xc0); loads_size(&body, size) && contains(&body, must) }).collect()
}

/// `_takes_value_ptr`: whether a setter takes its value by pointer (r8), not as a &str (r8, r9).
pub fn takes_value_ptr(s: &Scan, f: u64, field: u32) -> R<bool> {
    let field = format!("{field:#x}");
    for x in s.disasm(f, f + 0x60)? {
        if x.op_str.contains(&field) { return Ok(true); }
        if x.op_str.contains("r9") { return Ok(false); }
    }
    Ok(true)
}

/// `_select_setters`: (label, value, options) of a 0x470-byte Select (2.0.101321 and 2.0.101652).
fn old_select_setters(s: &Scan) -> R<[u64; 3]> {
    let r = s.memo("_select_setters", || {
        const SIZE: u64 = 0x470;
        let mut labels = Vec::new();
        for f in field_setters(s, 0x2f8, SIZE, b"") { if takes_value_ptr(s, f, 0x2f8)? { labels.push(f); } }
        let values = field_setters(s, 0x298, SIZE, b"\x3c\xff");
        let options = field_setters(s, 0x1f8, SIZE, b"\x38\x01\x00\x00");
        let after = |set: &BTreeSet<u64>, f: u64| set.range(f + 1..f + 0x1000).next().copied();
        let found: Vec<[u64; 3]> = labels.iter().filter_map(|&l| Some([l, after(&values, l)?, after(&options, l)?])).filter(|g| g[1] < g[2]).collect();
        let [g] = found[..] else {
            miss!("select setters: expected 1 label/value/options group, found {} ({} label, {} value, {} options setters)", found.len(), labels.len(), values.len(), options.len())
        };
        Ok(g)
    })?;
    Ok(*r)
}

/// `sym_ui_select_new`: the &str constructor in front of those setters.
fn old_select_new(s: &Scan) -> R<u64> {
    let label = old_select_setters(s)?[0];
    let found: Vec<u64> = select_ctors(s)?.into_iter().filter(|&f| label - 0x1000 < f && f < label).collect();
    let [f] = found[..] else { miss!("ui_select_new: expected 1 Select::new before the setters, found {}", found.len()) };
    Ok(f)
}

// ---------------------------------------------------------------- the rest

/// `sym_paint_svg`: Window::paint_svg, the callee of elements/svg.rs that reads the window's scale
/// factor. Where it has a 9th argument (`cmp dword [r + 8], -1`), the 8-argument wrapper.
fn paint_svg(s: &Scan) -> R<u64> {
    let mut callees = BTreeSet::new();
    for f in s.location_funcs_any(&format!("{DESKTOP}vendor/gpui-pre/src\\elements\\svg.rs")) { callees.extend(calls_in(&s.lx_body(f, None)?)); }
    let mut inner = BTreeSet::new();
    for t in callees {
        let Some((b, e)) = s.lx_fn(t).filter(|r| r.0 == t) else { continue };
        if s.disasm(b, e)?.iter().take(40).any(|x| rsearch(r"\[rcx \+ 0x4[0-9a-f]{3}\]", &x.op_str).is_some()) { inner.insert(b); }
    }
    let inner = one(inner, "paint_svg")?;
    if !has(&s.lx_body(inner, None)?, "cmp", |o| rmatch(r"dword ptr \[\w+ \+ 8\], -1$", o).is_some()) { return Ok(inner); }
    let mut wrap = BTreeSet::new();
    for c in s.call_sites(inner) {
        let (b, e) = s.func_of(c)?;
        if e - b > 0x80 { continue; }
        let body = s.disasm(b, e)?;
        if has(&body, "mov", |o| o.ends_with("], 0xffffffff")) && body.iter().filter(|x| x.mnemonic == "call").count() == 1 { wrap.insert(b); }
    }
    one(wrap, "paint_svg (8-argument wrapper)")
}

/// `_dominant_copy`: for a hot helper whose pattern also fits a rarely called function: the match
/// called at least 10 times as often as every other.
fn dominant_copy(s: &Scan, name: &str) -> R<u64> {
    let counts = ranked_by_calls(s, patterns::raw_matches(s, name, 64)?);
    if counts.is_empty() || counts[0].0 == 0 { miss!("no called hit"); }
    if counts.len() > 1 && counts[0].0 < 10 * counts[1].0.max(1) { miss!("no dominant hit: {:x?}", counts.iter().take(4).map(|x| (x.1, x.0)).collect::<Vec<_>>()); }
    Ok(counts[0].1)
}

// ---------------------------------------------------------------- element sites

/// phxpatch's _UI_SITES: (symbol, its source files as (crate, path), one of its strings).
type Site = (&'static str, &'static [(&'static str, &'static str)], &'static str);
const SITES: &[Site] = &[
    ("ui_site_rail_item", &[("discord-desktop-guild-rail", "rail.rs"), ("discord-desktop-guild-rail", "rail/items.rs"), ("discord-desktop-guild-rail", "rail/pending.rs")], "rail-home"),
    ("ui_site_account_panel", &[("discord-desktop", "ui/user_panel.rs")], "panelthread"),
    ("ui_site_typing", &[("discord-desktop-chat", "chat/typing.rs")], "TypingUsers"),
    ("ui_site_chatbar_gift", &[("discord-desktop-premium", "composer_gift_button.rs")], "gift-button.wrap"),
    ("ui_site_chatbar_gif", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "gif-button-pulse-"),
    ("ui_site_chatbar_emoji", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "default-emojis-popover"),
    ("ui_site_chatbar_sticker", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "Open sticker picker"),
    ("ui_site_chatbar_apps", &[("discord-desktop-apps", "chat/composer_apps_button.rs")], "apps-button"),
    ("ui_site_chatbar_send", &[("discord-desktop-chat", "chat/composer_buttons.rs")], "SEND_MESSAGE"),
    ("ui_site_settings_footer", &[("discord-desktop", "nav/settings/user/footer.rs")], "settings-footer-version"),
];

/// `_ui_site`: the one function with a panic Location in each of a site's files and its string.
pub fn site(s: &Scan, name: &str) -> R<u64> {
    let Some(&(_, files, text)) = SITES.iter().find(|x| x.0 == name) else { miss!("no element site {name}") };
    let mut hits = s.string_funcs(text);
    for (krate, path) in files { hits = &hits & &s.crate_location_funcs(krate, path); }
    if hits.is_empty() && name == "ui_site_account_panel" && !s.crate_location_funcs("discord-desktop-workspace", "frame_regions/user_panel.rs").is_empty() {
        // 2.0.101989: no anchor rule may stand in, it would name another function of that file, and
        // the runtime takes user_panels_child_call only where this site is not in the map.
        return Err(Miss::Refused(format!("{name}: the account panel is a frame region on this build")));
    }
    if hits.len() != 1 { miss!("{name}: {} functions with its locations and '{text}'", hits.len()); }
    Ok(hits.pop_first().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 2.0.101989's constructors, up to where they stop differing, as in patcher/tests/test_select_option.py
    const RIGHT: &str = "
        mov qword ptr [rbp - 8], r9
        mov rsi, rcx
        lea rcx, [rbp - 0x20]
        call 0xdce5663
        nop
        mov rcx, qword ptr [rbp - 8]
        mov rax, qword ptr [rcx + 0x10]
        mov qword ptr [rsi + 0x50], rax
        movups xmm0, xmmword ptr [rcx]
        movups xmmword ptr [rsi + 0x40], xmm0
        movups xmm0, xmmword ptr [rbp - 0x20]
        movups xmmword ptr [rsi + 0x28], xmm0
        mov word ptr [rsi + 0x130], 0xffff
        ret";
    const LABEL_AS_STR: &str = "
        mov rdi, r9
        mov rsi, rcx
        mov rbx, qword ptr [rbp + 0x50]
        lea rcx, [rbp - 0x18]
        call 0xdce5663
        lea rcx, [rbp - 0x30]
        mov rdx, rdi
        mov r8, rbx
        call 0xdce5663
        movups xmm0, xmmword ptr [rbp - 0x18]
        movups xmmword ptr [rsi + 0x28], xmm0
        movups xmm0, xmmword ptr [rbp - 0x30]
        movups xmmword ptr [rsi + 0x40], xmm0
        mov rax, qword ptr [rbp - 0x20]
        mov qword ptr [rsi + 0x50], rax
        ret";
    const LABEL_AS_STRING: &str = "
        mov qword ptr [rbp + 0x10], r9
        mov rsi, rcx
        lea rcx, [rbp - 8]
        call 0xdce5663
        mov rax, qword ptr [rbp + 0x10]
        mov r8, qword ptr [rax + 0x10]
        movups xmm0, xmmword ptr [rax]
        movaps xmmword ptr [rbp - 0x20], xmm0
        mov rdx, qword ptr [rbp - 0x18]
        lea rcx, [rbp - 0x58]
        call 0xdce5663
        movaps xmm0, xmmword ptr [rbp - 0x40]
        movups xmmword ptr [rsi + 0x40], xmm0
        mov qword ptr [rsi + 0x50], rax
        ret";

    fn takes(code: &str) -> bool {
        let ins: Vec<Ins> = code.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: 0, size: 0, mnemonic: m.into(), op_str: o.into() }
        }).collect();
        takes_label(&ins)
    }

    #[test]
    fn an_option_takes_its_label_as_it_is() {
        assert!(takes(RIGHT));
        assert!(!takes(LABEL_AS_STR) && !takes(LABEL_AS_STRING));
        assert!(!takes(&LABEL_AS_STRING.replace("rbp + 0x10", "rbp - 8")), "r9's exact slot decides nothing");
        for place in ["qword ptr [rbp + 0x48]", "qword ptr [rsp + 0x28]", "rdi", "r14"] { assert!(takes(&RIGHT.replace("qword ptr [rbp - 8]", place)), "{place}"); }
        let kept = RIGHT.replace("mov qword ptr [rbp - 8], r9", "mov rdi, r9").replace("mov rcx, qword ptr [rbp - 8]", "nop").replace("[rcx", "[rdi");
        assert!(takes(&kept) && !takes(&kept.replace("rdi", "r10")), "a register the call may change");
        for line in ["mov qword ptr [rsi + 0x50], rax", "movups xmmword ptr [rsi + 0x40], xmm0", "mov rsi, rcx", "mov rcx, qword ptr [rbp - 8]", "call 0xdce5663"] {
            assert!(RIGHT.contains(line) && !takes(&RIGHT.replace(line, "nop")), "{line}");
        }
        assert!(!takes(&RIGHT.replace("[rsi + 0x40]", "[rsi + 0x58]")), "the label somewhere else");
        assert!(!takes(&RIGHT.replace("lea rcx, [rbp - 0x20]", "mov rdx, qword ptr [rdx + 8]")), "the value by pointer");
        assert!(!takes(&RIGHT.replace("mov qword ptr [rsi + 0x50], rax", "xor eax, eax\nmov qword ptr [rsi + 0x50], rax")), "overwritten on the way");
        assert!(!takes(&format!("{RIGHT}\ncall 0x1160")), "a second call: it converts or drops something");
    }
}
