//! What a call is given, read from the instructions before it, and what a function takes (System V).
use super::util::{parse_int, rmatch, tre};
use crate::dis::Ins;
use std::collections::BTreeSet;

/// The value the last `mov`/`lea` before `ins[k]` puts into `reg`, as written; None when something else
/// writes it (a call, for a register that a callee may change), or nothing does in the `back` instructions
/// before.
pub fn put<'a>(ins: &'a [Ins], k: usize, reg: &str, back: usize) -> Option<&'a str> {
    let kept = matches!(reg, "rbx" | "rbp" | "r12" | "r13" | "r14" | "r15");
    let x = ins[k.saturating_sub(back)..k].iter().rev()
        .find(|x| x.mnemonic == "call" && !kept || x.op_str.split(", ").next() == Some(reg) && !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push"))?;
    (x.mnemonic == "mov" || x.mnemonic == "lea").then(|| x.op_str[reg.len()..].trim_start_matches(", "))
}

/// N of `qword ptr [rsp + N]`, a value kept in the frame.
pub fn slot(v: &str) -> Option<i64> { v.strip_prefix("qword ptr ").and_then(address) }

/// N of `[rsp + N]`, an address in the frame (what `lea` takes).
pub fn address(v: &str) -> Option<i64> { rmatch(r"\[rsp \+ (0x[0-9a-f]+|\d+)\]$", v).and_then(|m| parse_int(&m[1])) }

/// What a call goes to, directly or through the GOT; None for one through a register or a vtable.
pub fn target(x: &Ins) -> Option<u64> { (x.mnemonic == "call" && x.op_str.starts_with("0x")).then(|| parse_int(&x.op_str).map(|v| v as u64))? }

/// The registers (sorted by name) and the number of words on the stack that a function takes.
pub struct Args { pub regs: Vec<String>, pub stack: usize }

const ARGS: [&str; 6] = ["rdi", "rsi", "rdx", "rcx", "r8", "r9"];

fn wide(r: &str) -> String {
    match r {
        "edi" | "di" | "dil" => "rdi", "esi" | "si" | "sil" => "rsi", "edx" | "dx" | "dl" => "rdx", "ecx" | "cx" | "cl" => "rcx",
        "r8d" | "r8w" | "r8b" => "r8", "r9d" | "r9w" | "r9b" => "r9", _ => r,
    }.to_string()
}

/// Which arguments a function with a fixed frame takes: the registers (xmm ones too) it reads before its
/// first call without having written them, and the words above its return address it reads anywhere.
pub fn args(ins: &[Ins]) -> Args {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").map_or(ins.len(), |k| k + 1)];
    let (mut frame, mut written, mut read) = (8, BTreeSet::new(), BTreeSet::new());
    for x in head {
        match x.mnemonic.as_str() {
            "push" => { frame += 8; continue; }
            "sub" if x.op_str.starts_with("rsp, ") => { frame += parse_int(&x.op_str[5..]).unwrap_or(0); continue; }
            _ => {}
        }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let stores = dst.contains('[');
        let reads_dst = stores || !(x.mnemonic.starts_with("mov") || x.mnemonic == "lea" || (x.mnemonic.starts_with("xor") && dst == src));
        let named = |t: &str| tre(r"\b[a-z]\w*\b").find_iter(t).map(|m| wide(m.as_str())).collect::<Vec<_>>();
        for r in named(src).into_iter().chain(if reads_dst { named(dst) } else { vec![] }) {
            if (ARGS.contains(&r.as_str()) || rmatch(r"xmm\d+$", &r).is_some()) && !written.contains(&r) && !(x.mnemonic.starts_with("xor") && dst == src) { read.insert(r); }
        }
        if !stores { written.insert(wide(dst)); }
    }
    let (mut words, mut pushed) = (BTreeSet::new(), false);   // (a push before a call moves rsp until the add after it)
    for x in &ins[head.len()..] {
        match x.mnemonic.as_str() {
            "push" => pushed = true,
            "add" | "sub" if x.op_str.starts_with("rsp, ") => pushed = x.mnemonic == "sub",
            _ if pushed => {}
            _ => {
                let Some(at) = rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])) else { continue };
                if at >= frame && at < frame + 0x80 { words.insert((at - frame) / 8); }
            }
        }
    }
    Args { regs: read.into_iter().collect(), stack: words.last().map_or(0, |&w| w as usize + 1) }
}

/// Instructions for a finder's tests, one a line, at addresses 0, 1, 2, ...
#[cfg(test)]
pub fn code(lines: &[&str]) -> Vec<Ins> {
    lines.iter().enumerate().map(|(i, l)| {
        let (m, o) = if let Some(o) = l.strip_prefix("lock inc ") { ("lock inc", o) } else { l.split_once(' ').unwrap_or((l, "")) };
        Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_register_holds_what_was_put_there_last() {
        let ins = code(&["mov rbx, qword ptr [rsp + 0x28]", "lea rsi, [rsp + 0x40]", "cmp rsi, rax", "call 0x1000", "mov rdi, rbx", "add rdx, 8", "call 0x2000"]);
        assert_eq!(put(&ins, 6, "rdi", 10), Some("rbx"));
        assert_eq!(put(&ins, 6, "rbx", 10).and_then(slot), Some(0x28));   // kept over a call
        assert_eq!(put(&ins, 6, "rsi", 10), None);                        // not kept
        assert_eq!(put(&ins, 3, "rsi", 10).and_then(address), Some(0x40));
        assert_eq!(put(&ins, 6, "rdx", 10), None);                        // computed
        assert_eq!(put(&ins, 6, "rbx", 3), None);                         // too far back
        assert_eq!((slot("[rsp + 0x40]"), address("qword ptr [rsp + 0x40]"), address("[rsp + rax + 0x40]")), (None, None, None));
        assert_eq!(ins.iter().filter_map(target).collect::<Vec<_>>(), [0x1000, 0x2000]);
        assert_eq!(target(&code(&["call qword ptr [rax + 0x18]"])[0]), None);
    }

    #[test]
    fn arguments_are_what_a_function_reads_before_it_writes_it() {
        let f = ["push rbp", "sub rsp, 0x100", "mov qword ptr [rsp + 0x20], r9", "mov r15, rsi", "mov r14, rdi", "mov rax, qword ptr [rdi + 0xd8]",
                 "xor edx, edx", "mov rdx, r8", "call 0x1000", "mov rax, qword ptr [rsp + 0x110]", "push qword ptr [rsp + 0x118]", "mov rax, qword ptr [rsp + 0x120]"];
        let a = args(&code(&f));
        assert_eq!((a.regs.join(" "), a.stack), ("r8 r9 rdi rsi".into(), 1));
        assert_eq!(args(&code(&["movss dword ptr [rsp + 8], xmm1", "call 0x1000"])).regs, ["xmm1"]);
        assert_eq!(args(&code(&["movups xmm0, xmmword ptr [rsi]", "call 0x1000"])).regs, ["rsi"]);   // (a size is no register)
    }
}
