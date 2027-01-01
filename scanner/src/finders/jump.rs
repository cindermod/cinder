//! What a jump to a message asks first, on Linux (runtime/plugins/noUnblockToJump): no Python finder there,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//! jump_rejection_for_message: `for_message(out, store, message) -> out`, found among the functions that
//! discord-desktop-chat's nav/pins.rs calls. It writes a reason (blocked, ignored, a likely spammer, whose flag
//! 0x100000 it tests) or allowed: 0x8000000000000000 in out's first word, the reasons beside it that word + 1
//! and + 2. The runtime writes that same word.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "jump_rejection_for_message" { miss!("jump has no {name}"); }
    let mut seen = BTreeSet::new();
    let mut hits = BTreeSet::new();
    for f in s.crate_location_funcs("discord-desktop-chat", "nav/pins.rs") {
        for t in s.lx_direct(&s.lx_body(f, None)?) {
            if !seen.insert(t) || s.lx_fn(t).is_none_or(|(b, e)| b != t || e - b > 0x800) { continue; }
            if is_rejection(&s.lx_body(t, None)?) { hits.insert(t); }
        }
    }
    one(hits, name)
}

const TAG: &str = "0x8000000000000000";

fn is_rejection(ins: &[Ins]) -> bool {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let Some(out) = head.iter().find_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string())) else { return false };
    let mov = |x: &Ins, op: &str| x.mnemonic == "mov" && x.op_str == op;
    let store = format!("qword ptr [{out}], rax");
    // The three words it answers with: the tag as it is, and the next two.
    let (mut plain, mut one, mut two) = (0, 0, 0);
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "movabs" || x.op_str != format!("rax, {TAG}") { continue; }
        let Some(a) = ins.get(k + 1) else { continue };
        if mov(a, &store) { plain += 1; continue; }
        if !ins.get(k + 2).is_some_and(|b| mov(b, &store)) { continue; }
        match (a.mnemonic.as_str(), a.op_str.as_str()) {
            ("inc", "rax") => one += 1,
            ("or", "rax, 2") => two += 1,
            _ => {}
        }
    }
    (plain, one, two) == (1, 1, 1)
        && ins.iter().any(|x| x.mnemonic == "and" && x.op_str.ends_with(", 0x100000"))
        && ins.iter().any(|x| mov(x, &format!("rax, {out}")))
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

    const CHECK: [&str; 12] = ["mov rbx, rdi", "call 0x100", "movabs rax, 0x8000000000000000", "inc rax", "mov qword ptr [rbx], rax",
                               "movabs rax, 0x8000000000000000", "or rax, 2", "mov qword ptr [rbx], rax", "and r12d, 0x100000",
                               "movabs rax, 0x8000000000000000", "mov qword ptr [rbx], rax", "mov rax, rbx"];

    #[test]
    fn allowed_is_the_plain_tag() {
        assert!(is_rejection(&code(&CHECK)));
        // another tag, another reason, another flag, or an answer that is not out
        for (i, other) in [(9, "movabs rax, 0x8000000000000001"), (3, "dec rax"), (6, "or rax, 4"), (8, "and r12d, 0x80000"), (11, "mov rax, rcx"),
                           (10, "mov qword ptr [rcx], rax")] {
            let mut f = CHECK;
            f[i] = other;
            assert!(!is_rejection(&code(&f)), "{other}");
        }
    }
}
