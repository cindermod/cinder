//! CallTimer: the voice panel's status line, and the view it is drawn in.
//!
//!   - rtc_status_label: label(&mut String, status: u8, &locale), which looks a status' name up in a
//!     table of message keys. 1 has to be voice connected and 2 video connected there: for those two the
//!     plugin adds the time.
//!   - rtc_panel_text: text(&mut out, app), the function of voice/rtc_panel_text.rs that has one of these
//!     labels made in a String of its own, copies it and frees it, so the plugin can change that String.
//!   - field window_view_stack: the pointer of gpui Window's `rendered_entity_stack: Vec<EntityId>`, the
//!     views being drawn, the innermost last. `Window::current_view` is
//!     `self.rendered_entity_stack.last().copied().unwrap()`: the one line of window.rs that takes the last
//!     of a vector of 8-byte values and panics without one. It is inlined in several functions (each
//!     hands the id to a listener that calls App::notify with it), which have to agree.
use super::plugins::kept;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Scan, DESKTOP, LX_GPUI, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

const VOICE: &str = "CONNECTION_STATUS_VOICE_CONNECTED";
const VIDEO: &str = "CONNECTION_STATUS_VIDEO_CONNECTED";

pub fn label(s: &Scan) -> R<u64> {
    Ok(*s.memo("plugins: rtc status label", || {
        let is = |at: u64, name: &str| s.img.read(at, name.len() as u64)[..] == *name.as_bytes();
        let mut found = BTreeSet::new();
        for key in s.strings(VOICE) {
            for at in s.qword_hits(key) {
                if !is(s.qword(at + 8), VIDEO) { continue; }
                for f in s.refs(at - 8).into_iter().filter_map(|r| s.lx_fn(r)).map(|r| r.0).collect::<BTreeSet<_>>() {
                    if is_label(&s.lx_body(f, None)?, at - 8) { found.insert(f); }
                }
            }
        }
        one(found, "rtc_status_label")
    })?)
}

pub fn text(s: &Scan) -> R<u64> {
    let label = label(s)?;
    let here = s.location_funcs_any(&format!("{DESKTOP}discord-desktop-app-api/src/voice/rtc_panel_text.rs"));
    let mut found = Vec::new();
    for f in s.lx_callers(label).into_iter().filter_map(|at| s.lx_fn(at)).map(|r| r.0).collect::<BTreeSet<_>>() {
        if here.contains(&f) && is_text(&s.lx_body(f, None)?, label) { found.push(f); }
    }
    one(found, "rtc_panel_text")
}

pub fn fields(s: &Scan) -> R<Fields> {
    let mut seen = Vec::new();   // (function, offset, the Location its panic names)
    for f in s.location_funcs_any(&format!("{LX_GPUI}window.rs")) {
        seen.extend(last_or_panic(&s.lx_body(f, None)?).into_iter().map(|(at, loc)| (f, at, loc)));
    }
    let functions: BTreeSet<u64> = seen.iter().map(|x| x.0).collect();
    let places: BTreeSet<(i64, u64)> = seen.iter().map(|x| (x.1, x.2)).collect();
    if functions.len() < 3 || places.len() != 1 {
        miss!("window_view_stack: expected one vector in 3 functions or more, found {} in {}", places.len(), functions.len());
    }
    Ok(vec![("window_view_stack".into(), seen[0].1)])
}

/// label(out, status, locale): the table indexed by the status' byte, and a String written to out.
fn is_label(ins: &[Ins], table: u64) -> bool {
    let Some(out) = kept(ins, "rdi") else { return false };
    let has = |m: &str, o: &str| ins.iter().any(|x| x.mnemonic == m && x.op_str == o);
    let Some(base) = ins.iter().filter(|x| x.mnemonic == "lea" && rip_target(x) == Some(table)).find_map(|x| x.op_str.split(", ").next()) else { return false };
    let call = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0);
    ins[..call].iter().any(|x| x.mnemonic == "movzx" && x.op_str == "eax, sil")
        && ins[..call].iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!("qword ptr [{base} + rax*8]")))
        && ins[..call].iter().any(|x| x.mnemonic == "mov" && x.op_str == "rdi, rdx")
        && ["", " + 8", " + 0x10"].iter().all(|o| ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"qword ptr \[{out}{}\], r\w+$", o.replace('+', r"\+")), &x.op_str).is_some()))
        && has("mov", &format!("rax, {out}"))
}

/// text(out, app): the label's String on its own stack, read and dropped after the call. The function beside
/// it does the same for a status it is given as a third argument.
fn is_text(ins: &[Ins], label: u64) -> bool {
    let (Some(_), Some(_), None) = (kept(ins, "rdi"), kept(ins, "rsi"), kept(ins, "rdx")) else { return false };
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && parse_int(&ins[k].op_str) == Some(label as i64)).collect();
    let [k] = calls[..] else { return false };
    let before = &ins[k.saturating_sub(3)..k];
    let Some(at) = before.iter().find_map(|x| rmatch(r"rdi, \[rsp \+ (0x[0-9a-f]+|\d+)\]$", &x.op_str).filter(|_| x.mnemonic == "lea").and_then(|m| parse_int(&m[1]))) else { return false };
    let hex = |v: i64| if v < 10 { format!("{v}") } else { format!("{v:#x}") };
    let after = |m: &str, o: String, n: usize| ins[k + 1..].iter().take(n).any(|x| x.mnemonic == m && x.op_str == o);
    before.iter().any(|x| x.mnemonic == "movzx" && x.op_str.starts_with("esi, "))
        && after("mov", format!("rsi, qword ptr [rsp + {}]", hex(at + 8)), 2) && after("mov", format!("rdx, qword ptr [rsp + {}]", hex(at + 0x10)), 2)
        && ins[k + 3..].windows(2).take(12).any(|w| w[0].mnemonic == "lea" && w[0].op_str == format!("rdi, [rsp + {}]", hex(at)) && w[1].mnemonic == "call")
}

/// `mov n, [w + L + 8]; test n, n; je panic; ...; mov p, [w + L]; ...; mov v, [p + n*8 - 8]`, where panic is
/// `lea rdi, <Location>; call`: each (L, Location).
fn last_or_panic(ins: &[Ins]) -> Vec<(i64, u64)> {
    let load = |x: &Ins| rmatch(r"(r\w+), qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "mov")
        .and_then(|m| Some((m[1].to_string(), m[2].to_string(), parse_int(&m[3])?)));
    let mut out = Vec::new();
    for (k, w) in ins.windows(3).enumerate() {
        if w[1].mnemonic != "test" || w[2].mnemonic != "je" { continue; }
        let Some((n, win, len)) = load(&w[0]) else { continue };
        if len < 0x400 || w[1].op_str != format!("{n}, {n}") { continue; }
        let Some(to) = parse_int(&w[2].op_str) else { continue };
        let Some(p) = ins.iter().position(|x| x.address as i64 == to) else { continue };
        let Some(loc) = ins.get(p).filter(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdi, ")).and_then(rip_target) else { continue };
        if ins.get(p + 1).is_none_or(|x| x.mnemonic != "call") { continue; }
        let next = &ins[k + 3..(k + 11).min(ins.len())];
        let Some((ptr, _, at)) = next.iter().filter_map(load).find(|l| l.1 == win && l.2 == len - 8) else { continue };
        if next.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{ptr} + {n}*8 - 8]"))) { out.push((at, loc)); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::each_change_refused;

    #[test]
    fn the_label() {
        // the table is at 0x105
        let lines = ["mov rbx, rdi", "movzx eax, sil", "lea rcx, [rip + 0x7000]", "movzx r14d, byte ptr [rax + rcx]", "lea rcx, [rip + 0x100]",
            "mov r15, qword ptr [rcx + rax*8]", "mov rdi, rdx", "call 0x500", "mov qword ptr [rbx], r12", "mov qword ptr [rbx + 8], r13", "mov qword ptr [rbx + 0x10], r14", "mov rax, rbx", "ret "];
        each_change_refused(&lines, &[
            (0, "mov rbx, rsi"), (1, "movzx eax, dl"), (4, "lea rcx, [rip + 0x108]"), (5, "mov r15, qword ptr [rcx + rax*4]"), (6, "mov rdi, rsi"),
            (8, "nop "), (9, "nop "), (10, "nop "), (11, "nop "),
        ], |c| is_label(c, 0x105));
    }

    #[test]
    fn the_panels_text() {
        let lines = ["mov r14, rsi", "mov rbx, rdi", "call 0x400", "movzx esi, r12b", "lea rdi, [rsp + 8]", "call 0x500", "mov rsi, qword ptr [rsp + 0x10]",
            "mov rdx, qword ptr [rsp + 0x18]", "lea rdi, [rsp + 0x58]", "call 0x600", "lea rdi, [rsp + 8]", "call 0x700", "ret "];
        each_change_refused(&lines, &[
            (0, "nop "), (1, "nop "), (2, "mov ebp, edx"), (3, "nop "), (4, "mov rdi, rbx"), (5, "call 0x504"), (6, "mov rsi, qword ptr [rsp + 0x18]"), (7, "nop "),
            (9, "call 0x500"), (10, "lea rdi, [rsp + 0x20]"), (11, "nop "),
        ], |c| is_text(c, 0x500));
    }

    #[test]
    fn the_view_being_drawn() {
        // the Location is at 0x20a
        let lines = ["mov rcx, qword ptr [rbx + 0x2e40]", "test rcx, rcx", "je 0x9", "mov rsi, qword ptr [rbx + 0x2e38]", "mov qword ptr [rsp + 8], rdx", "nop ",
            "mov rax, qword ptr [rsi + rcx*8 - 8]", "call 0x500", "ret ", "lea rdi, [rip + 0x200]", "call 0x600"];
        each_change_refused(&lines, &[
            (0, "mov rcx, qword ptr [rbx + 0x2e48]"), (0, "mov ecx, dword ptr [rbx + 0x2e40]"), (1, "test rdx, rdx"), (2, "je 0x8"), (3, "mov rsi, qword ptr [rdi + 0x2e38]"),
            (3, "lea rsi, [rbx + 0x2e38]"), (6, "mov rax, qword ptr [rsi + rcx*8 - 0x10]"), (6, "mov eax, dword ptr [rsi + rcx*4 - 4]"), (9, "nop "), (10, "nop "),
        ], |c| last_or_panic(c) == [(0x2e38, 0x20a)]);
    }
}
