//! gpui's `AnyElement::new::<Deferred>(out, deferred: {child AnyElement 0x20, priority usize})`, for a
//! layer (zIndex) on plugin elements (ui/native_page.cpp, add_layered). Only cinder-scan looks for it on
//! Linux (LINUX_RUST_ONLY); phxpatch.sym_ui_deferred_into_any is Windows' finder. The drawing methods of
//! a Deferred name its type when they panic; the element vtable holds jumps to them; the two into_any
//! functions store that vtable, and the arena one falls back to the boxed one.
use super::util::{one, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

const WHAT: &str = "ui_deferred_into_any";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != WHAT { return Err(Miss::Error(format!("deferred has no {name}"))); }
    let mut vtables = BTreeSet::new();
    for (f, _) in s.funcs_referencing("gpui::elements::deferred::Deferred")? {
        let jumps = s.rel32_sites(0xE9, f).into_iter().filter(|&j| s.lx_fn(j).is_some_and(|t| t.0 == j));
        for entry in jumps.chain([f]) {
            for at in s.qword_hits(entry) {
                // {drop, size, align, methods...}; an element is at least the 0x28 bytes moved in
                vtables.extend((3..10).map(|k| at - k * 8)
                    .filter(|&v| (0x28..=0x400).contains(&s.qword(v + 8)) && s.qword(v + 16) == 8));
            }
        }
    }
    let mut hits = Vec::new();
    for site in vtables.iter().flat_map(|&v| s.refs(v)) {
        let Some((b, e)) = s.lx_fn(site) else { continue };
        if e - b > 0x300 { continue; }
        let ins = s.disasm(b, e)?;
        if makes_any(&ins, &|x| rip_target(x).is_some_and(|t| vtables.contains(&t))) { hits.push((b, s.lx_direct(&ins))); }
    }
    let arena = hits.iter().filter(|h| hits.iter().any(|o| o.0 != h.0 && h.1.contains(&o.0) && !o.1.contains(&h.0)));
    let f = one(arena.map(|h| h.0), WHAT)?;
    // The runtime writes the priority at +0x20: Phoenix's own callers must do so.
    for site in s.lx_callers(f) {
        let Some((b, e)) = s.lx_fn(site) else { continue };
        let ins = s.disasm(b, e)?;
        if ins.iter().position(|x| x.address == site).is_some_and(|k| gives_priority(&ins[..k])) { return Ok(f); }
    }
    miss!("{WHAT}: no caller gives a priority at +0x20")
}

/// Copies 0x28 bytes from its second argument and stores the vtable at out + 0x10.
fn makes_any(ins: &[Ins], vtable: &dyn Fn(&Ins) -> bool) -> bool {
    let kept = ins.iter().take(12).filter(|x| x.mnemonic == "mov").find_map(|x| x.op_str.strip_suffix(", rsi"));
    let Some(arg) = kept else { return false };
    let copies = ["mmword ptr [R]", "mmword ptr [R + 0x10]", "qword ptr [R + 0x20]"].iter()
        .all(|m| { let m = m.replace('R', arg); ins.iter().any(|x| x.op_str.ends_with(&m)) });
    copies && ins.windows(2).any(|w| w[0].mnemonic == "lea" && vtable(&w[0]) && w[1].mnemonic == "mov"
        && w[0].op_str.split(',').next().is_some_and(|r| rmatch(&format!(r"qword ptr \[r\w+ \+ 0x10\], {r}$"), &w[1].op_str).is_some()))
}

/// The code before a call passes [rsp + N] and put a number at [rsp + N + 0x20], with no call between.
fn gives_priority(before: &[Ins]) -> bool {
    let from = before.iter().rposition(|x| x.mnemonic == "call").map_or(0, |k| k + 1);
    let near = &before[from..];
    let arg = near.iter().rev().filter(|x| x.mnemonic == "lea")
        .find_map(|x| rmatch(r"rsi, \[rsp \+ (0x[0-9a-f]+|\d+)\]$", &x.op_str)
            .and_then(|m| super::util::parse_int(m.get(1).unwrap().as_str())));
    let Some(n) = arg else { return false };
    let slot = format!("qword ptr [rsp + {:#x}], ", n + 0x20);
    near.iter().any(|x| x.mnemonic == "mov" && x.op_str.strip_prefix(&slot).is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::finders::util::asm;

    // 2.0.102170's, cut to what matters

    const ANY: &str = "mov r14, rsi; mov rbx, rdi; mov rax, qword ptr [r14 + 0x20]; movups xmm0, xmmword ptr [r14]; \
        movups xmm1, xmmword ptr [r14 + 0x10]; lea rax, [rip + 0x100]; mov qword ptr [rbx + 0x10], rax; ret ";

    #[test]
    fn an_into_any_copies_the_element_and_stores_its_vtable() {
        let good = |t: &str| makes_any(&asm(t), &|x| rip_target(x).is_some());
        assert!(good(ANY));
        assert!(!makes_any(&asm(ANY), &|_| false), "another vtable");
        for (a, b) in [("[r14 + 0x20]", "[r14 + 0x28]"), ("[rbx + 0x10], rax", "[rbx + 0x18], rax"), ("[rbx + 0x10], rax", "[rbx + 0x10], rcx"), ("r14, rsi", "r14, rdx")] {
            assert!(!good(&ANY.replace(a, b)), "{a}");
        }
    }

    #[test]
    fn a_caller_gives_the_priority_after_the_child() {
        let call = "call 0x5000; mov qword ptr [rsp + 0xe0], 0x7f; lea rdi, [rsp + 0x30]; lea rsi, [rsp + 0xc0]";
        assert!(gives_priority(&asm(call)));
        assert!(!gives_priority(&asm(&call.replace("0xe0", "0xd8"))));
        assert!(!gives_priority(&asm(&call.replace("0x7f", "rax"))));
        assert!(!gives_priority(&asm("mov qword ptr [rsp + 0xe0], 0x7f; call 0x5000; lea rsi, [rsp + 0xc0]")));
    }
}
