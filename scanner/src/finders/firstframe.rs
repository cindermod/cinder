//! What Phoenix's first frames ask for: the connecting screen's tip (core/loading_quotes.cpp) and its embedded
//! icons and animations (core/asset_overrides.cpp). cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY);
//! phxpatch.py's finders of the same names read the Windows code. Checked on 2.0.101989 and 2.0.102170.
//!
//!   - loading_tip_text(out, index) -> out: the one function that refers to LOADING_LINE_1, called by the connecting
//!     screen's render (LOADING_DID_YOU_KNOW) and nothing else. It compares the index with a constant first, and
//!     writes `out = {u64 tag, SmolStr text}`, tag 0 for plain text. The runtime writes that itself.
//!   - asset_embedded_get(out, bundle, path, length) -> out: every bundle is a sorted table of names {pointer, length,
//!     index} behind a descriptor {table, count, files, count, ..}. The lookup is what the descriptor of the bundle with
//!     mana/status-online.svg is handed to: it writes a Vec {capacity, pointer, length}, or -2 for a name the bundle
//!     hasn't got.
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "loading_tip_text" => loading_tip_text(s),
        "asset_embedded_get" => asset_embedded_get(s),
        _ => Err(Miss::Error(format!("firstframe has no {name}"))),
    }
}

fn loading_tip_text(s: &Scan) -> R<u64> {
    let tip = one(s.string_funcs("LOADING_LINE_1"), "loading_tip_text")?;
    let screen = one(s.string_funcs("LOADING_DID_YOU_KNOW"), "loading_tip_text: the connecting screen")?;
    let from: BTreeSet<u64> = s.lx_callers(tip).into_iter().map(|c| s.lx_fn(c).map_or(0, |f| f.0)).collect();
    if from != BTreeSet::from([screen]) { miss!("loading_tip_text: not called by the connecting screen alone"); }
    let (b, e) = s.func_of(tip)?;
    if !writes_tips(&s.disasm(b, e)?) { miss!("loading_tip_text: it does not write a tip as {{tag, SmolStr}}"); }
    Ok(tip)
}

/// The register that keeps an argument: `mov kept, arg` before the first jump or call.
fn kept(ins: &[Ins], arg: &str) -> Option<String> {
    ins.iter().take_while(|x| !x.mnemonic.starts_with('j') && x.mnemonic != "call").filter(|x| x.mnemonic == "mov")
        .find_map(|x| x.op_str.strip_suffix(&format!(", {arg}")).map(str::to_string)).filter(|r| rmatch(r"r\w+$", r).is_some())
}

/// Whether the index is checked against a constant at the start, and two or more cases end with
/// `mov [out + 0x18], hi; movups xmm0, [text]; movups [out + 8], xmm0; mov [out], 0`.
fn writes_tips(ins: &[Ins]) -> bool {
    let Some(out) = kept(ins, "rdi") else { return false };
    let head = &ins[..ins.iter().position(|x| x.mnemonic.starts_with('j')).unwrap_or(0)];
    let max = head.iter().find(|x| x.mnemonic == "cmp").and_then(|x| x.op_str.strip_prefix("rsi, ")).and_then(parse_int);
    if !max.is_some_and(|n| (8..0x80).contains(&n)) { return false; }
    // `xor r, r` before the shared end: a register that holds the 0
    let zero = |r: &str| r == "0" || ins.iter().any(|x| x.mnemonic == "xor" && rmatch(&format!("({0}|{0}d|e{1}), ({0}|{0}d|e{1})$", r, r.trim_start_matches('r')), &x.op_str).is_some());
    ins.windows(4).filter(|w| {
        let store = w[3].op_str.strip_prefix(&format!("qword ptr [{out}], "));
        w[2].op_str == format!("xmmword ptr [{out} + 8], xmm0") && w[1].op_str.starts_with("xmm0, xmmword ptr [")
            && w[0].op_str == format!("qword ptr [{out} + 0x18], rax") && store.is_some_and(zero)
    }).count() >= 2
}

const ICON: &str = "mana/status-online.svg";

/// The descriptors of the bundles that hold an icon.
fn bundles(s: &Scan) -> R<BTreeSet<u64>> {
    let name = |at: u64| {
        let (p, n, i) = (s.qword(at), s.qword(at + 8), s.qword(at + 16));
        if p == 0 || n == 0 || n >= 512 || i > 1 << 20 { return None; }
        let t = s.img.read(p, n);
        (t.len() == n as usize && t.iter().all(|c| c.is_ascii_graphic() || *c == b' ')).then_some(t)
    };
    let mut out = BTreeSet::new();
    for text in s.strings(ICON) {
        for at in s.qword_hits(text) {
            if s.qword(at + 8) != ICON.len() as u64 { continue; }
            let (mut a, mut b) = (at, at + 24);
            let mut names = vec![name(at)];
            // sorted, so a neighbouring table ends this one
            while let Some(n) = name(a - 24).filter(|n| Some(n) < names[0].as_ref()) { names.insert(0, Some(n)); a -= 24; }
            while let Some(n) = name(b).filter(|n| Some(n) > names.last().unwrap().as_ref()) { names.push(Some(n)); b += 24; }
            let count = (b - a) / 24;
            out.extend(s.qword_hits(a).into_iter().filter(|&d| s.qword(d + 8) == count && s.qword(d + 24) == count));
        }
    }
    Ok(out)
}

fn asset_embedded_get(s: &Scan) -> R<u64> {
    let bundles = bundles(s)?;
    if bundles.is_empty() { miss!("asset_embedded_get: no bundle holds {ICON}"); }
    let mut hits = BTreeSet::new();
    for site in bundles.iter().flat_map(|&d| s.refs(d)) {
        let Some((_, e)) = s.lx_fn(site) else { continue };
        let ins = s.disasm(site, e.min(site + 0x30))?;
        if !ins.first().is_some_and(|x| x.mnemonic == "lea" && x.op_str.starts_with("rsi, ") && rip_target(x).is_some()) { continue; }
        // called, or left to (`jmp`) by a function that only names the bundle
        let Some(x) = ins[1..].iter().find(|x| x.mnemonic == "call" || x.mnemonic.starts_with('j')) else { continue };
        if let Some(f) = Some(x).filter(|x| matches!(x.mnemonic.as_str(), "call" | "jmp")).and_then(|x| parse_int(&x.op_str)) { hits.insert(f as u64); }
    }
    let mut good = BTreeSet::new();
    for f in hits {
        if let Some((b, e)) = s.lx_fn(f).filter(|r| r.0 == f) {
            if looks_up(&s.disasm(b, e.min(b + 0x800))?) { good.insert(f); }
        }
    }
    one(good, "asset_embedded_get: the bundle lookup")
}

/// Whether it reads the bundle's files (+0x10) and count (+0x18), and stores a Vec or -2 through its first argument.
fn looks_up(ins: &[Ins]) -> bool {
    let Some(out) = kept(ins, "rdi") else { return false };
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
    let reads = |o: &str| head.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [rsi + {o}]")));
    let stores = |at: &str, what: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with(&format!("qword ptr [{out}{at}], {what}")));
    reads("0x10") && reads("0x18") && stores("", "0xfffffffffffffffe") && stores("", "r") && stores(" + 8", "r") && stores(" + 0x10", "r")
}

#[cfg(test)]
mod tests {
    use super::super::message::tests::code;
    use super::*;

    fn without(l: &[&str], gone: usize) -> Vec<Ins> {
        code(&l.iter().enumerate().filter(|(i, _)| *i != gone).map(|(_, l)| *l).collect::<Vec<_>>())
    }

    const TIP: [&str; 16] = [
        "push rbx", "mov rbx, rdi", "cmp rsi, 0x39", "ja 0x20", "jmp rcx", "xor r15d, r15d", "call 0x99",
        "mov qword ptr [rbx + 0x18], rax", "movups xmm0, xmmword ptr [rsp + 0x30]", "movups xmmword ptr [rbx + 8], xmm0", "mov qword ptr [rbx], r15",
        "call 0x99", "mov qword ptr [rbx + 0x18], rax", "movups xmm0, xmmword ptr [rsp + 0x30]", "movups xmmword ptr [rbx + 8], xmm0", "mov qword ptr [rbx], 0",
    ];

    #[test]
    fn a_tip_is_a_tag_and_a_text() {
        assert!(writes_tips(&code(&TIP)));
        for gone in [1, 2, 5, 7, 9, 10, 12, 14, 15] { assert!(!writes_tips(&without(&TIP, gone)), "without {}", TIP[gone]); }
        let few: Vec<&str> = TIP.iter().map(|l| if *l == "cmp rsi, 0x39" { "cmp rsi, 3" } else { l }).collect();
        assert!(!writes_tips(&code(&few)));
    }

    const GET: [&str; 11] = [
        "push rbx", "mov r12, rsi", "mov rbx, rdi", "mov r14, qword ptr [rsi + 0x10]", "mov r15, qword ptr [rsi + 0x18]", "call 0x99",
        "mov qword ptr [rbx + 0x10], rax", "mov qword ptr [rbx], rax", "mov qword ptr [rbx + 8], rax", "mov qword ptr [rbx], 0xfffffffffffffffe", "ret",
    ];

    #[test]
    fn a_lookup_gives_a_vec_or_nothing() {
        assert!(looks_up(&code(&GET)));
        for gone in [2, 3, 4, 6, 7, 8, 9] { assert!(!looks_up(&without(&GET, gone)), "without {}", GET[gone]); }
    }
}
