//! Asset overrides: the lookup of Phoenix's embedded files (runtime/core/asset_overrides.cpp). cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - asset_embedded_get(out, bundle, path, path_len) -> out: every bundle (lottie/, mana/, rive/, ...) is a table of
//!     names, sorted, and compressed files; the lookup leaves the file in out as a Vec<u8> {cap, ptr, len} (or
//!     borrowed bytes, cap -1), or -2 in out[0] when the bundle has no such path. Found from the bundle that has
//!     mana/status-online.svg: the call its descriptor is given to in rsi.
use super::util::{one, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

const NAME: &str = "mana/status-online.svg";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "asset_embedded_get" => asset_embedded_get(s),
        _ => Err(Miss::Error(format!("assets has no {name}"))),
    }
}

/// The descriptors of the bundles that have `NAME`: {names, count, entries, count, ...}, where names is a sorted table of
/// {ptr, len, index}.
fn bundles(s: &Scan) -> Vec<u64> {
    let entry = |at: u64| -> Option<Vec<u8>> {
        let (p, n, i) = (s.qword(at), s.qword(at + 8), s.qword(at + 16));
        if p == 0 || !(1..512).contains(&n) || i > 1 << 20 { return None; }
        let t = s.img.read(p, n);
        (t.len() == n as usize && t.iter().all(|c| c.is_ascii_graphic() || *c == b' ')).then(|| t.to_vec())
    };
    let mut out = Vec::new();
    for text in s.strings(NAME) {
        for at in s.qword_hits(text) {
            if s.qword(at + 8) != NAME.len() as u64 { continue; }
            let (mut start, mut end) = (at, at);
            while start >= 24 && entry(start - 24).is_some() { start -= 24; }
            while entry(end).is_some() { end += 24; }
            let names: Vec<_> = (start..end).step_by(24).filter_map(entry).collect();
            if !names.windows(2).all(|w| w[0] < w[1]) { continue; }
            for d in s.qword_hits(start) {
                if s.qword(d + 8) == names.len() as u64 && s.qword(d + 24) == names.len() as u64 { out.push(d); }
            }
        }
    }
    out
}

fn asset_embedded_get(s: &Scan) -> R<u64> {
    let found = bundles(s);
    if found.is_empty() { miss!("asset_embedded_get: no bundle has {NAME}"); }
    let mut hits = BTreeSet::new();
    for d in found {
        for site in s.refs(d) {
            let Some((_, e)) = s.lx_fn(site) else { continue };
            hits.extend(called_with(&s.disasm(site, e.min(site + 0x30))?, d));
        }
    }
    let mut good = Vec::new();
    for f in hits {
        if s.lx_fn(f).map(|x| x.0) == Some(f) && looks_up(&s.lx_body(f, None)?) { good.push(f); }
    }
    one(good, "asset_embedded_get: the bundle lookup")
}

/// The function called with `d`, whose address the first instruction puts in rsi.
fn called_with(ins: &[Ins], d: u64) -> Option<u64> {
    let first = ins.first()?;
    if first.mnemonic != "lea" || !first.op_str.starts_with("rsi, ") || rip_target(first) != Some(d) { return None; }
    for x in &ins[1..ins.len().min(8)] {
        if x.mnemonic == "call" || x.mnemonic == "jmp" { return super::util::parse_int(x.op_str.strip_prefix("0x").map(|_| x.op_str.as_str())?).map(|v| v as u64); }
        if x.mnemonic.starts_with('j') || rmatch(r"(rsi|esi)(,|$)", &x.op_str).is_some() { return None; }
    }
    None
}

/// get(out, bundle, path, len): keeps rdi and rsi, reads the bundle's entries (+0x10), leaves a whole Vec or -2 in out.
fn looks_up(ins: &[Ins]) -> bool {
    let kept = |reg: &str| ins.iter().take(24).find_map(|x| {
        if x.mnemonic != "mov" { return None; }
        rmatch(&format!(r"(r\w+), {reg}$"), &x.op_str).map(|m| m[1].to_string())
    });
    let (Some(out), Some(bundle)) = (kept("rdi"), kept("rsi")) else { return false };
    let mov = |op: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with(op));
    let entries = ins.iter().take(24).any(|x| x.mnemonic == "mov"
        && (x.op_str.ends_with("qword ptr [rsi + 0x10]") || x.op_str.ends_with(&format!("qword ptr [{bundle} + 0x10]"))));
    entries && mov(&format!("qword ptr [{out}], 0xfffffffffffffffe"))
        && mov(&format!("qword ptr [{out}], r")) && mov(&format!("qword ptr [{out} + 8], r")) && mov(&format!("qword ptr [{out} + 0x10], r"))
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rax, {out}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(k, t)| {
            let (m, o) = t.split_once(' ').unwrap_or((t, ""));
            Ins { address: k as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    const GET: &str = "push rbx; mov r12, rsi; mov rbx, rdi; mov r14, qword ptr [rsi + 0x10]; call 0x1; mov qword ptr [rbx + 0x10], rax; \
        mov qword ptr [rbx], rax; mov qword ptr [rbx + 8], rax; mov qword ptr [rbx], 0xfffffffffffffffe; mov rax, rbx; ret";

    #[test]
    fn the_lookup_leaves_a_whole_file_or_none() {
        assert!(looks_up(&ins(GET)));
        for (from, to) in [("0xfffffffffffffffe", "0"), ("[rbx + 8], rax", "[r12 + 8], rax"), ("[rsi + 0x10]", "[rsi + 0x20]"), ("mov rbx, rdi", "mov rbx, rcx")] {
            assert!(!looks_up(&ins(&GET.replacen(from, to, 1))), "{to}");
        }
    }

    #[test]
    fn only_the_call_the_bundle_goes_to_counts() {
        // `lea rsi, [rip + 0x10]` at 0, 1 byte long here: 0x11
        assert_eq!(called_with(&ins("lea rsi, [rip + 0x10]; mov rdi, rbx; call 0x500"), 0x11), Some(0x500));
        assert_eq!(called_with(&ins("lea rsi, [rip + 0x10]; mov rdi, rbx; jmp 0x500"), 0x11), Some(0x500));
        for bad in ["lea rdx, [rip + 0x10]; call 0x500", "lea rsi, [rip + 0x10]; mov rsi, rax; call 0x500", "lea rsi, [rip + 0x10]; je 0x5; call 0x500"] {
            assert_eq!(called_with(&ins(bad), 0x11), None, "{bad}");
        }
    }
}
