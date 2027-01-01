//! What a plugin can open in Phoenix on Linux. cinder-scan only (patcher/cinder_symbols.py
//! LINUX_RUST_ONLY). Checked on 2.0.101686, 2.0.101989 and 2.0.102204.
//!
//!   - user_profile_open (runtime/ui/nav_menus.cpp): `open(&WeakEntity<Workspace>, &request, window,
//!     cx)`. It copies the request's 0x68 bytes and hands them, with the App at the start of its
//!     Context, to the function registered for it. The request is an enum; its kind 2 is a user's
//!     profile. One of its callers copies a request of any kind (a switch on the kind), and one
//!     function takes a request apart to open it (the same switch): what both do with kind 2 must be
//!     the fields Cinder fills in.
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::{BTreeSet, HashMap};

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "user_profile_open" => user_profile_open(s),
        _ => Err(Miss::Error(format!("opens has no {name}"))),
    }
}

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

fn functions(s: &Scan, sites: Vec<u64>) -> BTreeSet<(u64, u64)> { sites.into_iter().filter_map(|c| s.lx_fn(c)).collect() }

/// Offsets in Phoenix's request to open a user's profile (kind 2 of an enum of 0x68 bytes), what
/// runtime/ui/nav_menus.cpp's ProfileRequest is. patcher/phxpatch.py's _PROFILE_FIELDS has the same.
const HAS_GUILD: i64 = 8;
const GUILD: i64 = 0x10;
const HAS_CHANNEL: i64 = 0x18;
const CHANNEL: i64 = 0x20;
const FROM: i64 = 0x28;
const FROM_LEN: i64 = 0x30;
const USER: i64 = 0x38;
const FLAG: i64 = 0x40;

/// `mov ecx, 0xd; mov rdi, r; mov rsi, r; rep movsq`: 0x68 bytes copied.
const COPY_REQUEST: &str = r"\xb9\x0d\x00\x00\x00\x48\x89[\xc0-\xff]\x48\x89[\xc0-\xff]\xf3\x48\xa5";
/// `sub r, 2; mov r, 0xa; cmovae`: a request's kind as the number of its case.
const SWITCH: &str = r"\x48\x83[\xe8-\xef]\x02[\xb8-\xbf]\x0a\x00\x00\x00\x48\x0f\x43";

/// Whether `ins` hands (its rdi, a copy of the 0x68 bytes at its rsi, its rdx, the App its Context
/// rcx begins with) to a function pointer.
fn forwards_request(ins: &[Ins]) -> bool {
    let (mut r, mut copied) = (Regs::new(), false);
    for x in ins {
        if x.mnemonic == "rep movsq" { copied = r.is("rcx", "0xd") && r.is("rsi", "rsi"); }
        if x.mnemonic == "call" && copied && wide(&x.op_str).is_some() {
            return r.is("rdi", "rdi") && r.is("rdx", "rdx") && r.is("rcx", "[rcx]");
        }
        r.run(x);
    }
    false
}

/// Where a function that switches on a request's kind has its code for kind 2: (index of its
/// `sub r, 2`, the address its jump table gives for the first case).
fn kind_2(ins: &[Ins], table: impl Fn(u64) -> Option<i32>) -> Option<(usize, u64)> {
    for (i, x) in ins.iter().enumerate() {
        if x.mnemonic != "sub" || !x.op_str.ends_with(", 2") { continue; }
        let near = &ins[i + 1..(i + 12).min(ins.len())];
        if !near.iter().take(1).any(|y| y.mnemonic == "mov" && y.op_str.ends_with(", 0xa")) || !near.iter().take(2).any(|y| y.mnemonic == "cmovae") { continue; }
        for (k, y) in near.iter().enumerate() {
            let Some(m) = (y.mnemonic == "movsxd").then(|| rmatch(r"^\w+, dword ptr \[(\w+) \+ \w+\*4\]$", &y.op_str)).flatten() else { continue };
            let lea = near[..k].iter().rev().find(|z| z.mnemonic == "lea" && z.op_str.starts_with(&format!("{}, [rip", &m[1])));
            let Some(at) = lea.and_then(rip_target) else { continue };
            return Some((i, at.wrapping_add_signed(table(at)? as i64)));
        }
    }
    None
}

/// The code from address `at` on.
fn from_address(ins: &[Ins], at: u64) -> &[Ins] { &ins[ins.iter().position(|x| x.address == at).unwrap_or(ins.len())..] }

/// Whether kind 2's code (up to its jump) copies a user's profile request, field by field, from the
/// register `from`, and marks the copy as kind 2.
fn copies_profile(case: &[Ins], from: &str) -> bool {
    let (mut read, mut two) = (BTreeSet::new(), false);
    for x in case.iter().take(40).take_while(|x| x.mnemonic != "jmp") {
        if let Some(m) = rmatch(&format!(r"^\w+, (\w+) ptr \[{from} \+ (\w+)\]$"), &x.op_str) {
            if let Some(o) = parse_int(&m[2]) { read.insert((m[1].to_string(), o)); }
        }
        two |= x.mnemonic == "mov" && x.op_str == "qword ptr [rsp], 2";
    }
    let want = [("qword", HAS_GUILD), ("qword", GUILD), ("qword", HAS_CHANNEL), ("qword", CHANNEL), ("qword", USER), ("xmmword", FROM), ("byte", FLAG)];
    two && read == want.iter().map(|&(w, o)| (w.to_string(), o)).collect()
}

/// Whether kind 2's code hands a request that lies at rsp + `base` on as (app, user, server?, server,
/// channel?, channel, from, from len), after a look at the flag; on the flag's other way the same,
/// after an argument more (out). `at`: the code at an address.
fn reads_profile<'a>(case: &'a [Ins], base: i64, at: impl Fn(u64) -> &'a [Ins]) -> bool {
    let field = |o: i64| format!("[rsp + {:#x}]", base + o);
    let args = [USER, HAS_GUILD, GUILD, HAS_CHANNEL, CHANNEL, FROM, FROM_LEN];
    let mut r = Regs::new();
    let mut ways = 0;
    let Some(look) = case.iter().take(24).position(|x| x.mnemonic == "cmp" && x.op_str == format!("byte ptr {}, 0", field(FLAG))) else { return false };
    for x in &case[..look] { r.run(x); }
    let Some(jump) = case.get(look + 1).filter(|x| x.mnemonic == "je") else { return false };
    for (code, regs) in [(&case[look + 2..], &["rsi", "rdx", "rcx", "r8", "r9"][..]), (at(parse_int(&jump.op_str).unwrap_or(0) as u64), &["rdx", "rcx", "r8", "r9"][..])] {
        let mut r = Regs(r.0.clone());
        let mut pushed = Vec::new();
        for x in code.iter().take(24) {
            if x.mnemonic == "push" { pushed.push(wide(&x.op_str).map_or("?".into(), |p| r.get(&p))); }
            if x.mnemonic == "call" {
                let given = regs.iter().map(|g| r.get(g)).chain(pushed.iter().rev().cloned());
                ways += given.take(args.len()).eq(args.iter().map(|&a| field(a))) as i32;
                break;
            }
            r.run(x);
        }
    }
    ways == 2
}

fn user_profile_open(s: &Scan) -> R<u64> {
    let table = |at: u64| s.img.bytes(at, 4).map(|b| i32::from_le_bytes(b.try_into().unwrap()));
    let mut hits = BTreeSet::new();
    for &f in s.lx_scan(COPY_REQUEST, Some(0x100), None).keys() {
        if !forwards_request(&s.lx_body(f, None)?) { continue; }
        // The one caller that copies a request of any kind.
        for (b, e) in functions(s, s.lx_callers(f)) {
            let ins = s.disasm(b, e)?;
            let Some((k, case)) = kind_2(&ins, table) else { continue };
            // its first argument, wherever it keeps it
            let kept = ins[..k].iter().find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"^(\w+), rdi$", &x.op_str).map(|m| m[1].to_string())).flatten());
            let loads = ins[..k].iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(", qword ptr [rdi]"));
            if loads && kept.is_some_and(|r| copies_profile(from_address(&ins, case), &r)) { hits.insert(f); }
        }
    }
    let open = one(hits, "user_profile_open")?;
    // The one function that takes the kinds apart, for what a request's fields mean.
    let mut readers = BTreeSet::new();
    for &f in s.lx_scan(SWITCH, None, None).keys() {
        let ins = s.lx_body(f, None)?;
        let Some((k, case)) = kind_2(&ins, table) else { continue };
        let base = ins[..k].iter().rev().find_map(|x| (x.mnemonic == "mov").then(|| rmatch(r"^\w+, qword ptr \[rsp \+ (\w+)\]$", &x.op_str).and_then(|m| parse_int(&m[1]))).flatten());
        if base.is_some_and(|base| reads_profile(from_address(&ins, case), base, |a| from_address(&ins, a))) { readers.insert(f); }
    }
    one(readers, "the function that reads a user's profile request")?;
    Ok(open)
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

    #[test]
    fn follows_registers() {
        let mut r = Regs::new();
        for x in ins("mov r15, qword ptr [rcx]; mov rbx, rsi; mov ecx, 0xd; mov rdi, r15; lea rsi, [rsp + 8] ") { r.run(&x); }
        for (reg, v) in [("r15", "[rcx]"), ("rbx", "rsi"), ("rcx", "0xd"), ("rdi", "[rcx]"), ("rsi", "?"), ("rdx", "rdx")] { assert!(r.is(reg, v), "{reg}"); }
        r.run(&ins("call 0x10 ")[0]);
        assert!(r.is("rdx", "?") && r.is("rbx", "rsi"));
    }

    /// 2.0.101989's user_profile_open.
    const PROFILE: &str = "push r15; push r14; push r12; push rbx; sub rsp, 0x68; mov r14, rdx; mov rbx, rsi; mov r12, rdi; mov r15, qword ptr [rcx]; \
        mov rdi, r15; call 0x13f5bde0; test rax, rax; je 0x1406a7dd; mov r8, rdx; mov rax, rsp; mov ecx, 0xd; mov rdi, rax; mov rsi, rbx; \
        rep_movsq qword ptr [rdi], qword ptr [rsi]; mov rdi, r12; mov rsi, rax; mov rdx, r14; mov rcx, r15; call r8; ret ";

    fn with_rep(mut i: Vec<Ins>) -> Vec<Ins> {
        for x in &mut i { x.mnemonic = x.mnemonic.replace('_', " "); }
        i
    }

    #[test]
    fn takes_what_forwards_a_whole_request() {
        assert!(forwards_request(&with_rep(ins(PROFILE))));
        for (from, to) in [("mov ecx, 0xd", "mov ecx, 0xc"),                     // another request
                           ("mov rsi, rbx; rep", "mov rsi, r14; rep"),
                           ("mov rcx, r15; call r8", "mov rcx, rbx; call r8"),   // not the App
                           ("mov r15, qword ptr [rcx]", "mov r15, rcx"),         // takes the App itself
                           ("mov rdi, r12; mov rsi, rax", "mov rdi, r15; mov rsi, rax")] {
            assert!(!forwards_request(&with_rep(changed(PROFILE, from, to))), "{from} -> {to}");
        }
    }

    /// What the function that copies a request does with kind 2, and the one that opens one (its flag
    /// not set: from 0x10c0), as on 2.0.101989.
    const COPY_CASE: &str = "mov rax, qword ptr [r12 + 0x38]; mov rcx, qword ptr [r12 + 8]; mov rdx, qword ptr [r12 + 0x10]; mov rsi, qword ptr [r12 + 0x18]; \
        mov rdi, qword ptr [r12 + 0x20]; movups xmm0, xmmword ptr [r12 + 0x28]; mov r8b, byte ptr [r12 + 0x40]; mov qword ptr [rsp + 0x38], rax; \
        mov qword ptr [rsp], 2; jmp 0xbc16551; mov rax, qword ptr [r12 + 0x50] ";
    const READ_CASE: &str = "mov rdx, qword ptr [rsp + 0x40]; mov rcx, qword ptr [rsp + 0x10]; mov r8, qword ptr [rsp + 0x18]; mov r9, qword ptr [rsp + 0x20]; \
        mov rax, qword ptr [rsp + 0x28]; mov r10, qword ptr [rsp + 0x30]; mov r11, qword ptr [rsp + 0x38]; cmp byte ptr [rsp + 0x48], 0; je 0x10c0; \
        lea r15, [rsp + 0x78]; mov rdi, r14; mov rsi, rdx; mov rdx, rcx; mov rcx, r8; mov r8, r9; mov r9, rax; push r15; push qword ptr [rsp + 0x78]; \
        push r11; push r10; call 0x11e40103; add rsp, 0x20; jmp 0x2000; ud2 ; sub rsp, 8; lea rdi, [rsp + 0xd8]; mov rsi, r14; push r15; push r11; push r10; \
        push rax; call 0x11e3fd68 ";

    #[test]
    fn a_profile_request_is_the_one_cinder_makes() {
        assert!(copies_profile(&ins(COPY_CASE), "r12"));
        assert!(!copies_profile(&ins(COPY_CASE), "r13"));
        for (from, to) in [("[r12 + 0x38]", "[r12 + 0x48]"), ("[rsp], 2", "[rsp], 3"), ("byte ptr [r12 + 0x40]", "byte ptr [r12 + 0x41]"), ("jmp", "nop")] {
            assert!(!copies_profile(&changed(COPY_CASE, from, to), "r12"), "{from} -> {to}");
        }
        fn reads(i: &[Ins]) -> bool { reads_profile(i, 8, |a| from_address(i, a)) }
        assert!(reads(&ins(READ_CASE)));
        for (from, to) in [("mov rdx, qword ptr [rsp + 0x40]", "mov rdx, qword ptr [rsp + 0x50]"),   // the user elsewhere
                           ("mov rcx, r8; mov r8, r9", "mov rcx, r9; mov r8, r9"),
                           ("push r11; push r10; call", "push r10; push r11; call"),
                           ("push r11; push r10; push rax", "push r10; push r11; push rax"),         // on the flag's other way
                           ("cmp byte ptr [rsp + 0x48], 0", "cmp byte ptr [rsp + 0x49], 0")] {
            assert!(!reads(&changed(READ_CASE, from, to)), "{from} -> {to}");
        }
    }

    #[test]
    fn finds_kind_2_in_the_jump_table() {
        let s = "mov rax, r13; sub rax, 2; mov ecx, 0xa; cmovae rcx, rax; mov r15, rsi; lea rax, [rip + 0x100]; movsxd rcx, dword ptr [rax + rcx*4]; add rcx, rax; jmp rcx ";
        let table = 0x1028 + 7 + 0x100;
        assert_eq!(kind_2(&ins(s), |at| (at == table).then_some(-0x40)), Some((1, table - 0x40)));
        assert_eq!(kind_2(&changed(s, "sub rax, 2", "sub rax, 3"), |_| Some(0)), None);
        assert_eq!(kind_2(&changed(s, "0xa", "0xb"), |_| Some(0)), None);
        assert_eq!(kind_2(&ins(s), |_| None), None);
    }
}
