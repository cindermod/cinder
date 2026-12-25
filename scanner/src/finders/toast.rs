//! toast_show (core/toast.cpp): Phoenix's own toasts, for Vencord's Toasts.show / showToast. Only
//! cinder-scan looks for it on Linux (LINUX_RUST_ONLY).
//!
//! `toast_show(&Target {u64 tag, a, b}, App*, SmolStr* text, u8 kind)`, the same arguments as on
//! Windows and macOS, in rdi, rsi, rdx, ecx. It moves the text to its stack, makes the toast there
//! with Toast::new(out, &text), writes the kind at toast+0x7b and calls show(target, app, &toast).
//! Anchors:
//!   - Toast::new: a leaf of at most 0x40 bytes that moves the text to out+0x48 and sets
//!     `[out + 0x78] = 0xffff` (u32) and then `[out] = -2`;
//!   - toast_show: its one caller of at most 0x80 bytes with that shape. The other callers that
//!     write a kind there take more arguments (the wrapper that makes a window's target itself, the
//!     one given a &str) or make a further call (the one given a String).
use super::util::{one, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

/// `mov dword ptr [rdi + 0x78], 0xffff; mov qword ptr [rdi], -2`
const TOAST_NEW: &str = r"\xc7\x47\x78\xff\xff\x00\x00\x48\xc7\x07\xfe\xff\xff\xff";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "toast_show" => toast_show(s),
        _ => Err(Miss::Error(format!("toast has no {name}"))),
    }
}

/// The low byte of a 32-bit register's name ("ebx" -> "bl", "ebp" -> "bpl", "r12d" -> "r12b").
pub(super) fn low_byte(r32: &str) -> Option<String> {
    Some(match r32 {
        "eax" | "ebx" | "ecx" | "edx" => format!("{}l", &r32[1..2]),
        "ebp" | "esi" | "edi" => format!("{}l", &r32[1..3]),
        _ => format!("{}b", r32.strip_prefix('r').and_then(|r| r.strip_suffix('d')).map(|n| format!("r{n}"))?),
    })
}

/// Whether `ins` is toast_show around `new` (Toast::new).
fn is_toast_show(ins: &[Ins], new: u64) -> bool {
    let calls: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call").collect();
    let [make, show] = calls[..] else { return false };
    if ins[make].op_str != format!("{new:#x}") { return false; }
    // the callee-saved register that keeps an argument before the first call
    let kept = |pat: &str| ins[..make].iter().find_map(|x| {
        if x.mnemonic != "mov" { return None; }
        rmatch(pat, &x.op_str).map(|c| c[1].to_string())
    });
    let (Some(target), Some(app), Some(kind)) =
        (kept(r"^(r\w+), rdi$"), kept(r"^(r\w+), rsi$"), kept(r"^(e\w+|r\w+d), ecx$").and_then(|r| low_byte(&r))) else { return false };
    // the whole text SmolStr (0x18 bytes) taken from the third argument
    let has = |r: std::ops::Range<usize>, m: &str, ops: &str| ins[r].iter().any(|x| x.mnemonic == m && x.op_str == ops);
    let text = ins[..make].iter().any(|x| x.op_str.ends_with(", qword ptr [rdx + 0x10]"))
        && has(0..make, "movups", "xmm0, xmmword ptr [rdx]");
    // Toast::new's out, then the kind into it, then show(target, app, out)
    let Some(toast) = ins[..make].iter().rev().find_map(|x| {
        if x.mnemonic != "mov" { return None; }
        rmatch(r"^rdi, (r\w+)$", &x.op_str).map(|c| c[1].to_string())
    }) else { return false };
    text && has(make..show, "mov", &format!("byte ptr [{toast} + 0x7b], {kind}"))
        && has(make..show, "mov", &format!("rdi, {target}"))
        && has(make..show, "mov", &format!("rsi, {app}"))
        && has(make..show, "mov", &format!("rdx, {toast}"))
}

fn toast_show(s: &Scan) -> R<u64> {
    let news = s.lx_scan(TOAST_NEW, Some(0x40), None);
    if news.is_empty() { return Err(Miss::Error("Toast::new not found".into())); }
    let mut hits = BTreeSet::new();
    for &new in news.keys() {
        let callers: BTreeSet<(u64, u64)> = s.lx_callers(new).into_iter().filter_map(|c| s.lx_fn(c)).collect();
        for (b, e) in callers {
            if e - b <= 0x80 && is_toast_show(&s.disasm(b, e)?, new) { hits.insert(b); }
        }
    }
    one(hits, "toast_show")
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEW: u64 = 0x12911d24;
    /// 2.0.101989's toast_show.
    const SHOW: &str = "push r15; push r14; push r12; push rbx; sub rsp, 0x98; mov ebx, ecx; mov r14, rsi; mov r15, rdi; \
        mov rax, qword ptr [rdx + 0x10]; mov rsi, rsp; mov qword ptr [rsi + 0x10], rax; movups xmm0, xmmword ptr [rdx]; \
        movaps xmmword ptr [rsi], xmm0; lea r12, [rsp + 0x18]; mov rdi, r12; call 0x12911d24; mov byte ptr [r12 + 0x7b], bl; \
        mov rdi, r15; mov rsi, r14; mov rdx, r12; call 0x13ef0000; add rsp, 0x98; pop rbx; pop r12; pop r14; pop r15; ret ";

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn takes_toast_show_and_not_its_neighbours() {
        assert!(is_toast_show(&ins(SHOW), NEW));
        let not = |from: &str, to: &str| {
            assert!(SHOW.contains(from), "{from}");
            assert!(!is_toast_show(&ins(&SHOW.replacen(from, to, 1)), NEW), "{from} -> {to}");
        };
        not("mov ebx, ecx", "mov ebx, r8d");                       // the kind is the fifth argument (a wrapper)
        not("+ 0x7b], bl", "+ 0x7b], bpl");                        // another byte stored
        not("+ 0x7b], bl", "+ 0x7a], bl");                         // at another offset
        not("[rdx + 0x10]; mov rsi", "[rcx + 0x10]; mov rsi");     // the text is the fourth argument
        not("mov rdi, r15; mov rsi", "mov rdi, r12; mov rsi");     // the target is not passed on
        not("call 0x12911d24", "call 0x12911d25");                 // another constructor
        not("call 0x13ef0000", "call 0x13ef0000; call 0x13f08b3a");   // one call more (given a String)
        not("; call 0x13ef0000", "");
    }

    #[test]
    fn low_bytes_of_registers() {
        for (r, b) in [("ebx", "bl"), ("ebp", "bpl"), ("r12d", "r12b"), ("r8d", "r8b"), ("esi", "sil")] {
            assert_eq!(low_byte(r).as_deref(), Some(b));
        }
        assert_eq!(low_byte("rbx"), None);
    }
}
