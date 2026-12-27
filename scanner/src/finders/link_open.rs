//! link_open (runtime/platform/linux/link_hook.cpp): what Phoenix opens every link with that leaves the
//! app, for plugins' onOpenLink. Only cinder-scan looks for it (LINUX_RUST_ONLY).
//!
//! `link_open(&mut App, url, len, Instant {u64 seconds, u32 nanoseconds})`, no result: it asks a
//! function whether the link may go to the desktop, then has another open it on its own thread.
//! Both are named by what they log; link_open is the one function that calls the two.
use super::util::{one, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

const MAY_OPEN: &str = "refused to hand a link to the OS handler";
const OPEN: &str = "a link's opener thread didn't start and there is no fallback";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "link_open" => link_open(s),
        _ => Err(Miss::Error(format!("link_open has no {name}"))),
    }
}

fn link_open(s: &Scan) -> R<u64> {
    let named = |text: &str| one(s.funcs_referencing(text)?.into_iter().map(|f| f.0), &format!("the function logging \"{text}\""));
    let (may, open) = (named(MAY_OPEN)?, named(OPEN)?);
    let callers = |f: u64| -> BTreeSet<(u64, u64)> { s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).collect() };
    let mut hits = BTreeSet::new();
    for &(b, e) in callers(may).intersection(&callers(open)) {
        if e - b <= 0x200 && is_link_open(&s.disasm(b, e)?, may, open) { hits.insert(b); }
    }
    one(hits, "link_open")
}

/// Whether `ins` calls `may(url, len)` and, only if it says yes, `open(&mut result, app, url, len, ..)`
/// with its own first three arguments.
fn is_link_open(ins: &[Ins], may: u64, open: u64) -> bool {
    let calls: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call").collect();
    let [first, second, ..] = calls[..] else { return false };
    if ins[first].op_str != format!("{may:#x}") || ins[second].op_str != format!("{open:#x}") { return false; }
    let kept = |arg: &str| ins[..first].iter().filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).map(|m| m[1].to_string()));
    let (Some(app), Some(url), Some(len)) = (kept("rdi"), kept("rsi"), kept("rdx")) else { return false };
    let has = |r: std::ops::Range<usize>, ops: &str| ins[r].iter().any(|x| x.mnemonic == "mov" && x.op_str == ops);
    has(0..first, "rdi, rsi") && has(0..first, "rsi, rdx")
        && ins[first + 1].mnemonic == "test" && ins[first + 1].op_str == "al, al" && ins[first + 2].mnemonic == "je"
        && has(first..second, &format!("rsi, {app}")) && has(first..second, &format!("rdx, {url}")) && has(first..second, &format!("rcx, {len}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2.0.101989's link_open.
    const CODE: &str = "push r15; push r14; push r13; push r12; push rbx; sub rsp, 0x20; mov ebx, r8d; mov r14, rcx; mov r15, rdx; \
        mov r12, rsi; mov r13, rdi; mov rdi, rsi; mov rsi, rdx; call 0x1000; test al, al; je 0x1625bc9c; lea rdi, [rsp + 0x10]; \
        mov rsi, r13; mov rdx, r12; mov rcx, r15; mov r8, r14; mov r9d, ebx; call 0x2000; cmp byte ptr [rsp + 0x10], 0xfe; call 0x3000; ret ";

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn link_open_asks_first_and_passes_its_own_arguments() {
        assert!(is_link_open(&ins(CODE), 0x1000, 0x2000));
        for (from, to) in [
            ("test al, al; ", ""),                                 // opens it whatever the answer
            ("call 0x1000", "call 0x1001"),
            ("call 0x2000", "call 0x1000"),
            ("mov rdx, r12", "mov rdx, r15"),                      // another link
            ("mov r12, rsi", "mov r12, r9"),                       // the link is another argument
        ] {
            assert!(CODE.contains(from), "{from}");
            assert!(!is_link_open(&ins(&CODE.replacen(from, to, 1)), 0x1000, 0x2000), "{from} -> {to}");
        }
    }
}
