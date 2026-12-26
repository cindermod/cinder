//! Names on Linux: message headers (runtime/ui/message_header.cpp). No Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - header_time_build: of the two functions using "message-time-text", the one with more words on
//!     the stack: `node build(message id, .., [4] &mut String time, .., [11] &mut SmolStr full date, ..)`.
//!     It must move both out of where they point (24 bytes each), because Cinder swaps them before the
//!     call. The hook passes on 20 arguments. The other one is the compact view's builder, whose time
//!     has a fixed width: Cinder leaves it alone.
//!   - header_author_name: the one function that both call, and nobody else does, with their own 1st, 3rd,
//!     4th and 5th argument: `node name(message id, ArcInner<str>* name, usize len, const Color*, ..)`. It
//!     must release the Arc. The hook passes on 16.
//!   - field header_name_color: the argument the name's colour is read through (4), present only when
//!     the function reads it as `{u8 set; f32 h, s, l, a at +4}`.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::util::{one, parse_int, rip_target, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "header_time_build" => header(s)?.time,
        "header_author_name" => header(s)?.name,
        _ => return Err(Miss::Error(format!("names has no {name}"))),
    })
}

pub fn header_fields(s: &Scan) -> R<Fields> {
    let h = header(s)?;
    if !h.color { miss!("header_name_color: {:#x} does not read the name's colour as {{set, h, s, l, a}}", h.name); }
    Ok(vec![("header_name_color".into(), 4)])
}

// ---- following a function's arguments

/// What a register or stack slot holds.
#[derive(Clone, Copy, Debug, PartialEq)]
enum V {
    /// The function's n-th argument (from 1), plus an offset.
    Arg(usize, i64),
    /// The qword at an offset in what the n-th argument points to, plus an offset.
    Field(usize, i64, i64),
    /// An address in the frame, from the stack pointer at the entry.
    Stack(i64),
    /// An address in the image.
    Data(u64),
    Int(i64),
}

const REGS: [[&str; 4]; 16] = [
    ["rax", "eax", "ax", "al"], ["rbx", "ebx", "bx", "bl"], ["rcx", "ecx", "cx", "cl"], ["rdx", "edx", "dx", "dl"],
    ["rsi", "esi", "si", "sil"], ["rdi", "edi", "di", "dil"], ["rbp", "ebp", "bp", "bpl"], ["rsp", "esp", "sp", "spl"],
    ["r8", "r8d", "r8w", "r8b"], ["r9", "r9d", "r9w", "r9b"], ["r10", "r10d", "r10w", "r10b"], ["r11", "r11d", "r11w", "r11b"],
    ["r12", "r12d", "r12w", "r12b"], ["r13", "r13d", "r13w", "r13b"], ["r14", "r14d", "r14w", "r14b"], ["r15", "r15d", "r15w", "r15b"],
];
const ARGS: [&str; 6] = ["rdi", "rsi", "rdx", "rcx", "r8", "r9"];
const LOST: [&str; 9] = ["rax", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11"];   // over a call

fn full(reg: &str) -> Option<&'static str> { REGS.iter().find(|r| r.contains(&reg)).map(|r| r[0]) }

/// Follows the arguments through a function, one instruction after the other in address order. Code
/// that is only jumped to is followed too, so a value is a lead: what is found with it must be unique.
struct Track {
    /// How far the stack pointer is below where it was at the entry, and where the frame puts it.
    depth: i64,
    frame: i64,
    regs: BTreeMap<&'static str, V>,
    slots: BTreeMap<i64, V>,
    /// The stack arguments read so far (0 is the first).
    words: BTreeSet<i64>,
}

impl Track {
    fn new() -> Track {
        let regs = ARGS.iter().enumerate().map(|(i, &r)| (r, V::Arg(i + 1, 0))).collect();
        Track { depth: 0, frame: 0, regs, slots: BTreeMap::new(), words: BTreeSet::new() }
    }

    fn reg(&self, r: &str) -> Option<V> { self.regs.get(r).copied() }

    /// The value of `[reg + off]`'s address.
    fn address(&self, reg: &str, off: i64) -> Option<V> {
        if reg == "rsp" { return Some(V::Stack(off - self.depth)); }
        Some(match self.reg(reg)? {
            V::Arg(n, a) => V::Arg(n, a + off),
            V::Field(n, f, a) => V::Field(n, f, a + off),
            V::Stack(a) => V::Stack(a + off),
            V::Data(_) | V::Int(_) => return None,
        })
    }

    /// The qword at an address.
    fn load(&self, at: V) -> Option<V> {
        match at {
            V::Arg(n, off) => Some(V::Field(n, off, 0)),
            V::Stack(off) if off >= 8 => Some(V::Arg(7 + (off as usize - 8) / 8, 0)),
            V::Stack(off) => self.slots.get(&off).copied(),
            _ => None,
        }
    }

    fn set(&mut self, reg: &str, v: Option<V>) {
        let Some(r) = full(reg) else { return };
        match v { Some(v) => { self.regs.insert(r, v); } None => { self.regs.remove(r); } }
    }

    fn store(&mut self, at: V, size: i64, v: Option<V>) {
        let V::Stack(off) = at else { return };
        self.slots.retain(|&s, _| s + 8 <= off || s >= off + size);
        if let Some(v) = v { self.slots.insert(off, v); }
    }

    fn step(&mut self, x: &Ins) {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        // Reads of the function's own stack arguments, `lea` included.
        for op in [dst, src] {
            if let Some((V::Stack(off), _)) = self.memory(op).filter(|_| x.mnemonic != "nop") {
                if (8..8 + 0x80).contains(&off) { self.words.insert((off - 8) / 8); }
            }
        }
        match x.mnemonic.as_str() {
            "push" => {
                let v = self.operand(dst);
                self.depth += 8;
                self.store(V::Stack(-self.depth), 8, v);
            }
            "pop" => { self.depth -= 8; self.set(dst, None); }
            "ret" => self.depth = self.frame,   // what follows is reached from inside the frame
            "sub" if dst == "rsp" => self.depth += parse_int(src).unwrap_or(0),
            "add" if dst == "rsp" => self.depth -= parse_int(src).unwrap_or(0),
            "call" => {
                if self.frame == 0 { self.frame = self.depth; }
                for r in LOST { self.regs.remove(r); }
            }
            "mov" => match self.memory(dst) {
                Some((at, size)) => { let v = self.operand(src).filter(|_| size == 8); self.store(at, size, v); }
                None => { let v = self.operand(src).filter(|_| REGS.iter().any(|r| r[0] == dst)); self.set(dst, v); }
            },
            "lea" => {
                let v = rip_target(x).map(V::Data).or_else(|| self.memory(src).map(|m| m.0));
                self.set(dst, v);
            }
            "add" | "sub" if parse_int(src).is_some() && full(dst) == Some(dst) => {
                let n = parse_int(src).unwrap();
                let v = self.address(dst, if x.mnemonic == "add" { n } else { -n });
                self.set(dst, v);
            }
            "xor" if dst == src => self.set(dst, Some(V::Int(0))),
            "cmp" | "test" | "nop" => {}
            m if m.starts_with('j') || m.starts_with("lock") => {}
            "mul" | "div" | "idiv" => { self.set("rax", None); self.set("rdx", None); }
            m if m.starts_with("rep") => for r in ["rcx", "rsi", "rdi"] { self.set(r, None) },
            _ => match self.memory(dst) {
                Some((at, size)) => self.store(at, size, None),
                None => self.set(dst, None),
            },
        }
    }

    /// `size ptr [reg + off]`: the address and the size, for a base this follows.
    fn memory(&self, op: &str) -> Option<(V, i64)> {
        let (size, at) = match op.split_once(" ptr [") {
            Some((s, at)) => (match s { "byte" => 1, "word" => 2, "dword" => 4, "qword" => 8, "xmmword" => 16, "ymmword" => 32, _ => return None }, at),
            None => (8, op.strip_prefix('[')?),
        };
        let at = at.strip_suffix(']')?;
        let (reg, off) = match (at.split_once(" + "), at.split_once(" - ")) {
            (Some((r, o)), _) => (r, parse_int(o)?),
            (_, Some((r, o))) => (r, -parse_int(o)?),
            _ => (at, 0),
        };
        Some((self.address(reg, off)?, size))
    }

    fn operand(&self, op: &str) -> Option<V> {
        if let Some((at, size)) = self.memory(op) { return if size == 8 { self.load(at) } else { None }; }
        parse_int(op).map(V::Int).or_else(|| self.reg(op))
    }

    /// The words on the stack, when they are the first n without a gap.
    fn stack_args(&self) -> Option<usize> {
        self.words.iter().copied().eq(0..self.words.len() as i64).then_some(self.words.len())
    }
}

/// The head of a function: up to its first call.
fn head(ins: &[Ins]) -> &[Ins] { &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())] }

/// Whether the function takes a float: its head reads an xmm register that it has not set. The hooks
/// pass on integers alone.
fn takes_float(ins: &[Ins]) -> bool {
    let is = |op: &str| op.starts_with("xmm") && !op.starts_with("xmmword");   // (that is memory)
    let mut set = BTreeSet::new();
    for x in head(ins) {
        let ops: Vec<&str> = x.op_str.split(", ").collect();
        let zeroed = ops.len() == 2 && ops[0] == ops[1] && x.mnemonic.contains("xor");
        let copied = x.mnemonic.starts_with("mov") || x.mnemonic.starts_with("cvt");   // sets the first operand without reading it
        if !zeroed && ops.iter().enumerate().any(|(i, o)| is(o) && (i > 0 || !copied) && !set.contains(o)) { return true; }
        if is(ops[0]) { set.insert(ops[0]); }
    }
    false
}

/// The function's stack arguments: how many words, without a gap. It must take no float.
fn stack_args(ins: &[Ins], what: &str) -> R<usize> {
    if takes_float(ins) { miss!("{what}: takes a float"); }
    let mut t = Track::new();
    for x in ins { t.step(x); }
    match t.stack_args() {
        Some(n) => Ok(n),
        None => miss!("{what}: its arguments on the stack are {:?}", t.words),
    }
}

/// What the first call to `target` gets, followed from the function's entry without a jump.
fn passed(ins: &[Ins], target: u64) -> Option<Track> {
    let mut t = Track::new();
    for x in ins {
        if x.mnemonic == "call" && parse_int(&x.op_str) == Some(target as i64) { return Some(t); }
        if x.mnemonic.starts_with('j') || x.mnemonic == "ret" { return None; }
        t.step(x);
    }
    None
}

// ---- message headers

struct Header { time: u64, name: u64, color: bool }

fn header(s: &Scan) -> R<Arc<Header>> {
    s.memo("_lx_header_names", || {
        let fs: Vec<u64> = s.funcs_referencing("message-time-text")?.into_iter().map(|f| f.0).collect();
        let [a, b] = fs[..] else { miss!("expected 2 functions using \"message-time-text\", found {}", fs.len()) };
        let (ia, ib) = (s.lx_body(a, None)?, s.lx_body(b, None)?);
        let (na, nb) = (stack_args(&ia, "message header a")?, stack_args(&ib, "message header b")?);
        let (time, ins, n) = if na > nb { (a, &ia, na) } else { (b, &ib, nb) };
        // The hook passes on 20 arguments, 14 of them on the stack.
        if na == nb || n > 14 { miss!("header_time_build: {a:#x} and {b:#x} take {na} and {nb} words on the stack"); }
        if !moves_word(ins, 3, false) { miss!("header_time_build: {time:#x} does not take the time over as its 10th argument"); }
        if !moves_word(ins, 10, true) { miss!("header_time_build: {time:#x} does not take the full date over as its 17th argument"); }

        let both: BTreeSet<u64> = s.lx_direct(&ia).into_iter().collect::<BTreeSet<_>>()
            .intersection(&s.lx_direct(&ib).into_iter().collect()).copied().collect();
        let theirs = BTreeSet::from([a, b]);
        // Smaller parts of a header are theirs alone as well: only the name gets these arguments.
        let name = one(both.into_iter().filter(|&f| gives_name(&ia, f) && gives_name(&ib, f) && s.lx_fn(f).is_some_and(|r| r.0 == f)
            && s.lx_callers(f).iter().map(|&c| s.lx_fn(c).map_or(0, |r| r.0)).collect::<BTreeSet<u64>>() == theirs),
            "header_author_name (what both message headers alone give their name's arguments)")?;
        let body = s.lx_body(name, None)?;
        let words = stack_args(&body, "header_author_name")?;
        if words > 10 { miss!("header_author_name: {name:#x} takes {} arguments, not up to 16", words + 6); }
        if !takes_arc(&body) { miss!("header_author_name: {name:#x} does not take the name over as an Arc<str>"); }
        Ok(Header { time, name, color: reads_color(&body) })
    })
}

/// Whether a message header gives `target` its own 1st, 3rd, 4th and 5th argument, before any jump: the
/// message's id, the name (an Arc and its length) and the colour.
fn gives_name(ins: &[Ins], target: u64) -> bool {
    passed(ins, target).is_some_and(|t| ["rdi", "rsi", "rdx", "rcx"].map(|r| t.reg(r)) == [1, 3, 4, 5].map(|n| Some(V::Arg(n, 0))))
}

/// Whether the function moves the 24 bytes its k-th word on the stack points to into its frame; with
/// `smol`, as a SmolStr, whose Arc (first byte 0x19) it also releases when it unwinds.
fn moves_word(ins: &[Ins], k: usize, smol: bool) -> bool {
    let word = Some(V::Arg(7 + k, 0));
    let (mut t, mut moved, mut drops) = (Track::new(), false, false);
    for (i, x) in ins.iter().enumerate() {
        t.step(x);
        let Some((reg, _)) = x.op_str.split_once(", ").filter(|_| x.mnemonic == "mov") else { continue };
        if t.reg(reg) != word { continue; }
        let next = &ins[i + 1..ins.len().min(i + 5)];
        let has = |m: &str, end: &str| next.iter().any(|y| y.mnemonic == m && y.op_str.ends_with(end));
        moved |= has("movups", &format!(", xmmword ptr [{reg}]")) && has("mov", &format!(", qword ptr [{reg} + 0x10]"));
        drops |= next.first().is_some_and(|y| y.mnemonic == "cmp" && y.op_str == format!("byte ptr [{reg}], 0x19"))
            && has("mov", &format!(", qword ptr [{reg} + 8]")) && next.last().is_some_and(|y| y.mnemonic == "lock dec");
    }
    moved && (drops || !smol)
}

/// Whether the function makes a text from its 2nd and 3rd argument, {ArcInner<str>*, length}, and
/// then releases the Arc.
fn takes_arc(ins: &[Ins]) -> bool {
    let Some(call) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let mut t = Track::new();
    for x in &ins[..call] { t.step(x); }
    if t.reg("rsi") != Some(V::Arg(2, 0x10)) || t.reg("rdx") != Some(V::Arg(3, 0)) { return false; }
    for x in &ins[call..ins.len().min(call + 24)] {
        if x.mnemonic == "lock dec" { return t.memory(&x.op_str).is_some_and(|m| m.0 == V::Arg(2, 0)); }
        t.step(x);
    }
    false
}

/// Whether the function reads its 4th argument as {u8 set; f32 h, s, l, a at +4}: the four floats if
/// `set`, and in no other place.
fn reads_color(ins: &[Ins]) -> bool {
    let mut t = Track::new();
    let (mut found, mut other) = (0, 0);
    let is = |v: Option<(V, i64)>, off: i64| v.is_some_and(|m| m.0 == V::Arg(4, off));
    for (i, x) in ins.iter().enumerate() {
        if x.mnemonic == "cmp" && x.op_str.ends_with(", 0") && x.op_str.starts_with("byte ptr") && is(t.memory(x.op_str.trim_end_matches(", 0")), 0) {
            // lea A, [arg + 4]; cmp byte ptr [arg], 0; cmovne B, A; movups xmm, [B]
            let a = i.checked_sub(1).map(|j| &ins[j]).filter(|y| y.mnemonic == "lea").and_then(|y| y.op_str.split_once(", ")).map(|o| o.0);
            let b = ins.get(i + 1).filter(|y| y.mnemonic == "cmovne").and_then(|y| y.op_str.split_once(", "));
            let load = ins.get(i + 2).filter(|y| y.mnemonic == "movups").and_then(|y| y.op_str.split_once(", "));
            match (a, b, load) {
                (Some(a), Some((to, from)), Some((_, at))) if a == from && t.reg(a) == Some(V::Arg(4, 4)) && at == format!("xmmword ptr [{to}]") => found += 1,
                _ => other += 1,
            }
        } else if x.mnemonic != "lea" {
            for op in x.op_str.split(", ") {
                if matches!(t.memory(op), Some((V::Arg(4, _), _))) { other += 1; }
            }
        }
        t.step(x);
    }
    found == 1 && other == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lines as capstone prints them.
    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let l = l.trim();
            let (m, o) = match l.strip_prefix("lock ") {
                Some(r) => (l.split_once(" qword").unwrap().0, r.split_once(' ').unwrap().1),
                None => l.split_once(' ').unwrap_or((l, "")),
            };
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn arguments_are_followed_through_registers_and_the_stack() {
        let ins = code(&["push rbx", "sub rsp, 0x20", "mov rbx, r8", "mov qword ptr [rsp + 8], rdx", "mov r9, qword ptr [rsp + 0x30]",
                         "mov rax, qword ptr [rsp + 8]", "add rsi, 0x10", "mov rcx, rbx", "mov ebx, 1", "push rax", "push 1", "call 0x100"]);
        let t = passed(&ins, 0x100).unwrap();
        assert_eq!(["rdi", "rsi", "rcx", "rbx", "rax"].map(|r| t.reg(r)),
                   [Some(V::Arg(1, 0)), Some(V::Arg(2, 0x10)), Some(V::Arg(5, 0)), None, Some(V::Arg(3, 0))]);
        assert_eq!(t.reg("r9"), Some(V::Arg(7, 0)));   // at 0x28 is the return address, at 0x30 the first word
        assert_eq!((t.slots.get(&-0x38), t.slots.get(&-0x30)), (Some(&V::Int(1)), Some(&V::Arg(3, 0))));   // the callee's own words
        assert_eq!(t.stack_args(), Some(1));
        // not past a jump: another path could lead to the call
        assert!(passed(&code(&["je 0x2", "call 0x100"]), 0x100).is_none());
    }

    #[test]
    fn stack_arguments_are_counted_without_a_gap() {
        let f = ["push rbx", "sub rsp, 0x20", "mov rax, qword ptr [rsp + 0x30]", "call 0x100", "push 1", "mov rax, qword ptr [rsp + 0x40]",
                 "add rsp, 8", "add rsp, 0x20", "pop rbx", "ret", "lea rdi, [rsp + 0x40]"];
        assert_eq!(stack_args(&code(&f), "f").unwrap(), 3);
        assert!(!takes_float(&code(&["xorps xmm0, xmm0", "movss xmm1, dword ptr [rsi]", "movaps xmmword ptr [rsp], xmm0", "mulss xmm1, xmm0", "call 0x100", "movss dword ptr [rsp], xmm2"])));
        assert!(stack_args(&code(&["movss dword ptr [rsp + 0x5c], xmm0", "call 0x100"]), "f").is_err());
        assert!(takes_float(&code(&["mulss xmm1, dword ptr [rsi]"])));
        // 16 bytes in memory are no register: a member row copies its props' name like this
        assert!(!takes_float(&code(&["movups xmm0, xmmword ptr [rsi + 0x240]", "movaps xmmword ptr [rsp + 0x20], xmm0", "call 0x100"])));
        let gap = [&f[..], &["mov rax, qword ptr [rsp + 0x58]"]].concat();
        assert!(stack_args(&code(&gap), "f").is_err());
    }

    #[test]
    fn a_header_gives_the_name_its_own_arguments() {
        // as both of Phoenix's builders do, before and after calls to smaller parts of the header
        let f = ["push rbx", "sub rsp, 0x20", "mov r14, rcx", "mov r15, rdx", "mov rbx, r8", "mov r13, rdi", "call 0x300", "mov rdi, r13", "mov rsi, r15",
                 "mov rdx, r14", "mov rcx, rbx", "call 0x100", "mov rdi, r13", "call 0x200"];
        assert!(gives_name(&code(&f), 0x100));
        assert!(!gives_name(&code(&f), 0x200) && !gives_name(&code(&f), 0x300) && !gives_name(&code(&f), 0x400));
        let other = [&f[..8], &["mov rsi, r14"], &f[9..]].concat();
        assert!(!gives_name(&code(&other), 0x100));
    }

    const DATE: [&str; 9] = ["sub rsp, 0x18", "mov rax, qword ptr [rsp + 0x20]", "movups xmm0, xmmword ptr [rax]", "movaps xmmword ptr [rsp], xmm0",
                             "mov rax, qword ptr [rax + 0x10]", "call 0x100", "mov rax, qword ptr [rsp + 0x20]", "cmp byte ptr [rax], 0x19", "jb 0x9"];

    #[test]
    fn a_text_argument_must_be_taken_over() {
        let whole = [&DATE[..], &["mov rax, qword ptr [rax + 8]", "lock dec qword ptr [rax]"]].concat();
        assert!(moves_word(&code(&whole), 0, true));
        assert!(!moves_word(&code(&whole), 1, true));            // another argument
        assert!(!moves_word(&code(&DATE), 0, true));             // never released: only borrowed
        assert!(moves_word(&code(&DATE), 0, false));             // a String has no tag to look at
        assert!(!moves_word(&code(&DATE[5..]), 0, false));
    }

    #[test]
    fn the_authors_name_must_be_an_arc_it_releases() {
        let f = ["push rbx", "mov rbx, rsi", "add rsi, 0x10", "lea rdi, [rsp + 0x90]", "call 0x100", "cmp byte ptr [rsp + 0x90], 0xff",
                 "je 0x9", "lock dec qword ptr [rbx]"];
        assert!(takes_arc(&code(&f)));
        assert!(!takes_arc(&code(&f[..7])));                                                // kept
        assert!(!takes_arc(&code(&[&f[..7], &["lock dec qword ptr [rcx]"]].concat())));      // another
        let str_ = [&f[..2], &f[3..]].concat();
        assert!(!takes_arc(&code(&str_)));                                                  // a plain &str
    }

    #[test]
    fn the_colour_is_read_once_and_only_as_known() {
        let f = ["mov r13, rcx", "call 0x100", "lea rax, [r13 + 4]", "cmp byte ptr [r13], 0", "cmovne r12, rax", "movups xmm0, xmmword ptr [r12]", "mov r13, rax"];
        assert!(reads_color(&code(&f)));
        assert!(!reads_color(&code(&[&f[..2], &["mov rdx, qword ptr [r13 + 0x18]"], &f[2..]].concat())));   // a longer struct
        assert!(!reads_color(&code(&[&f[..2], &["lea rax, [r13 + 8]"], &f[3..]].concat())));
        assert!(!reads_color(&code(&f[..2])));
    }
}
