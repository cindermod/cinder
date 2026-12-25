//! Phoenix's notice bar (core/notice.cpp), for Vencord's @api/Notices. Only cinder-scan looks for it
//! on Linux (LINUX_RUST_ONLY).
//!
//! Phoenix keeps one text per account scope (a, b), the "shown notice" (shown_notice.rs), in one
//! App-global slot. ShownNotice is 0x30 bytes: String text, Option<String> key (a capacity of -1:
//! none). It has two designs for the bar, and an experiment (app_global_banner) picks one; a newer
//! build may have only the new one, so the constructors are looked for on their own.
//!
//! Anchor: the renderer, the one function with the id "shown-notice" that calls shown_notice_get.
//!   - shown_notice_get `(out, a, b, App*)`: the call whose result is compared with -1 right after;
//!     a small function that takes the slot's address and writes -1 to an empty out.
//!     shown_notice_render_ret is that call's return address.
//!   - the functions that take the slot's address, each known by what it does with its arguments:
//!     shown_notice_set `(a, b, ShownNotice*, App*)`, shown_notice_clear `({u32 1, a, b}*, u8, App*)`
//!     and shown_notice_dismiss `(a, b, App*)`, which the Dismiss button's closure {a, b} jumps to.
//!   - message_notice_new `(out, id, id_len, u8 colour, String*, SmolStr* label)`, the old bar: called
//!     with the id "shown-notice" and the colour 4 (danger);
//!   - global_banner_new `(out, SmolStr* key, u8 kind, u8 flag, String*)`, the new one: called with
//!     the kind 3 (critical).
//!     The call after either puts that closure into the bar, at the place its constructor leaves empty.
use super::toast::low_byte;
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

const ID: &str = "shown-notice";
/// Longer than any of these functions (the renderer has 0x2d5 bytes).
const MOST: u64 = 0x800;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "shown_notice_get" => Ok(s.memo("notice", || bar(s))?.get),
        "shown_notice_render_ret" => Ok(s.memo("notice", || bar(s))?.render_ret),
        "shown_notice_set" => slot_user(s, name, is_set),
        "shown_notice_clear" => slot_user(s, name, is_clear),
        "shown_notice_dismiss" => dismiss(s),
        "message_notice_new" => message_notice_new(s),
        "global_banner_new" => global_banner_new(s),
        _ => Err(Miss::Error(format!("notice has no {name}"))),
    }
}

/// The renderer, and what its call of shown_notice_get tells.
struct Bar { renderer: Vec<Ins>, get: u64, render_ret: u64, slot: u64 }

fn target(x: &Ins) -> Option<u64> { x.op_str.strip_prefix("0x").and(parse_int(&x.op_str)).map(|v| v as u64) }

fn is(x: &Ins, mnemonic: &str, ops: &str) -> bool { x.mnemonic == mnemonic && x.op_str == ops }

fn has(ins: &[Ins], mnemonic: &str, ops: &str) -> bool { ins.iter().any(|x| is(x, mnemonic, ops)) }

/// Whether `want` are among `ins`, one after the other (others may lie between).
fn in_order(ins: &[Ins], want: &[(&str, &str)]) -> bool {
    let mut at = ins.iter();
    want.iter().all(|(m, o)| at.any(|x| is(x, m, o)))
}

fn calls(ins: &[Ins]) -> Vec<usize> { (0..ins.len()).filter(|&i| ins[i].mnemonic == "call").collect() }

/// The register that keeps the argument `arg` from the first call on.
fn kept(ins: &[Ins], arg: &str) -> Option<String> {
    let end = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len());
    ins[..end].iter().find_map(|x| {
        if x.mnemonic != "mov" { return None; }
        x.op_str.strip_suffix(arg)?.strip_suffix(", ").filter(|r| !r.contains('[')).map(str::to_string)
    })
}

/// The slot, when `ins` is shown_notice_get: `(out, a, b, App*)`, None is a first qword of -1.
fn get_slot(ins: &[Ins]) -> Option<u64> {
    let out = kept(ins, "rdi")?;
    let first = *calls(ins).first()?;
    // a, b and the App go on to the look-up as they came
    let slot = ins[..first].iter().find_map(|x| if x.mnemonic == "lea" && x.op_str.starts_with("rdi, [rip") { rip_target(x) } else { None })?;
    let untouched = !ins[..first].iter().any(|x| rmatch(r"^(rsi|rdx|rcx|esi|edx|ecx)\b", &x.op_str).is_some() && x.mnemonic != "push");
    let none = has(ins, "mov", &format!("qword ptr [{out}], 0xffffffffffffffff"));
    (untouched && none && has(ins, "mov", &format!("rax, {out}"))).then_some(slot)
}

/// The call of the renderer that asks for the notice: `call get; mov rax, [out]; cmp rax, -1; je`.
fn asks(ins: &[Ins]) -> Vec<usize> {
    calls(ins).into_iter().filter(|&i| {
        let Some(out) = ins[..i].iter().rev().take_while(|x| x.mnemonic != "call")
            .find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_prefix("rdi, "))?) else { return false };
        i + 3 < ins.len() && is(&ins[i + 1], "mov", &format!("rax, qword ptr [{out}]"))
            && is(&ins[i + 2], "cmp", "rax, -1") && ins[i + 3].mnemonic == "je"
    }).collect()
}

fn bar(s: &Scan) -> R<Bar> {
    let mut hits = Vec::new();
    for f in s.string_funcs(ID) {
        let (b, e) = s.func_of(f)?;
        if e - b > MOST { continue; }
        let ins = s.disasm(b, e)?;
        for i in asks(&ins) {
            let Some((gb, ge)) = target(&ins[i]).and_then(|t| s.lx_fn(t).filter(|f| f.0 == t)) else { continue };
            if ge - gb > 0x60 { continue; }
            if let Some(slot) = get_slot(&s.disasm(gb, ge)?) { hits.push((ins.clone(), gb, ins[i + 1].address, slot)); }
        }
    }
    if hits.len() != 1 { return Err(Miss::Error(format!("the shown notice's renderer: expected 1, found {}", hits.len()))); }
    let (renderer, get, render_ret, slot) = hits.pop().unwrap();
    Ok(Bar { renderer, get, render_ret, slot })
}

/// The place where `ins` takes the slot's address.
fn takes_slot(ins: &[Ins], slot: u64) -> Option<usize> {
    ins.iter().position(|x| x.mnemonic == "lea" && rip_target(x) == Some(slot))
}

/// shown_notice_set `(a, b, ShownNotice*, App*)`: finds the scope's value, moves the notice into it
/// and goes on to what redraws the windows, with (a, b, App*).
fn is_set(ins: &[Ins], slot: u64, _get: u64) -> bool {
    let (Some(a), Some(b), Some(v), Some(app)) = (kept(ins, "rdi"), kept(ins, "rsi"), kept(ins, "rdx"), kept(ins, "rcx")) else { return false };
    let Some(end) = ins.iter().position(|x| x.mnemonic == "jmp" && target(x).is_some()) else { return false };
    let ins = &ins[..end];
    let [find, store] = calls(ins)[..] else { return false };
    let Some(at) = takes_slot(ins, slot) else { return false };
    at < find && in_order(&ins[at..find], &[("mov", &format!("rsi, {a}")), ("mov", &format!("rdx, {b}"))])
        && in_order(&ins[find..store], &[("mov", "rdi, rax"), ("mov", &format!("rsi, {v}"))])
        && in_order(&ins[store..], &[("mov", &format!("rdi, {a}")), ("mov", &format!("rsi, {b}")), ("mov", &format!("rdx, {app}"))])
}

/// shown_notice_clear `({u32 which, a, b}*, u8, App*)`: `which` 1 is the one scope (a, b).
fn is_clear(ins: &[Ins], slot: u64, _get: u64) -> bool {
    let (Some(app), Some(at)) = (kept(ins, "rdx"), takes_slot(ins, slot)) else { return false };
    let Some(first) = calls(ins).first().copied() else { return false };
    let Some(next) = calls(ins).into_iter().find(|&i| i > at) else { return false };
    let scope = |off: &str| ins[..first].iter().any(|x| x.mnemonic == "mov" && rmatch(r"^r\w+, (.*)$", &x.op_str).is_some_and(|c| c[1] == format!("qword ptr [rdi + {off}]")));
    kept(ins, "esi").is_some() && first < at && in_order(&ins[..first], &[("cmp", "dword ptr [rdi], 1")]) && scope("8") && scope("0x10")
        && has(&ins[at..next], "mov", &format!("rcx, {app}"))
}

/// shown_notice_dismiss `(a, b, App*)`: gets the notice (to tell Phoenix's own of it) and empties the scope.
fn is_dismiss(ins: &[Ins], slot: u64, get: u64) -> bool {
    let (Some(a), Some(b), Some(app), Some(at)) = (kept(ins, "rdi"), kept(ins, "rsi"), kept(ins, "rdx"), takes_slot(ins, slot)) else { return false };
    let c = calls(ins);
    let (Some(&first), Some(&next)) = (c.first(), c.iter().find(|&&i| i > at)) else { return false };
    let scope = [("mov", format!("rsi, {a}")), ("mov", format!("rdx, {b}")), ("mov", format!("rcx, {app}"))];
    let scope: Vec<(&str, &str)> = scope.iter().map(|(m, o)| (*m, o.as_str())).collect();
    target(&ins[first]) == Some(get) && first < at && in_order(&ins[..first], &scope) && in_order(&ins[at..next], &scope)
}

/// The Dismiss button's closure {a, b} `(self, event, window, App*)`: where it jumps to.
fn click_target(ins: &[Ins]) -> Option<u64> {
    let [a, b, first, app, jmp] = ins else { return None };
    (is(a, "mov", "rax, qword ptr [rdi]") && is(b, "mov", "rsi, qword ptr [rdi + 8]") && is(first, "mov", "rdi, rax")
        && is(app, "mov", "rdx, rcx") && jmp.mnemonic == "jmp").then(|| target(jmp))?
}

/// The one function `f` of those that take the slot's address.
fn slot_user(s: &Scan, name: &str, f: fn(&[Ins], u64, u64) -> bool) -> R<u64> {
    let bar = s.memo("notice", || bar(s))?;
    let users: BTreeSet<(u64, u64)> = s.refs(bar.slot).into_iter().filter_map(|r| s.lx_fn(r)).collect();
    let mut hits = BTreeSet::new();
    for (b, e) in users {
        if e - b <= MOST && f(&s.disasm(b, e)?, bar.slot, bar.get) { hits.insert(b); }
    }
    one(hits, name)
}

fn dismiss(s: &Scan) -> R<u64> {
    let f = slot_user(s, "shown_notice_dismiss", is_dismiss)?;
    let clicks = s.rel32_sites(0xE9, f).into_iter().filter_map(|j| s.lx_fn(j)).collect::<BTreeSet<_>>();
    for (b, e) in clicks {
        if e - b <= 0x20 && click_target(&s.disasm(b, e)?) == Some(f) { return Ok(f); }
    }
    Err(Miss::Error("shown_notice_dismiss: no closure goes to it".into()))
}

/// The renderer's calls with those arguments: (its target, the next call's).
fn makes(ins: &[Ins], args: impl Fn(&[Ins]) -> bool) -> BTreeSet<(u64, u64)> {
    let c = calls(ins);
    let from = |k: usize| if k == 0 { 0 } else { c[k - 1] + 1 };
    (0..c.len()).filter(|&k| args(&ins[from(k)..c[k]])).filter_map(|k| Some((target(&ins[c[k]])?, target(&ins[*c.get(k + 1)?])?))).collect()
}

fn loads(ins: &[Ins], reg: &str) -> bool {
    ins.iter().any(|x| matches!(x.mnemonic.as_str(), "lea" | "mov") && x.op_str.starts_with(&format!("{reg}, ")))
}

/// The id and a label: only the old bar's constructor gets both.
fn has_label(ins: &[Ins], ids: &[u64]) -> bool {
    ins.iter().any(|x| x.mnemonic == "lea" && x.op_str.starts_with("rsi, ") && rip_target(x).is_some_and(|t| ids.contains(&t))) && loads(ins, "r9")
}

fn makes_message(ins: &[Ins], ids: &[u64]) -> bool {
    has_label(ins, ids) && has(ins, "mov", &format!("edx, {:#x}", ID.len())) && has(ins, "mov", "ecx, 4") && loads(ins, "r8")
}

fn makes_banner(ins: &[Ins]) -> bool {
    has(ins, "mov", "edx, 3") && has(ins, "xor", "ecx, ecx") && loads(ins, "rsi") && loads(ins, "r8")
}

/// Whether `reg` (an argument) is read as a value of 0x18 bytes: a String or SmolStr that is moved.
fn moves(ins: &[Ins], reg: &str) -> bool {
    ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{reg} + 0x10]")))
        && has(ins, "movups", &format!("xmm0, xmmword ptr [{reg}]"))
}

/// Whether the byte or word at `[out + off]` is set to `value`, itself or through a register.
fn sets(ins: &[Ins], size: &str, out: &str, off: &str, value: &str) -> bool {
    let to = format!("{size} ptr [{out} + {off}], ");
    ins.iter().enumerate().any(|(i, x)| {
        let Some(v) = (x.mnemonic == "mov").then(|| x.op_str.strip_prefix(&to)).flatten() else { return false };
        v == value || ins[..i].iter().rev().find(|y| y.op_str.starts_with(&format!("{v}, ")))
            .is_some_and(|y| is(y, "mov", &format!("{v}, {value}")))
    })
}

/// message_notice_new: the colour at 0x90, the label at 0x40, no second button at 0x58 (a SmolStr's
/// first byte 0xff) and no closure at 0x80 yet.
fn is_message_new(ins: &[Ins]) -> bool {
    let (Some(out), Some(colour), Some(label)) = (kept(ins, "rdi"), kept(ins, "ecx").and_then(|r| low_byte(&r)), kept(ins, "r9")) else { return false };
    let first = calls(ins).first().copied().unwrap_or(0);
    moves(&ins[..first], "r8")
        && ins[..first].iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with("], rsi"))
        && ins[..first].iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with("], rdx"))
        && in_order(ins, &[("movups", &format!("xmm0, xmmword ptr [{label}]")), ("movups", &format!("xmmword ptr [{out} + 0x40], xmm0"))])
        && has(ins, "mov", &format!("byte ptr [{out} + 0x90], {colour}"))
        && has(ins, "mov", &format!("byte ptr [{out} + 0x58], 0xff"))
        && has(ins, "mov", &format!("qword ptr [{out} + 0x80], 0"))
}

/// global_banner_new: the kind at 0x149, no buttons (an icon of 0xfffe at 0x40 and 0x70) and no
/// closure at 0x130 yet.
fn is_banner_new(ins: &[Ins]) -> bool {
    let (Some(out), Some(kind), Some(flag)) = (kept(ins, "rdi"), kept(ins, "edx").and_then(|r| low_byte(&r)), kept(ins, "ecx").and_then(|r| low_byte(&r))) else { return false };
    let first = calls(ins).first().copied().unwrap_or(0);
    moves(&ins[..first], "rsi") && moves(&ins[..first], "r8")
        && has(ins, "mov", &format!("byte ptr [{out} + 0x149], {kind}"))
        && has(ins, "mov", &format!("byte ptr [{out} + 0x14a], {flag}"))
        && sets(ins, "word", &out, "0x40", "0xfffe") && sets(ins, "word", &out, "0x70", "0xfffe")
        && in_order(ins, &[("xor", "eax, eax"), ("mov", &format!("qword ptr [{out} + 0x130], rax"))])
}

/// The vtable `ins` puts at `[bar + off + 8]`, next to the closure's {a, b} at `off`: the function
/// after a bar's constructor, `(out, bar*, a, b)`.
fn closure_vtable(ins: &[Ins], off: u64) -> Option<u64> {
    let bar = kept(ins, "rsi")?;
    kept(ins, "rdx")?;
    kept(ins, "rcx")?;
    let data = format!("qword ptr [{bar} + {off:#x}], r");
    let vt = format!("qword ptr [{bar} + {:#x}], rax", off + 8);
    let at = ins.iter().position(|x| x.mnemonic == "mov" && x.op_str.starts_with(&data))?;
    match &ins[at + 1..] {
        [lea, mov, ..] if lea.mnemonic == "lea" && lea.op_str.starts_with("rax, [rip") && is(mov, "mov", &vt) => rip_target(lea),
        _ => None,
    }
}

/// The one constructor of a bar: called by the renderer as `args` says, of the shape `new`, and
/// followed by the function that puts the Dismiss closure at `off`.
fn constructor(s: &Scan, name: &str, args: impl Fn(&[Ins]) -> bool, new: fn(&[Ins]) -> bool, off: u64) -> R<u64> {
    let bar = s.memo("notice", || bar(s))?;
    let dismiss = dismiss(s)?;
    let mut hits = BTreeSet::new();
    for (f, next) in makes(&bar.renderer, args) {
        let ((Some((b, e)), Some((nb, ne))), true) = ((s.lx_fn(f), s.lx_fn(next)), f != next) else { continue };
        if b != f || nb != next || e - b > MOST || ne - nb > MOST || !new(&s.disasm(b, e)?) { continue; }
        let Some(vt) = closure_vtable(&s.disasm(nb, ne)?, off) else { continue };
        // {no drop, 0x10 bytes, aligned to 8, call_once, call_mut, call}
        let click = s.qword(vt + 0x28);
        if s.qword(vt) != 0 || s.qword(vt + 8) != 0x10 || s.qword(vt + 0x10) != 8 { continue; }
        let Some((cb, ce)) = s.lx_fn(click) else { continue };
        if cb == click && ce - cb <= 0x20 && click_target(&s.disasm(cb, ce)?) == Some(dismiss) { hits.insert(f); }
    }
    one(hits, name)
}

fn message_notice_new(s: &Scan) -> R<u64> {
    let ids = s.strings(ID);
    let bar = s.memo("notice", || bar(s))?;
    if makes(&bar.renderer, |a| has_label(a, &ids)).is_empty() { return Err(Miss::Absent("this build has only the new notice bar".into())); }
    constructor(s, "message_notice_new", |a| makes_message(a, &ids), is_message_new, 0x80)
}

fn global_banner_new(s: &Scan) -> R<u64> { constructor(s, "global_banner_new", makes_banner, is_banner_new, 0x130) }

#[cfg(test)]
mod tests {
    use super::*;

    const SLOT: u64 = 0x1b88a7f0;
    const GET_AT: u64 = 0x11df2e54;
    const DISMISS_AT: u64 = 0x11df2e8b;
    const ID_AT: u64 = 0x1efcc82;

    /// 2.0.101989: shown_notice_get.
    const GET: &str = "push rbx; mov rbx, rdi; lea rdi, [rip -> 0x1b88a7f0]; call 0x11dbb260; test rax, rax; je 0x11df2e7f; xor esi, \
        esi; cmp qword ptr [rax], -1; cmovne rsi, rax; mov rdi, rbx; call 0x11d87d3a; jmp 0x11df2e86; mov qword ptr \
        [rbx], 0xffffffffffffffff; mov rax, rbx; pop rbx; ret";
    /// shown_notice_set, without its unwind code.
    const SET: &str = "push r15; push r14; push r12; push rbx; push rax; mov rbx, rcx; mov r14, rdx; mov r15, rsi; mov r12, rdi; lea \
        rdi, [rip -> 0x1b88a7f0]; mov rsi, r12; mov rdx, r15; call 0x11dbb31f; mov rdi, rax; mov rsi, r14; call \
        0x1a9c9d70; mov rdi, r12; mov rsi, r15; mov rdx, rbx; add rsp, 8; pop rbx; pop r12; pop r14; pop r15; jmp \
        0x11b97410";
    /// shown_notice_clear up to its loop over the scopes.
    const CLEAR: &str = "push rbp; push r15; push r14; push r13; push r12; push rbx; sub rsp, 0x38; mov rbx, rdx; mov ebp, esi; cmp dword \
        ptr [rdi], 1; jne 0x11df2fd5; mov r14, qword ptr [rdi + 8]; mov r15, qword ptr [rdi + 0x10]; call 0xaf29949; mov \
        edi, 0x10; mov esi, 8; call 0xfde4146; test rax, rax; je 0x11df30c3; mov qword ptr [rax], r14; mov qword ptr \
        [rax + 8], r15; mov ecx, 1; mov qword ptr [rsp + 0x20], rcx; mov qword ptr [rsp + 0x28], rax; mov qword ptr [rsp \
        + 0x30], rcx; mov edx, 1; jmp 0x11df3012; mov r14, rsp; mov rdi, r14; mov rsi, rbx; call 0x144560f7; mov rsi, \
        qword ptr [r14 + 8]; imul rdx, qword ptr [r14 + 0x10], 0x38; add rdx, rsi; lea rdi, [rsp + 0x20]; call \
        0x1355b571; mov rdi, rsp; call 0x11b41667; mov rdx, qword ptr [rsp + 0x20]; mov rax, qword ptr [rsp + 0x28]; mov \
        rcx, qword ptr [rsp + 0x30]; mov rsi, rcx; shl rsi, 4; add rsi, rax; mov qword ptr [rsp], rax; mov qword ptr \
        [rsp + 8], rax; mov qword ptr [rsp + 0x10], rdx; mov qword ptr [rsp + 0x18], rsi; test rcx, rcx; je 0x11df30ab; \
        lea r14, [rip -> 0x1b88a7f0]; movzx ebp, bpl; lea rcx, [rax + 0x10]; mov qword ptr [rsp + 8], rcx; mov r15, \
        qword ptr [rax]; mov r12, qword ptr [rax + 8]; mov rdi, r14; mov rsi, r15; mov rdx, r12; mov rcx, rbx; call \
        0x11dbb3c7";
    /// shown_notice_dismiss, without its unwind code.
    const DISMISS: &str = "push r15; push r14; push r12; push rbx; sub rsp, 0x68; mov rbx, rdx; mov r14, rsi; mov r15, rdi; lea r12, [rsp + \
        0x38]; mov rdi, r12; mov rsi, r15; mov rdx, r14; mov rcx, rbx; call 0x11df2e54; cmp qword ptr [r12], -1; je \
        0x11df2f08; movups xmm0, xmmword ptr [rsp + 0x38]; movups xmm1, xmmword ptr [rsp + 0x48]; movups xmm2, xmmword \
        ptr [rsp + 0x58]; movaps xmmword ptr [rsp + 0x20], xmm2; movaps xmmword ptr [rsp + 0x10], xmm1; movaps xmmword \
        ptr [rsp], xmm0; mov rdi, r15; mov rsi, r14; mov rdx, rbx; call 0x1442098b; test rax, rax; je 0x11df2f00; mov \
        rdi, rax; call 0xaec0150; mov rdi, rax; call 0x17ba9d90; mov rdi, rsp; call 0x11b6ad5a; lea rdi, [rip -> \
        0x1b88a7f0]; mov rsi, r15; mov rdx, r14; mov rcx, rbx; call 0x11dbb3c7; test rax, rax; je 0x11df2f4f; mov rdi, \
        rax; xor esi, esi; call 0x1a9c9dd0; test al, al; je 0x11df2f4f; mov rdi, r15; mov rsi, r14; mov rdx, rbx; call \
        0x11df2a33; mov rdi, r15; mov rsi, r14; mov rdx, rbx; call 0x11b97410; add rsp, 0x68; pop rbx; pop r12; pop r14; \
        pop r15; ret";
    /// The click closure of both bars, {a, b}.
    const CLICK: &str = "mov rax, qword ptr [rdi]; mov rsi, qword ptr [rdi + 8]; mov rdi, rax; mov rdx, rcx; jmp 0x11df2e8b";
    /// The renderer, up to the last call of the old bar.
    const RENDERER: &str = "push r15; push r14; push r13; push r12; push rbx; sub rsp, 0x310; mov r12, rsi; mov rbx, rdi; mov rdi, rsi; call \
        0x11eca2bb; mov rdi, rax; call 0x143e7b8c; mov r15, rax; mov r14, rdx; mov rcx, qword ptr [r12]; lea r13, [rsp + \
        0x50]; mov rdi, r13; mov rsi, rax; call 0x11df2e54; mov rax, qword ptr [r13]; cmp rax, -1; je 0x11df2d05; mov \
        rcx, qword ptr [rsp + 0x78]; mov qword ptr [rsp + 0x48], rcx; movups xmm0, xmmword ptr [rsp + 0x58]; movups \
        xmm1, xmmword ptr [rsp + 0x68]; movups xmmword ptr [rsp + 0x38], xmm1; movups xmmword ptr [rsp + 0x28], xmm0; \
        mov qword ptr [rsp + 0x20], rax; mov rdi, r12; call 0x11eca2bb; mov rdi, rax; call 0xaec0150; mov rdi, rax; call \
        0xfef884c; test al, al; je 0x11df2d11; lea rax, [rsp + 0x20]; lea rdx, [rsp + 0x1c0]; mov qword ptr [rdx], rax; \
        lea rax, [rip -> 0xb149680]; mov qword ptr [rdx + 8], rax; lea rsi, [rip -> 0x17bc4c5]; lea rdi, [rsp + 0x50]; \
        call 0x1ab02de0; lea rdi, [rsp + 0x50]; movups xmm0, xmmword ptr [rdi]; movaps xmmword ptr [rsp], xmm0; mov rdx, \
        qword ptr [rdi + 0x10]; mov qword ptr [rsp + 0x10], rdx; mov rsi, qword ptr [rsp + 8]; call 0x16764276; mov rax, \
        qword ptr [rsp + 0x60]; mov qword ptr [rsp + 0x1d0], rax; movups xmm0, xmmword ptr [rsp + 0x50]; movaps xmmword \
        ptr [rsp + 0x1c0], xmm0; mov rdi, rsp; call 0x11b454a0; lea r8, [rsp + 0x1c0]; mov rax, qword ptr [r8 + 0x10]; \
        lea rsi, [rsp + 0x1a0]; mov qword ptr [rsi + 0x10], rax; movaps xmm0, xmmword ptr [r8]; movaps xmmword ptr \
        [rsi], xmm0; mov rax, qword ptr [rsp + 0x30]; mov qword ptr [r8 + 0x10], rax; movups xmm0, xmmword ptr [rsp + \
        0x20]; movaps xmmword ptr [r8], xmm0; lea rdi, [rsp + 0x50]; mov edx, 3; xor ecx, ecx; call 0x11b11c11; lea rdi, \
        [rsp + 0x1c0]; lea rsi, [rsp + 0x50]; mov rdx, r15; mov rcx, r14; call 0x11b11645; lea rsi, [rip -> 0x1efcc82]; \
        lea rdi, [rsp + 0x50]; lea rcx, [rsp + 0x1c0]; mov edx, 0xc; call 0x11e2123b; jmp 0x11df2dc9; mov qword ptr \
        [rbx], 0; jmp 0x11df2dec; mov rax, qword ptr [rsp + 0x30]; mov qword ptr [rsp + 0x10], rax; movups xmm0, xmmword \
        ptr [rsp + 0x20]; movaps xmmword ptr [rsp], xmm0; lea rax, [rip -> 0x1989046]; lea r8, [rsp + 0x50]; mov qword \
        ptr [r8], rax; mov qword ptr [r8 + 8], 7; mov qword ptr [r8 + 0x10], 1; mov qword ptr [r8 + 0x18], 0; lea rsi, \
        [rip -> 0x198904d]; lea rdi, [rsp + 0x1c0]; movabs rcx, 0xe58f43e1c63a0258; mov edx, 7; call 0x155fd5a0; lea \
        rsi, [rip -> 0x1efcc82]; lea rdi, [rsp + 0x50]; mov r8, rsp; lea r9, [rsp + 0x1c0]; mov edx, 0xc; mov ecx, 4; \
        call 0x11a897c1; lea rdi, [rsp + 0x1c0]; lea rsi, [rsp + 0x50]; mov rdx, r15; mov rcx, r14; call 0x11a898ce; lea \
        rdx, [rip -> 0x1af282f8]; lea rdi, [rsp + 0x50]; lea rsi, [rsp + 0x1c0]; call 0x12e7588f";
    /// message_notice_new, without its unwind code.
    const MESSAGE: &str = "push rbp; push r14; push rbx; sub rsp, 0x70; mov rbx, r9; mov ebp, ecx; mov r14, rdi; mov byte ptr [rsp + 0x20], \
        0x18; mov qword ptr [rsp + 0x28], rsi; mov qword ptr [rsp + 0x30], rdx; mov byte ptr [rsp + 0x18], 2; mov rdx, \
        qword ptr [r8 + 0x10]; mov qword ptr [rsp + 0x10], rdx; movups xmm0, xmmword ptr [r8]; movaps xmmword ptr [rsp], \
        xmm0; mov rsi, qword ptr [rsp + 8]; lea rdi, [rsp + 0x58]; call 0x16764276; mov rax, qword ptr [rsp + 0x68]; mov \
        qword ptr [rsp + 0x50], rax; movups xmm0, xmmword ptr [rsp + 0x58]; movaps xmmword ptr [rsp + 0x40], xmm0; mov \
        rdi, rsp; call 0x11b454a0; mov rax, qword ptr [rbx + 0x10]; mov qword ptr [r14 + 0x50], rax; movups xmm0, \
        xmmword ptr [rbx]; movups xmmword ptr [r14 + 0x40], xmm0; movups xmm0, xmmword ptr [rsp + 0x18]; movups xmm1, \
        xmmword ptr [rsp + 0x28]; movups xmmword ptr [r14], xmm0; movups xmmword ptr [r14 + 0x10], xmm1; mov rax, qword \
        ptr [rsp + 0x38]; mov qword ptr [r14 + 0x20], rax; mov byte ptr [r14 + 0x90], bpl; movaps xmm0, xmmword ptr [rsp \
        + 0x40]; movups xmmword ptr [r14 + 0x28], xmm0; mov rax, qword ptr [rsp + 0x50]; mov qword ptr [r14 + 0x38], \
        rax; mov byte ptr [r14 + 0x58], 0xff; mov qword ptr [r14 + 0x80], 0; mov rax, r14; add rsp, 0x70; pop rbx; pop \
        r14; pop rbp; ret";
    /// global_banner_new, without its unwind code.
    const BANNER: &str = "push rbp; push r14; push rbx; sub rsp, 0x70; mov ebp, ecx; mov r14d, edx; mov rbx, rdi; mov rax, qword ptr [rsi \
        + 0x10]; mov qword ptr [rsp + 0x30], rax; movups xmm0, xmmword ptr [rsi]; movups xmmword ptr [rsp + 0x20], xmm0; \
        mov byte ptr [rsp + 0x18], 2; mov rdx, qword ptr [r8 + 0x10]; mov qword ptr [rsp + 0x10], rdx; movups xmm0, \
        xmmword ptr [r8]; movaps xmmword ptr [rsp], xmm0; mov rsi, qword ptr [rsp + 8]; lea rdi, [rsp + 0x58]; call \
        0x16764276; mov rax, qword ptr [rsp + 0x68]; mov qword ptr [rsp + 0x50], rax; movups xmm0, xmmword ptr [rsp + \
        0x58]; movaps xmmword ptr [rsp + 0x40], xmm0; mov rdi, rsp; call 0x11b454a0; mov rax, qword ptr [rsp + 0x38]; \
        mov qword ptr [rbx + 0xa8], rax; movups xmm0, xmmword ptr [rsp + 0x18]; movups xmm1, xmmword ptr [rsp + 0x28]; \
        movups xmmword ptr [rbx + 0x98], xmm1; movups xmmword ptr [rbx + 0x88], xmm0; mov byte ptr [rbx + 0x148], 0; mov \
        byte ptr [rbx + 0x149], r14b; mov byte ptr [rbx + 0x14a], bpl; mov al, 0xff; mov byte ptr [rbx + 0xc8], al; \
        movaps xmm0, xmmword ptr [rsp + 0x40]; movups xmmword ptr [rbx + 0xb0], xmm0; mov rcx, qword ptr [rsp + 0x50]; \
        mov qword ptr [rbx + 0xc0], rcx; mov qword ptr [rbx], 0xffffffffffffffff; mov byte ptr [rbx + 0xe0], al; xor \
        eax, eax; mov qword ptr [rbx + 0x110], rax; mov qword ptr [rbx + 0x120], rax; mov byte ptr [rbx + 0x82], 2; mov \
        cx, 0xfffe; mov word ptr [rbx + 0x40], cx; mov word ptr [rbx + 0x70], cx; mov qword ptr [rbx + 0x130], rax; mov \
        qword ptr [rbx + 0x140], rax; mov dword ptr [rbx + 0x14b], 0; mov rax, rbx; add rsp, 0x70; pop rbx; pop r14; pop \
        rbp; ret";
    /// What puts the closure into the old bar.
    const MESSAGE_DISMISS: &str = "push r15; push r14; push r13; push r12; push rbx; mov r12, rcx; mov r13, rdx; mov rbx, rsi; mov r14, rdi; call \
        0xaf29949; mov edi, 0x10; mov esi, 8; call 0xfde4146; test rax, rax; je 0x11a89951; mov r15, rax; mov qword ptr \
        [rax], r13; mov qword ptr [rax + 8], r12; cmp qword ptr [rbx + 0x80], 0; je 0x11a8991e; lea rdi, [rbx + 0x80]; \
        call 0x11b45621; mov qword ptr [rbx + 0x80], r15; lea rax, [rip -> 0x1af07588]; mov qword ptr [rbx + 0x88], rax; \
        mov edx, 0x98; mov rdi, r14; mov rsi, rbx; call 0x0; mov rax, r14; pop rbx; pop r12; pop r13; pop r14; pop r15; \
        ret";
    /// What puts it into the new one.
    const BANNER_DISMISS: &str = "push r15; push r14; push r13; push r12; push rbx; mov r12, rcx; mov r13, rdx; mov rbx, rsi; mov r14, rdi; call \
        0xaf29949; mov edi, 0x20; mov esi, 8; call 0xfde4146; test rax, rax; je 0x11b116dd; mov r15, rax; mov eax, 1; \
        mov qword ptr [r15], rax; mov qword ptr [r15 + 8], rax; mov qword ptr [r15 + 0x10], r13; mov qword ptr [r15 + \
        0x18], r12; mov rax, qword ptr [rbx + 0x130]; test rax, rax; je 0x11b116aa; dec qword ptr [rax]; jne 0x11b116aa; \
        lea rdi, [rbx + 0x130]; call 0x1664ff90; mov qword ptr [rbx + 0x130], r15; lea rax, [rip -> 0x1af07588]; mov \
        qword ptr [rbx + 0x138], rax; mov edx, 0x150; mov rdi, r14; mov rsi, rbx; call 0x0; mov rax, r14; pop rbx; pop \
        r12; pop r13; pop r14; pop r15; ret";

    /// Instructions of one byte each; `[rip -> X]` is an operand at the address X.
    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            let address = 0x1000 + i as u64;
            let op_str = match o.split_once("[rip -> ") {
                Some((a, b)) => {
                    let (to, rest) = b.split_once(']').unwrap();
                    format!("{a}[rip + {:#x}]{rest}", parse_int(to).unwrap() - address as i64 - 1)
                }
                None => o.into(),
            };
            Ins { address, size: 1, mnemonic: m.into(), op_str }
        }).collect()
    }

    /// `is` holds for `text`, and for none of its changed forms.
    fn only(text: &str, is: impl Fn(&[Ins]) -> bool, changed: &[(&str, &str)]) {
        assert!(is(&ins(text)), "{text}");
        for (from, to) in changed {
            assert!(text.contains(from), "{from}");
            assert!(!is(&ins(&text.replacen(from, to, 1))), "{from} -> {to}");
        }
    }

    #[test]
    fn takes_shown_notice_get() {
        only(GET, |i| get_slot(i) == Some(SLOT), &[
            ("0xffffffffffffffff", "0"),                              // another value for none
            ("mov rbx, rdi; lea", "mov rbx, rdi; mov rsi, rdx; lea"),   // the arguments are others
            ("[rip -> 0x1b88a7f0]", "[rsi + 8]"),                     // no static
            ("mov rax, rbx", "mov rax, rsi"),                         // it returns something else
        ]);
    }

    #[test]
    fn tells_the_users_of_the_slot_apart() {
        let set = |i: &[Ins]| is_set(i, SLOT, GET_AT);
        let clear = |i: &[Ins]| is_clear(i, SLOT, GET_AT);
        let dismiss = |i: &[Ins]| is_dismiss(i, SLOT, GET_AT);
        only(SET, set, &[
            ("[rip -> 0x1b88a7f0]", "[rip -> 0x1b88a7f8]"),   // another slot
            ("mov rsi, r14", "mov rsi, r15"),               // the third argument is not what it stores
            ("mov rdx, rbx", "mov rdx, r14"),               // the fourth not the App
            ("mov rsi, r12", "mov rsi, r15"),               // a and b the other way round
            ("call 0x1a9c9d70", "call 0x1a9c9d70; call 0x1a9c9d80"),
        ]);
        only(CLEAR, clear, &[
            ("cmp dword ptr [rdi], 1", "cmp dword ptr [rdi], 2"),
            ("[rdi + 0x10]", "[rdi + 0x18]"),   // the scope lies elsewhere
            ("mov rbx, rdx", "mov rbx, rcx"),   // the third argument is not the App
            ("mov ebp, esi; ", ""),             // no flag
        ]);
        only(DISMISS, dismiss, &[
            ("call 0x11df2e54", "call 0x11df2e58"),   // does not look the notice up
            ("mov rbx, rdx", "mov rbx, rcx"),
            ("mov rsi, r15", "mov rsi, r14"),
            ("[rip -> 0x1b88a7f0]", "[rip -> 0x1b88a7f8]"),
        ]);
        for (text, n) in [(GET, 0), (SET, 1), (CLEAR, 1), (DISMISS, 1)] {
            let i = ins(text);
            assert_eq!([set(&i), clear(&i), dismiss(&i)].iter().filter(|x| **x).count(), n, "{text}");
        }
    }

    #[test]
    fn takes_the_dismiss_closure() {
        only(CLICK, |i| click_target(i) == Some(DISMISS_AT), &[
            ("mov rdx, rcx", "mov rdx, rsi"),   // not the App
            ("[rdi + 8]", "[rdi + 0x10]"),
            ("jmp", "call"),
        ]);
    }

    #[test]
    fn finds_what_the_renderer_calls() {
        let i = ins(RENDERER);
        let ask = asks(&i);
        assert_eq!(ask.iter().map(|&k| target(&i[k]).unwrap()).collect::<Vec<_>>(), [GET_AT]);
        only(RENDERER, |i| asks(i).len() == 1, &[("cmp rax, -1", "cmp rax, 0"), ("[r13]; cmp", "[rsp + 0x50]; cmp")]);
        let message = |i: &[Ins]| makes(i, |a| makes_message(a, &[ID_AT])) == BTreeSet::from([(0x11a897c1, 0x11a898ce)]);
        let banner = |i: &[Ins]| makes(i, makes_banner) == BTreeSet::from([(0x11b11c11, 0x11b11645)]);
        only(RENDERER, message, &[("mov ecx, 4", "mov ecx, 3"), ("lea r9, [rsp + 0x1c0]; mov edx, 0xc", "lea r9, [rsp + 0x1c0]; mov edx, 0xd")]);
        only(RENDERER, banner, &[("mov edx, 3", "mov edx, 5"), ("xor ecx, ecx", "mov ecx, 1")]);
        assert!(makes(&i, |a| makes_message(a, &[ID_AT + 1])).is_empty(), "another id");
        // a build with the new bar only: it is found all the same, and the old one is known to be gone
        let (new, _) = RENDERER.split_once("; mov rax, qword ptr [rsp + 0x30]; mov qword ptr [rsp + 0x10], rax; movups xmm0, xmmword ptr [rsp + 0x20]; movaps xmmword ptr [rsp], xmm0").unwrap();
        let new = ins(new);
        let label = |i: &[Ins]| makes(i, |a| has_label(a, &[ID_AT])).len();
        assert!(banner(&new) && !message(&new) && asks(&new).len() == 1 && label(&new) == 0);
        assert_eq!(label(&ins(&RENDERER.replace("mov ecx, 4", "mov ecx, 9"))), 1, "changed, not gone");
    }

    #[test]
    fn takes_the_constructors_of_both_bars() {
        only(MESSAGE, is_message_new, &[
            ("+ 0x90], bpl", "+ 0x90], bl"),         // the byte is not the colour
            ("+ 0x58], 0xff", "+ 0x59], 0xff"),      // the second button lies elsewhere
            ("[r14 + 0x80], 0", "[r14 + 0x88], 0"),
            ("mov rbx, r9", "mov rbx, r8"),          // no label argument
            ("[r8 + 0x10]", "[r8 + 0x18]"),          // the text is no String
        ]);
        only(BANNER, is_banner_new, &[
            ("+ 0x149], r14b", "+ 0x149], bpl"),     // the kind and the flag the other way round
            ("mov cx, 0xfffe", "mov cx, 0xffff"),    // a button with no icon, instead of none
            ("[rbx + 0x40], cx", "[rbx + 0x48], cx"),
            ("[rbx + 0x130], rax", "[rbx + 0x138], rax"),
            ("[rsi + 0x10]", "[rsi + 0x18]"),        // the key is no SmolStr
        ]);
        assert!(!is_message_new(&ins(BANNER)) && !is_banner_new(&ins(MESSAGE)));
    }

    #[test]
    fn reads_the_closure_put_into_a_bar() {
        const VTABLE: u64 = 0x1af07588;
        only(MESSAGE_DISMISS, |i| closure_vtable(i, 0x80) == Some(VTABLE), &[("[rbx + 0x88], rax", "[rbx + 0x90], rax"), ("mov r12, rcx; ", "")]);
        only(BANNER_DISMISS, |i| closure_vtable(i, 0x130) == Some(VTABLE), &[("[rbx + 0x138], rax", "[rbx + 0x140], rax"), ("mov r13, rdx; ", "")]);
        assert_eq!(closure_vtable(&ins(BANNER_DISMISS), 0x80), None);
    }
}
