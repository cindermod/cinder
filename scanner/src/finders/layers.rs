//! gpui's `deferred(element)`, for zIndex on plugins' elements (runtime/ui/native_page.cpp
//! add_layered): drawn after the rest of the window, over what would clip or cover it. cinder-scan
//! only (patcher/cinder_symbols.py LINUX_RUST_ONLY); patcher/phxpatch.py's sym_ui_deferred_into_any
//! is the same search on Windows. Checked on 2.0.101686, 2.0.101989 and 2.0.102204.
//!
//!   - ui_deferred_into_any: `AnyElement::new::<Deferred>(out, &Deferred)`, 0x28 bytes moved in: the
//!     child AnyElement {0x20}, the priority at +0x20. elements/deferred.rs panics in two small
//!     functions; what calls them are Deferred's methods. Its table in dyn ElementObject has them
//!     from slot 3 on (after drop, size, align), each behind a thunk of one jmp. Two small functions
//!     store that table in an AnyElement: this one (gpui's arena), and the one it falls back to when
//!     there is no arena, which it calls.
use super::util::{one, rmatch, Miss, Scan, LX_GPUI, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "ui_deferred_into_any" => ui_deferred_into_any(s),
        _ => Err(Miss::Error(format!("layers has no {name}"))),
    }
}

/// Whether `ins` copies the 0x28 bytes at its rsi and stores the table that `lea` (its index) loads
/// at +0x10 of an AnyElement.
fn moves_deferred(ins: &[Ins], lea: usize) -> bool {
    let Some(from) = ins[..lea].iter().find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"^(r\w+), rsi$", &x.op_str).map(|m| m[1].to_string())).flatten()) else { return false };
    let reads = |m: &str, o: String| ins.iter().any(|x| x.mnemonic == m && x.op_str.ends_with(&o));
    let table = ins[lea].op_str.split(',').next().unwrap_or("");
    reads("movups", format!(", xmmword ptr [{from}]")) && reads("movups", format!(", xmmword ptr [{from} + 0x10]"))
        && reads("mov", format!(", qword ptr [{from} + 0x20]"))
        && ins[lea].mnemonic == "lea"
        && ins[lea + 1..(lea + 3).min(ins.len())].iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"^qword ptr \[\w+ \+ 0x10\], {table}$"), &x.op_str).is_some())
}

/// Whether this deferred.rs function takes the child out of a Deferred and reads its priority:
/// `mov rax, [rdi]; mov [rdi], 0` ... `[rdi + 0x20]`.
fn takes_child(ins: &[Ins]) -> bool {
    let has = |o: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(o));
    has(", qword ptr [rdi]") && has(", qword ptr [rdi + 0x20]") && ins.iter().any(|x| x.op_str == "qword ptr [rdi], 0")
}

fn ui_deferred_into_any(s: &Scan) -> R<u64> {
    let here = s.location_funcs_any(&format!("{LX_GPUI}elements/deferred.rs"));
    let mut child = 0;
    let mut methods = BTreeSet::new();
    for &f in &here {
        if !takes_child(&s.lx_body(f, None)?) { continue; }
        child += 1;
        methods.extend(s.call_sites(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|c| c.0));
    }
    if child != 1 { miss!("ui_deferred_into_any: {child} functions of deferred.rs take the child, not 1"); }
    // The tables that hold those methods, or the thunks to them.
    let mut tables = BTreeSet::new();
    for &m in &methods {
        for entry in s.rel32_sites(0xE9, m).into_iter().chain([m]) {
            for at in s.qword_hits(entry) {
                for table in (3..10).map(|k| at.wrapping_sub(8 * k)) {
                    let (size, align) = (s.qword(table + 8), s.qword(table + 16));
                    if (0x28..=0x400).contains(&size) && matches!(align, 8 | 16) { tables.insert(table); }
                }
            }
        }
    }
    let mut makers = BTreeSet::new();
    for table in tables {
        for site in s.refs(table) {
            let Some((b, e)) = s.lx_fn(site) else { continue };
            if e - b > 0x300 { continue; }
            let ins = s.disasm(b, e)?;
            if ins.iter().position(|x| x.address == site).is_some_and(|k| moves_deferred(&ins, k)) { makers.insert((table, b)); }
        }
    }
    // The one that falls back to the other, both of one table.
    let mut hits = BTreeSet::new();
    for &(table, f) in &makers {
        let calls = s.lx_direct(&s.lx_body(f, None)?);
        if makers.iter().any(|&(t, g)| t == table && g != f && calls.contains(&g)) { hits.insert(f); }
    }
    one(hits, "ui_deferred_into_any")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.101989's, without the arena's own work.
    const INTO: &str = "mov r14, rsi; mov rbx, rdi; call 0x16705d00; mov rax, qword ptr [r14 + 0x20]; mov qword ptr [rsp + 0x68], rax; \
        movups xmm0, xmmword ptr [r14]; movups xmm1, xmmword ptr [r14 + 0x10]; mov qword ptr [rbx], rax; mov qword ptr [rbx + 8], rcx; \
        lea rax, [rip + 0x5e46415]; mov qword ptr [rbx + 0x10], rax; mov qword ptr [rbx + 0x18], 0; ret ";

    #[test]
    fn takes_what_moves_a_deferred() {
        let lea = |i: &[Ins]| i.iter().position(|x| x.mnemonic == "lea").unwrap();
        let of = |t: &str| { let i = ins(t); let k = lea(&i); moves_deferred(&i, k) };
        assert!(of(INTO));
        for (from, to) in [("[r14 + 0x20]", "[r14 + 0x30]"),           // a larger element
                           ("xmm1, xmmword ptr [r14 + 0x10]", "xmm1, xmmword ptr [rbx + 0x10]"),
                           ("[rbx + 0x10], rax", "[rbx + 0x18], rax"), // not where an AnyElement keeps its table
                           ("mov r14, rsi", "mov r14, rdx")] {
            assert!(INTO.contains(from), "{from}");
            assert!(!of(&INTO.replacen(from, to, 1)), "{from} -> {to}");
        }
    }

    #[test]
    fn takes_the_function_that_takes_the_child() {
        let f = "mov rax, qword ptr [rdi]; mov qword ptr [rdi], 0; test rax, rax; movups xmm2, xmmword ptr [rdi + 8]; mov rdx, qword ptr [rdi + 0x20]; call 0x166c1fb0 ";
        assert!(takes_child(&ins(f)));
        // 2.0.101989's other one lays the child out: it neither takes it nor looks at the priority.
        assert!(!takes_child(&ins("mov rax, qword ptr [rdi]; test rax, rax; mov rax, qword ptr [rdi + 8]; mov r9, qword ptr [rdi + 0x10]; mov rdi, rax ")));
        assert!(!takes_child(&ins(&f.replace("+ 0x20]", "+ 0x28]"))));
    }
}
