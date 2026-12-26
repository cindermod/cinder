//! rust_panic_cleanup (platform/linux/win32.cpp): how Phoenix's own std ends a panic it caught. Only cinder-scan looks for
//! it (LINUX_RUST_ONLY).
//!
//! `std::panicking::catch_unwind::cleanup(exception: *mut u8) -> Box<dyn Any + Send>`: rdi, and the box in rax:rdx. It
//! takes the message out of the exception and counts the thread's panic down again. Thousands of catch_unwinds call it.
//! Chain:
//!   - "fatal runtime error: Rust cannot catch foreign exceptions" -> the one function with it;
//!   - its one caller, __rust_panic_cleanup: compares the exception's class with "MOZ\0RUST" and the pointer behind the
//!     header (+0x20) with an address of its own;
//!   - that one's caller which gives the exception on as it came, takes one off the process's count and the thread's, clears
//!     the thread's "in the hook" flag and gives the box back in rax:rdx. The other callers return it through a pointer.
use super::util::{one, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "rust_panic_cleanup" => cleanup(s),
        _ => Err(Miss::Error(format!("panics has no {name}"))),
    }
}

/// Whether `ins` is __rust_panic_cleanup: the class at [rdi], the canary at [rdi + 0x20], the box at +0x28 and +0x30.
fn is_take(ins: &[Ins]) -> bool {
    let has = |m: &str, p: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(p, &x.op_str).is_some());
    has("movabs", r"r\w+, 0x54535552005a4f4d$") && has("cmp", r"qword ptr \[rdi\], r\w+$") && has("cmp", r"qword ptr \[rdi \+ 0x20\], r\w+$")
        && has("mov", r"r\w+, qword ptr \[rdi \+ 0x28\]$") && has("mov", r"r\w+, qword ptr \[rdi \+ 0x30\]$")
}

/// Whether `ins` is catch_unwind's cleanup around `take`.
fn is_cleanup(ins: &[Ins], take: u64) -> bool {
    let calls: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call").collect();
    let [call] = calls[..] else { return false };
    if ins[call].op_str != format!("{take:#x}") { return false; }
    // the exception goes on as it came: nothing but the frame is set up before
    if !ins[..call].iter().all(|x| x.mnemonic == "push" || x.mnemonic == "sub" || (x.mnemonic == "mov" && x.op_str == "rbp, rsp")) { return false; }
    let after = &ins[call + 1..];
    // the box, kept over the counting and given back
    let kept = |from: &str| after.iter().find_map(|x| {
        if x.mnemonic != "mov" { return None; }
        rmatch(&format!(r"^(r\w+), {from}$"), &x.op_str).map(|m| m[1].to_string())
    });
    let (Some(data), Some(vtable)) = (kept("rax"), kept("rdx")) else { return false };
    let at = |m: &str, p: &str| after.iter().position(|x| x.mnemonic == m && rmatch(p, &x.op_str).is_some());
    let steps = [
        at("lock dec", r"^qword ptr \[r\w+\]$"),                  // GLOBAL_PANIC_COUNT
        at("mov", r"^r\w+, qword ptr fs:\[0\]$"),
        at("dec", r"^qword ptr \[r\w+ - 0x[0-9a-f]+\]$"),         // LOCAL_PANIC_COUNT.0
        at("mov", r"^byte ptr \[r\w+ - 0x[0-9a-f]+\], 0$"),       // LOCAL_PANIC_COUNT.1
        at("mov", &format!("^rax, {data}$")),
    ];
    steps.iter().all(|x| x.is_some()) && steps.is_sorted() && at("mov", &format!("^rdx, {vtable}$")).is_some()
        && after.last().is_some_and(|x| x.mnemonic == "ret")
}

fn cleanup(s: &Scan) -> R<u64> {
    let foreign = one(s.funcs_referencing("fatal runtime error: Rust cannot catch foreign exceptions")?.into_iter().map(|f| f.0),
                      "std's refusal of foreign exceptions")?;
    let callers = |f: u64| -> BTreeSet<(u64, u64)> { s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).collect() };
    let mut takes = BTreeSet::new();
    for (b, e) in callers(foreign) {
        if e - b <= 0x80 && is_take(&s.disasm(b, e)?) { takes.insert(b); }
    }
    let take = one(takes, "__rust_panic_cleanup")?;
    let mut hits = BTreeSet::new();
    for (b, e) in callers(take) {
        if e - b <= 0x80 && is_cleanup(&s.disasm(b, e)?, take) { hits.insert(b); }
    }
    one(hits, "rust_panic_cleanup")
}

#[cfg(test)]
mod tests {
    use super::*;

    const TAKE: u64 = 0x1aaf5cb0;
    /// 2.0.101989's cleanup.
    const CLEANUP: &str = "push rbp; mov rbp, rsp; push r14; push rbx; call 0x1aaf5cb0; mov rbx, rax; mov r14, rdx; \
        mov rax, qword ptr [rip + 0xa69dd4]; lock_dec qword ptr [rax]; mov rax, qword ptr fs:[0]; dec qword ptr [rax - 0x38]; \
        mov byte ptr [rax - 0x30], 0; mov rax, rbx; mov rdx, r14; pop rbx; pop r14; pop rbp; ret ";

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + i as u64, size: 1, mnemonic: m.replace('_', " "), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn takes_the_cleanup_and_not_its_neighbours() {
        assert!(is_cleanup(&ins(CLEANUP), TAKE));
        let not = |from: &str, to: &str| {
            assert!(CLEANUP.contains(from), "{from}");
            assert!(!is_cleanup(&ins(&CLEANUP.replacen(from, to, 1)), TAKE), "{from} -> {to}");
        };
        not("push rbx; call", "push rbx; mov rbx, rdi; mov rdi, rsi; call");   // the one that returns through a pointer
        not("call 0x1aaf5cb0", "call 0x1aaf5cb1");
        not("call 0x1aaf5cb0", "call 0x1aaf5cb0; call 0x1000");
        not("lock_dec qword ptr [rax]; ", "");                     // the process's count is not touched
        not("dec qword ptr [rax - 0x38]; ", "");                   // the thread's isn't
        not("mov rdx, r14; ", "");                                 // no box in rax:rdx
        not("mov rax, rbx; ", "");
    }

    #[test]
    fn takes_rusts_own_check_of_the_exception() {
        const T: &str = "movabs rax, 0x54535552005a4f4d; cmp qword ptr [rdi], rax; jne 0x10; lea rax, [rip - 0x13c2406c]; \
            cmp qword ptr [rdi + 0x20], rax; jne 0x20; mov rbx, qword ptr [rdi + 0x28]; mov r14, qword ptr [rdi + 0x30]; ret ";
        assert!(is_take(&ins(T)));
        assert!(!is_take(&ins(&T.replace("5a4f4d", "5a4f4e"))));
        assert!(!is_take(&ins(&T.replace("rdi + 0x20", "rdi + 0x18"))));
    }
}
