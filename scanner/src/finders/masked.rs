//! Pasting a link over selected text on Linux (runtime/plugins/noMaskedUrlPaste): no Python finder there,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - masked_link_paste: `masked(out, selection, len, pasted, len) -> Option<String>`, the only function that
//!     formats "[{}]({})". It parses the pasted text, then the selection, with one function, answers None by
//!     writing -1 to out's first word, and returns out.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "masked_link_paste" { miss!("masked has no {name}"); }
    paste(s)
}

/// The pieces of format!("[{}]({})"): a literal's length and its bytes, 0xc0 for an argument, 0 at the end.
const MASKED: &[u8] = b"\x01[\xc0\x02](\xc0\x01)\x00";

fn paste(s: &Scan) -> R<u64> {
    let (at, text) = (s.img.rodata.0, s.img.rodata_bytes());
    let mut hits = BTreeSet::new();
    for p in memchr::memmem::find_iter(text, MASKED) {
        for site in s.refs(at + p as u64) {
            let Some((b, _)) = s.lx_fn(site) else { continue };
            if is_paste(&s.lx_body(b, Some(0x200))?) { hits.insert(b); }
        }
    }
    one(hits, "masked_link_paste (formats \"[{}]({})\")")
}

/// The direct call `ins` is, if it is one.
fn target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

fn is_paste(ins: &[Ins]) -> bool {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let moves = |a: &str| head.iter().any(|x| x.mnemonic == "mov" && x.op_str == a);
    // Its five arguments, taken before the first call: out kept, the pasted text on its way to the parser.
    if !(moves("rbx, rdi") && moves("rdi, rcx") && moves("rsi, r8")) { return false; }
    // One parser for both texts, each answer compared with None.
    let parsed: Vec<u64> = ins.windows(2)
        .filter(|w| w[1].mnemonic == "cmp" && rmatch(r"qword ptr \[rsp( \+ (0x[0-9a-f]+|\d))?\], -1$", &w[1].op_str).is_some())
        .filter_map(|w| target(&w[0])).collect();
    parsed.len() == 2 && parsed[0] == parsed[1]
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == "qword ptr [rbx], 0xffffffffffffffff")
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == "rax, rbx")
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

    const PASTE: [&str; 11] = ["mov rbx, rdi", "mov rdi, rcx", "mov rsi, r8", "call 0x100", "call 0x200", "cmp qword ptr [rsp + 0x38], -1",
                               "call 0x200", "cmp qword ptr [rsp + 8], -1", "mov qword ptr [rbx], 0xffffffffffffffff", "mov rax, rbx", "ret"];

    #[test]
    fn the_paste_hook_answers_none_with_minus_one() {
        assert!(is_paste(&code(&PASTE)));
        for (i, other) in [(1, "mov rdi, rsi"), (6, "call 0x300"), (7, "cmp qword ptr [rsp + 8], 0"), (8, "mov qword ptr [rbx], 0"), (9, "mov rax, rcx")] {
            let mut f = PASTE;
            f[i] = other;
            assert!(!is_paste(&code(&f)), "{other}");
        }
    }
}
