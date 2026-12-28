//! What a plugin can open in Phoenix on Linux. cinder-scan only (patcher/cinder_symbols.py
//! LINUX_RUST_ONLY). Checked on 2.0.101686, 2.0.101989 and 2.0.102204.
//!
//!   - deep_link_open (runtime/ui/navigate.cpp): `open(url, len, app)`, what the OS's discord://
//!     links go through. A small wrapper around the link dispatcher, `dispatch(&window, url, len,
//!     from inside: bool, app)`, the one function that says "deep link: nothing in the app". The
//!     dispatcher has other wrappers (they pass `true`, or take the url elsewhere); this one is
//!     what the launch handler ("a background launch: the app stays") calls for each url it was
//!     started with. That call goes through a register loaded from the GOT.
//!   - user_profile_open (runtime/ui/nav_menus.cpp): `open(&WeakEntity<Workspace>, &request, window,
//!     cx)`. It copies the request's 0x68 bytes and hands them, with the App at the start of its
//!     Context, to the function registered for it. The request is an enum; its kind 2 is a user's
//!     profile. One of its callers copies a request of any kind (a switch on the kind), and one
//!     function takes a request apart to open it (the same switch): what both do with kind 2 must be
//!     the fields Cinder fills in.
//!   - context_menu_open (runtime/ui/nav_menus.cpp): `open(&WeakEntity<Workspace>, SmolStr* key,
//!     Vec<item>* items, app, x, y)`, key and items moved in, x and y in xmm0 and xmm1. It is in the
//!     hook table the modal openers use (modal.rs): menu_role_open calls it from there with its own
//!     menu, and the table's builder says which function the slot holds.
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeSet, HashMap};

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "deep_link_open" => deep_link_open(s),
        "user_profile_open" => user_profile_open(s),
        "context_menu_open" => context_menu_open(s),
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

/// Whether `ins` is the hook table's context menu opener around `inner`: the position (xmm0, xmm1)
/// stored side by side, the key (rsi) and the item list (rdx) copied whole, 0x18 bytes each, then
/// `inner(rdi, App (rcx), &them)`, its only call.
fn opens_menu(ins: &[Ins]) -> Option<u64> {
    let mut r = Regs::new();
    let has = |m: &str, o: &str| ins.iter().any(|x| x.mnemonic == m && x.op_str.ends_with(o));
    let position = ins.windows(2).any(|w| {
        let at = (w[0].mnemonic == "movss").then(|| rmatch(r"^dword ptr \[(\w+)\], xmm0$", &w[0].op_str)).flatten();
        at.is_some_and(|m| w[1].mnemonic == "movss" && w[1].op_str == format!("dword ptr [{} + 4], xmm1", &m[1]))
    });
    let copied = |arg: &str| has("movups", &format!(", xmmword ptr [{arg}]")) && has("mov", &format!(", qword ptr [{arg} + 0x10]"));
    if !position || !copied("rsi") || !copied("rdx") { return None; }
    let calls: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call").collect();
    let [k] = calls[..] else { return None };
    for x in &ins[..k] { r.run(x); }
    (r.is("rdi", "rdi") && r.is("rsi", "rcx")).then(|| call_target(&ins[k])).flatten()
}

/// The hook table's slot that `ins` (menu_role_open) calls with (its rdi, a key, a list, the App its
/// Context rcx begins with), the table from `getter(App)`.
fn table_slot(ins: &[Ins], getter: u64) -> Option<u64> {
    let mut r = Regs::new();
    let mut slot = None;
    for (i, x) in ins.iter().enumerate() {
        if let Some((reg, off)) = &slot {
            if x.mnemonic == "call" && x.op_str == *reg { return (r.is("rdi", "rdi") && r.is("rcx", "[rcx]")).then_some(*off); }
        }
        let table = call_target(x) == Some(getter) && r.is("rdi", "[rcx]");
        r.run(x);
        if table {
            slot = ins[i + 1..(i + 6).min(ins.len())].iter().find_map(|y| (y.mnemonic == "mov")
                .then(|| rmatch(r"^(\w+), qword ptr \[rax \+ (0x\w+)\]$", &y.op_str).and_then(|m| Some((m[1].to_string(), parse_int(&m[2])? as u64)))).flatten());
        }
    }
    None
}

fn context_menu_open(s: &Scan) -> R<u64> {
    let modal = super::modal::find(s)?;
    let role = super::navmenus::symbol(s, "menu_role_open")?;
    let Some(slot) = table_slot(&s.lx_body(role, None)?, modal.getter) else { miss!("context_menu_open: menu_role_open {role:#x} calls nothing from the hook table") };
    let Some(&open) = modal.hooks.get(&slot) else { miss!("context_menu_open: slot {slot:#x} not stored by the table builder") };
    let (b, e) = s.func_of(open)?;
    let Some(inner) = (b == open && e - b <= 0x80).then(|| s.disasm(b, e)).transpose()?.and_then(|i| opens_menu(&i)) else {
        miss!("context_menu_open: {open:#x} does not take (workspace, key, items, app, x, y)") };
    // It upgrades the workspace handle first, as the modal openers do.
    if s.lx_direct(&s.lx_body(inner, Some(0x40))?).first() != Some(&modal.workspace_lookup) { miss!("context_menu_open: {inner:#x} does not look the workspace up first"); }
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

    /// 2.0.101989's context_menu_open and what menu_role_open does with the hook table.
    const MENU: &str = "sub rsp, 0x48; lea r8, [rsp + 8]; movss dword ptr [r8], xmm0; movss dword ptr [r8 + 4], xmm1; mov r9, qword ptr [rsi + 0x10]; \
        lea rax, [rsp + 0x10]; mov qword ptr [rax + 0x28], r9; movups xmm0, xmmword ptr [rsi]; movups xmmword ptr [rax + 0x18], xmm0; \
        mov qword ptr [rax + 0x30], r8; movups xmm0, xmmword ptr [rdx]; movaps xmmword ptr [rax], xmm0; mov rdx, qword ptr [rdx + 0x10]; \
        mov qword ptr [rax + 0x10], rdx; mov rsi, rcx; mov rdx, rax; call 0xfcadfd9; add rsp, 0x48; ret ";
    const ROLE: &str = "mov r14, rdx; mov rbx, rsi; mov r12, rdi; mov r15, qword ptr [rcx]; mov bpl, 1; mov rdi, r15; call 0x140645cd; test rax, rax; \
        je 0xbafe582; mov r13, qword ptr [rax + 0x6c0]; mov rdx, qword ptr [rbx + 0x10]; call 0x16764276; lea rsi, [rsp + 0x50]; mov rdi, r12; mov rcx, r15; call r13 ";

    #[test]
    fn takes_the_menu_opener_of_the_hook_table() {
        assert_eq!(opens_menu(&ins(MENU)), Some(0xfcadfd9));
        for (from, to) in [("[r8 + 4], xmm1", "[r8 + 4], xmm0"),              // one coordinate twice
                           ("xmmword ptr [rdx]", "xmmword ptr [rcx]"),        // the list is another argument
                           ("[rsi + 0x10]", "[rsi + 0x18]"),
                           ("mov rsi, rcx", "mov rsi, r9"),                   // not the App
                           ("call 0xfcadfd9", "call 0xfcadfd9; call 0xfcadfd9"), ("call 0xfcadfd9", "call rax")] {
            assert_eq!(opens_menu(&changed(MENU, from, to)), None, "{from} -> {to}");
        }
        assert_eq!(table_slot(&ins(ROLE), 0x140645cd), Some(0x6c0));
        assert_eq!(table_slot(&ins(ROLE), 0x140645ce), None);
        for (from, to) in [("mov rdi, r12", "mov rdi, rbx"), ("mov rcx, r15", "mov rcx, r14"), ("call r13", "call r12"), ("mov rdi, r15", "mov rdi, r14")] {
            assert_eq!(table_slot(&changed(ROLE, from, to), 0x140645cd), None, "{from} -> {to}");
        }
    }
}
