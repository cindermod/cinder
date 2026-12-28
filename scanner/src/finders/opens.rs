//! What a plugin can open in Phoenix on Linux. cinder-scan only (patcher/cinder_symbols.py
//! LINUX_RUST_ONLY). Checked on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - deep_link_open (runtime/ui/navigate.cpp): `open(url, len, app)`, what the OS's discord://
//!     links go through. A small wrapper around the link dispatcher, `dispatch(&window, url, len,
//!     from inside: bool, app)`, the one function that says "deep link: nothing in the app". The
//!     dispatcher has other wrappers (they pass `true`, or take the url elsewhere); this one is
//!     what the launch handler ("a background launch: the app stays") calls for each url it was
//!     started with. That call goes through a register loaded from the GOT.
use super::util::{one, parse_int, rip_target, rmatch, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeSet, HashMap};

pub fn symbol(s: &Scan, _name: &str) -> R<u64> { deep_link_open(s) }

/// A register's 64-bit name ("ecx" and "rcx" -> "rcx", "r8d" -> "r8"); None for anything else.
fn wide(r: &str) -> Option<String> {
    match r {
        "eax" | "ebx" | "ecx" | "edx" | "esi" | "edi" | "ebp" | "esp" => Some(format!("r{}", &r[1..])),
        "rax" | "rbx" | "rcx" | "rdx" | "rsi" | "rdi" | "rbp" | "rsp" => Some(r.to_string()),
        _ => rmatch(r"^(r(?:8|9|1[0-5]))d?$", r).map(|m| m[1].to_string()),
    }
}

/// What the registers hold as straight-line code runs, in terms of what they held at the start:
/// "rdi" is the first argument, "[rcx]" the qword behind the fourth, "0x2" a number. A register
/// written in a way not followed here holds "?".
struct Regs(HashMap<String, String>);

impl Regs {
    fn new() -> Regs { Regs(HashMap::new()) }

    fn get(&self, r: &str) -> String { self.0.get(r).cloned().unwrap_or_else(|| r.to_string()) }

    fn is(&self, r: &str, v: &str) -> bool { self.get(r) == v }

    fn set(&mut self, r: &str, v: String) { self.0.insert(r.to_string(), v); }

    /// Runs one instruction. A call leaves the registers its callee may change unknown.
    fn run(&mut self, x: &Ins) {
        if x.mnemonic == "call" {
            for r in ["rax", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11"] { self.set(r, "?".into()); }
            return;
        }
        if x.mnemonic.starts_with("rep") {
            for r in ["rcx", "rsi", "rdi"] { self.set(r, "?".into()); }
            return;
        }
        if matches!(&x.mnemonic[..], "push" | "cmp" | "test" | "jmp") || x.mnemonic.starts_with('j') { return; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let Some(dst) = wide(dst) else { return };
        let v = match &x.mnemonic[..] {
            "mov" => if let Some(r) = wide(src) {
                self.get(&r)
            } else if let Some(n) = parse_int(src) {
                format!("{n:#x}")
            } else if let Some(m) = rmatch(r"^qword ptr \[(\w+)(?: \+ (\w+))?\]$", src) {
                let off = m.get(2).map_or("".into(), |o| format!(" + {:#x}", parse_int(o.as_str()).unwrap_or(-1)));
                format!("[{}{off}]", self.get(&m[1]))
            } else { "?".into() },
            "xor" if wide(src).as_ref() == Some(&dst) => "0x0".into(),
            _ => "?".into(),
        };
        self.set(&dst, v);
    }
}

fn call_target(x: &Ins) -> Option<u64> {
    (x.mnemonic == "call" && x.op_str.starts_with("0x")).then(|| parse_int(&x.op_str).map(|v| v as u64)).flatten()
}

fn functions(s: &Scan, sites: Vec<u64>) -> BTreeSet<(u64, u64)> { sites.into_iter().filter_map(|c| s.lx_fn(c)).collect() }

/// Whether `ins` calls the dispatcher with (_, its rdi, its rsi, false, its rdx).
fn passes_link(ins: &[Ins], dispatcher: u64) -> bool {
    let mut r = Regs::new();
    for x in ins {
        if call_target(x) == Some(dispatcher) {
            return r.is("rsi", "rdi") && r.is("rdx", "rsi") && r.is("rcx", "0x0") && r.is("r8", "rdx");
        }
        r.run(x);
    }
    false
}

/// The slots of pointers `ins` loads into a register it then calls with a url from memory and
/// another register: `mov F, [slot]; mov rdi, [url]; mov rsi, [url len]; mov rdx, app; call F`.
fn calls_per_url(ins: &[Ins]) -> BTreeSet<u64> {
    let mut out = BTreeSet::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "call" || wide(&x.op_str).is_none() { continue; }
        let from = ins[..k].iter().rposition(|y| y.mnemonic == "call").map_or(0, |i| i + 1);
        let arg = |r: &str| ins[from..k].iter().rev().find(|y| y.op_str.starts_with(&format!("{r}, "))).map(|y| (&y.mnemonic[..], &y.op_str[r.len() + 2..]));
        let memory = |r: &str| arg(r).is_some_and(|(m, o)| m == "mov" && o.starts_with("qword ptr [") && !o.contains("rip"));
        if !memory("rdi") || !memory("rsi") || !arg("rdx").is_some_and(|(m, o)| m == "mov" && wide(o).is_some()) { continue; }
        let load = ins[..k].iter().rev().find(|y| y.op_str.starts_with(&format!("{}, ", x.op_str)));
        if let Some(l) = load.filter(|l| l.mnemonic == "mov" && l.op_str.contains("[rip")) { out.extend(rip_target(l)); }
    }
    out
}

fn deep_link_open(s: &Scan) -> R<u64> {
    let dispatcher = one(s.string_funcs("deep link: nothing in the app"), "the deep link dispatcher")?;
    let launch = one(s.string_funcs("a background launch: the app stays"), "the launch handler")?;
    let body = s.lx_body(launch, None)?;
    let mut opened: BTreeSet<u64> = calls_per_url(&body).into_iter().map(|slot| s.qword(slot)).collect();
    opened.extend(s.lx_direct(&body));
    let mut hits = BTreeSet::new();
    for (b, e) in functions(s, s.lx_callers(dispatcher)) {
        if e - b <= 0x200 && opened.contains(&b) && passes_link(&s.disasm(b, e)?, dispatcher) { hits.insert(b); }
    }
    if hits.is_empty() { miss!("deep_link_open: the launch handler {launch:#x} calls no wrapper of the dispatcher {dispatcher:#x}"); }
    one(hits, "deep_link_open")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + 8 * i as u64, size: 7, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// `text` with `from` changed to `to`, once.
    fn changed(text: &str, from: &str, to: &str) -> Vec<Ins> {
        assert!(text.contains(from), "{from}");
        ins(&text.replacen(from, to, 1))
    }

    /// 2.0.101989's deep_link_open.
    const LINK: &str = "push r15; push r14; push r12; push rbx; sub rsp, 0x78; mov rbx, rdx; mov r14, rsi; mov r15, rdi; \
        lea r12, [rsp + 8]; mov rdi, r12; mov rsi, rdx; call 0x11de9b67; cmp dword ptr [r12], 2; je 0x11de828c; \
        mov rax, qword ptr [rsp + 0x38]; lea rdi, [rsp + 0x40]; mov qword ptr [rdi + 0x30], rax; movaps xmmword ptr [rdi], xmm0; \
        mov rsi, r15; mov rdx, r14; xor ecx, ecx; mov r8, rbx; call 0x11deba24; lea rdi, [rsp + 0x40]; call 0x11b5bf2a; ret ";

    #[test]
    fn takes_the_wrapper_that_passes_its_own_url() {
        assert!(passes_link(&ins(LINK), 0x11deba24));
        let not = |from: &str, to: &str| assert!(!passes_link(&changed(LINK, from, to), 0x11deba24), "{from} -> {to}");
        not("xor ecx, ecx", "mov ecx, 1");                          // the wrapper for links followed inside the client
        not("mov rsi, r15", "mov rsi, qword ptr [r15 + 8]");        // a String, not a pointer
        not("mov rdx, r14", "mov rdx, rbx");
        not("mov r8, rbx", "mov r8, r12");                          // not its App
        not("mov rbx, rdx", "mov rbx, rcx");                        // the App is another argument
        not("call 0x11deba24", "call 0x11deba25");
    }

    #[test]
    fn finds_what_the_launch_handler_calls_per_url() {
        let l = "call 0x5000; mov r13, qword ptr [rip + 0x9abeb44]; mov rdi, qword ptr [r12 + r14 + 8]; \
            mov rsi, qword ptr [r12 + r14 + 0x10]; mov rdx, rbx; call r13; add r14, 0x18 ";
        let slot = 0x1008 + 7 + 0x9abeb44;
        assert_eq!(calls_per_url(&ins(l)), BTreeSet::from([slot]));
        for (from, to) in [("mov rdi, qword ptr [r12 + r14 + 8]", "mov rdi, rbp"), ("mov rdx, rbx", "mov rdx, qword ptr [rbx]"),
                           ("call r13", "call r12"), ("mov rdx, rbx; ", "mov rdx, rbx; call 0x6000; ")] {
            assert!(calls_per_url(&changed(l, from, to)).is_empty(), "{from} -> {to}");
        }
    }

    #[test]
    fn follows_registers() {
        let mut r = Regs::new();
        for x in ins("mov r15, qword ptr [rcx]; mov rbx, rsi; mov ecx, 0xd; mov rdi, r15; lea rsi, [rsp + 8] ") { r.run(&x); }
        for (reg, v) in [("r15", "[rcx]"), ("rbx", "rsi"), ("rcx", "0xd"), ("rdi", "[rcx]"), ("rsi", "?"), ("rdx", "rdx")] { assert!(r.is(reg, v), "{reg}"); }
        r.run(&ins("call 0x10 ")[0]);
        assert!(r.is("rdx", "?") && r.is("rbx", "rsi"));
    }
}
