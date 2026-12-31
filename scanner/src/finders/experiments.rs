//! Phoenix's check of a yes-or-no experiment on Linux (runtime/core/experiments.cpp, for PictureInPicture): no Python
//! finder there, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//! experiment_eval_bool(ctx, definition, key, track) -> al. A definition is fixed data with its name (pointer, length)
//! at +0x10, the values at +0 and +8, the names at +0x20 and +0x28 and the default at +0x38. Of the functions that get
//! twenty or more definitions with a name like "2026-11-...", the one that reads those words, and each experiment the
//! runtime may force must be one of those it gets.
use super::util::*;
use crate::dis::Ins;
use std::collections::{BTreeMap, BTreeSet};

/// The runtime's list (core/experiment_override.h kOverrides).
const FORCED: &[&str] = &["2026-11-media-picture-in-picture"];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "experiment_eval_bool" { miss!("experiments has no {name}"); }
    // Every place that loads a definition's address into rsi, with the call it is for.
    let (targets, sites) = s.img.rip_index();
    let mut given: BTreeMap<u64, BTreeMap<u64, String>> = BTreeMap::new();
    let mut names: BTreeMap<u64, Option<String>> = BTreeMap::new();
    let (data, size) = s.img.rdata;
    let lo = targets.partition_point(|&t| t < data as i64);
    let hi = targets.partition_point(|&t| t < (data + size) as i64);
    for (&t, &site) in targets[lo..hi].iter().zip(&sites[lo..hi]) {
        let (t, site) = (t as u64, site as u64);
        if t % 8 != 0 || t + 0x40 > data + size { continue; }
        let Some(name) = names.entry(t).or_insert_with(|| experiment(s, t)).clone() else { continue };
        if let Some(f) = call_after(&s.disasm(site, site + 0x60)?) { given.entry(f).or_default().insert(t, name); }
    }
    let mut hits = BTreeSet::new();
    for (&f, defs) in &given {
        if defs.len() < 20 || s.lx_fn(f).is_none_or(|(b, e)| b != f || e - b > 0x200) { continue; }
        if is_eval(&s.lx_body(f, None)?) { hits.insert(f); }
    }
    let f = one(hits, "experiment_eval_bool")?;
    for want in FORCED {
        let used = given.values().any(|d| d.values().any(|n| n == want));
        if used && !given[&f].values().any(|n| n == want) { miss!("experiment_eval_bool: {want} is not read through {f:#x}"); }
    }
    Ok(f)
}

/// The name of the experiment whose definition is at `at`, if one is: a slice of text that starts like a month.
fn experiment(s: &Scan, at: u64) -> Option<String> {
    let (p, n) = (s.qword(at + 0x10), s.qword(at + 0x18));
    let (ro, size) = s.img.rodata;
    if !(10..=100).contains(&n) || p < ro || p + n > ro + size { return None; }
    let raw = s.img.read(p, n);
    let name = std::str::from_utf8(&raw).ok()?;
    rmatch(r"20\d\d-\d\d-[a-z0-9-]+$", name).map(|_| name.to_string())
}

/// The function called first within ten instructions of `lea rsi, [definition]` (`ins[0]`), rsi unchanged until then.
fn call_after(ins: &[Ins]) -> Option<u64> {
    if ins.first().is_none_or(|x| x.mnemonic != "lea" || !x.op_str.starts_with("rsi, ")) { return None; }
    for x in ins.iter().skip(1).take(10) {
        if x.mnemonic == "call" { return x.op_str.starts_with("0x").then(|| parse_int(&x.op_str)).flatten().map(|v| v as u64); }
        if x.mnemonic == "ret" || x.mnemonic == "jmp" || rmatch(r"(rsi|esi|si|sil)(,|$)", &x.op_str).is_some() && x.mnemonic != "cmp" && x.mnemonic != "test" { return None; }
    }
    None
}

fn is_eval(ins: &[Ins]) -> bool {
    let kept: BTreeSet<String> = ins.iter().take(8).filter_map(|x| rmatch(r"(rbx|rbp|r1[2-5]), rsi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string())).collect();
    let [def] = &kept.into_iter().collect::<Vec<_>>()[..] else { return false };
    let reads = |at: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{def}{at}]")));
    let default = ins.iter().any(|x| x.mnemonic == "movzx" && x.op_str.ends_with(&format!("byte ptr [{def} + 0x38]")))
        || ins.windows(2).any(|w| w[0].mnemonic == "add" && w[0].op_str == format!("{def}, 0x38") && w[1].mnemonic == "movzx" && w[1].op_str.ends_with(&format!("byte ptr [{def}]")));
    let track = ins.iter().any(|x| x.mnemonic == "test" && (x.op_str == "ecx, ecx" || x.op_str == "cl, cl"));
    default && track && ["", " + 8", " + 0x10", " + 0x18", " + 0x20", " + 0x28"].iter().all(|a| reads(a))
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

    const EVAL: [&str; 10] = ["mov rbx, rsi", "test ecx, ecx", "mov rsi, qword ptr [rbx + 0x10]", "mov rdx, qword ptr [rbx + 0x18]", "mov rdi, qword ptr [rbx + 0x20]",
                              "mov rsi, qword ptr [rbx + 0x28]", "add rbx, 0x38", "movzx eax, byte ptr [rbx]", "mov rsi, qword ptr [rbx + 8]", "mov rax, qword ptr [rbx]"];

    #[test]
    fn the_check_reads_every_word_of_a_definition() {
        assert!(is_eval(&code(&EVAL)));
        for (i, other) in [(0, "mov rbx, rdi"), (1, "test eax, eax"), (4, "nop"), (6, "add rbx, 0x40"), (9, "mov rax, qword ptr [rcx]")] {
            let mut f = EVAL;
            f[i] = other;
            assert!(!is_eval(&code(&f)), "{other}");
        }
    }

    #[test]
    fn a_definition_must_reach_the_call() {
        assert_eq!(call_after(&code(&["lea rsi, [rip + 0x10]", "mov rdi, rbx", "xor ecx, ecx", "call 0x100"])), Some(0x100));
        assert_eq!(call_after(&code(&["lea rsi, [rip + 0x10]", "mov rsi, rbx", "call 0x100"])), None);
        assert_eq!(call_after(&code(&["lea rdi, [rip + 0x10]", "call 0x100"])), None);
    }
}
