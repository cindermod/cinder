//! gpui's Window::paint_quad(window: rdi, &quad: rsi): paints one rectangle, with every background of Discord among them.
//! For pictures behind a page (ui/theme_pages.cpp). The quad begins with the kind of border; at +4 it has the background (kind,
//! then the colour at +8 or the gradient), at +0x4c the bounds (x, y, width, height), at +0x5c the corners, at +0x6c the
//! borders' widths and at +0x7c their colour.
//!
//! Two signs that don't depend on each other. What it does: it calls one of the few-times-used helpers that the painters of
//! pictures call too ("the atlas built no tile": paint_image), and begins with reading the bounds and the four borders from
//! its second argument. And what it is given: at least five callers build exactly such a quad on their stack (14 on
//! 2.0.102204, 13 on canary 2.0.102344). phxpatch.sym_paint_quad is the same for Windows.
use super::util::{one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

const READ: [i64; 6] = [0x4c, 0x54, 0x6c, 0x70, 0x74, 0x78];
const WRITTEN: [i64; 4] = [0, 0x4c, 0x5c, 0x6c];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "paint_quad" { return Err(Miss::Error(format!("quads has no {name}"))); }
    let pictures = s.string_funcs("the atlas built no tile");
    let mut helpers = BTreeSet::new();
    for &f in &pictures { helpers.extend(s.lx_direct(&s.lx_body(f, None)?)); }
    let mut near = BTreeSet::new();
    for h in helpers {
        let sites = s.lx_callers(h);
        if (8..=60).contains(&sites.len()) { near.extend(sites.into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0)); }
    }
    let mut hits = BTreeSet::new();
    for &f in near.difference(&pictures) {
        let Some((b, e)) = s.lx_fn(f) else { continue };
        if e - b < 0x800 || !reads_a_quad(&s.lx_body(f, Some(0x200))?) || reads_past_its_frame(&s.lx_body(f, None)?) { continue; }
        let mut given = 0;
        for site in s.lx_callers(f) {
            let Some((from, _)) = s.lx_fn(site) else { continue };
            let ins: Vec<Ins> = s.disasm(from, site)?.into_iter().filter(|x| x.address + 0x260 >= site).collect();
            given += hands_over_a_quad(&ins) as usize;
        }
        if given >= 5 { hits.insert(f); }
    }
    one(hits, "paint_quad")
}

/// Whether it reads the bounds and the borders from its second argument: rsi, or the register that keeps it.
fn reads_a_quad(ins: &[Ins]) -> bool {
    let mut kept = vec!["rsi".to_string()];
    kept.extend(ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"(r\w+), rsi$", &x.op_str).map(|m| m[1].to_string())));
    let read: BTreeSet<i64> = ins.iter().filter_map(|x| rmatch(r"\w+, \w+ ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &x.op_str))
        .filter(|m| kept.iter().any(|k| k == &m[1])).filter_map(|m| parse_int(&m[2])).collect();
    READ.iter().all(|o| read.contains(o))
}

/// Whether a function without a frame register (pushes, `sub rsp, N`) uses arguments on its caller's stack. True as well when
/// it begins in another way: then nobody knows.
fn reads_past_its_frame(ins: &[Ins]) -> bool {
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count();
    let frame = ins.get(pushes).filter(|x| x.mnemonic == "sub").and_then(|x| rmatch(r"rsp, (0x[0-9a-f]+)$", &x.op_str)).and_then(|m| parse_int(&m[1]));
    let Some(frame) = frame else { return true };
    if ins.iter().take(16).any(|x| matches!(x.mnemonic.as_str(), "mov" | "lea") && rmatch(r"rbp, (?:rsp$|\[rsp)", &x.op_str).is_some()) { return true; }
    let args = frame + 8 * pushes as i64 + 8;
    ins.iter().filter_map(|x| x.op_str.split_once("[rsp + ")).filter_map(|(_, r)| parse_int(r.split(|c| c == ']' || c == ' ').next().unwrap_or("")))
        .any(|at| at >= args)
}

/// Whether the caller, up to the call, builds the quad itself on its stack: `lea rsi, [it]`, and it wrote to the background's
/// kind, the bounds, the corners and the borders before.
fn hands_over_a_quad(ins: &[Ins]) -> bool {
    let place = |text: &str, before: &str| -> Option<(String, i64)> {
        let m = rmatch(&format!(r"{before}\[(rsp|rbp)(?: ([+-]) (0x[0-9a-f]+|\d+))?\](?:, .*)?$"), text)?;
        let n = m.get(3).and_then(|n| parse_int(n.as_str())).unwrap_or(0);
        Some((m[1].to_string(), if m.get(2).is_some_and(|x| x.as_str() == "-") { -n } else { n }))
    };
    let Some(last) = ins.iter().rev().take(14).find(|x| x.op_str.starts_with("rsi, ")) else { return false };
    let Some((reg, at)) = (last.mnemonic == "lea").then(|| place(&last.op_str, "rsi, ")).flatten() else { return false };
    let wrote: BTreeSet<i64> = ins.iter().filter(|x| x.op_str.contains("], ")).filter_map(|x| place(&x.op_str, r"\w+ ptr "))
        .filter(|p| p.0 == reg).map(|p| p.1 - at).collect();
    WRITTEN.iter().all(|o| wrote.contains(o))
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
    fn with(lines: &[&str], at: usize, line: &str) -> Vec<Ins> {
        let mut l = lines.to_vec();
        l[at] = line;
        code(&l)
    }

    const QUAD: [&str; 11] = ["push r14", "push rbx", "sub rsp, 0x2d8", "mov r14, rsi", "movsd xmm1, qword ptr [rsi + 0x4c]", "movsd xmm2, qword ptr [rsi + 0x54]",
                              "movss xmm3, dword ptr [r14 + 0x6c]", "movss xmm4, dword ptr [r14 + 0x70]", "movss xmm5, dword ptr [r14 + 0x74]",
                              "movss xmm6, dword ptr [r14 + 0x78]", "mov rax, qword ptr [rsp + 0x2e0]"];
    const CALLER: [&str; 6] = ["mov dword ptr [rsp + 0x20], 0", "movups xmmword ptr [rsp + 0x6c], xmm0", "movups xmmword ptr [rsp + 0x7c], xmm1",
                               "movaps xmmword ptr [rsp + 0x8c], xmm2", "mov rdi, rbx", "lea rsi, [rsp + 0x20]"];

    #[test]
    fn a_quad_is_read_with_its_borders() {
        assert!(reads_a_quad(&code(&QUAD)));
        assert!(!reads_a_quad(&code(&QUAD[..6])));                                             // bounds alone
        assert!(!reads_a_quad(&with(&QUAD, 9, "movss xmm6, dword ptr [r14 + 0x7c]")));         // another layout
        assert!(!reads_a_quad(&with(&QUAD, 3, "mov r14, rdi")));                               // from the window
    }

    #[test]
    fn it_has_no_arguments_on_the_stack() {
        assert!(!reads_past_its_frame(&code(&QUAD)));
        assert!(reads_past_its_frame(&with(&QUAD, 10, "mov rax, qword ptr [rsp + 0x2f0]")));   // the seventh argument
        assert!(reads_past_its_frame(&with(&QUAD, 3, "lea rbp, [rsp + 0x80]")));
        assert!(reads_past_its_frame(&code(&QUAD[3..])));
    }

    #[test]
    fn a_caller_builds_the_whole_quad() {
        assert!(hands_over_a_quad(&code(&CALLER)));
        assert!(!hands_over_a_quad(&with(&CALLER, 2, "nop")));                                 // no corners
        assert!(!hands_over_a_quad(&with(&CALLER, 0, "mov eax, dword ptr [rsp + 0x20]")));     // read, not written
        assert!(!hands_over_a_quad(&with(&CALLER, 5, "lea rsi, [rsp + 0x28]")));
        assert!(!hands_over_a_quad(&with(&CALLER, 5, "mov rsi, rax")));
    }
}
