//! Ports `_idle_timer` (phxpatch.py) and what it follows values with: Phoenix's idle timer, whose
//! timeout CustomIdle changes.
use super::{callee, is};
use crate::dis::Ins;
use crate::finders::util::{one, parse_int, rip_target, rmatch, Scan, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

/// The timer future's poll, and where the future has its timeout.
pub struct Timer { pub poll: u64, pub off: u64 }

// ---------------------------------------------------------------- following values

const REGS: [(&str, &str); 16] = [
    ("rax", "eax ax al ah"), ("rbx", "ebx bx bl bh"), ("rcx", "ecx cx cl ch"), ("rdx", "edx dx dl dh"),
    ("rsi", "esi si sil"), ("rdi", "edi di dil"), ("rbp", "ebp bp bpl"), ("rsp", "esp sp spl"),
    ("r8", "r8d r8w r8b"), ("r9", "r9d r9w r9b"), ("r10", "r10d r10w r10b"), ("r11", "r11d r11w r11b"),
    ("r12", "r12d r12w r12b"), ("r13", "r13d r13w r13b"), ("r14", "r14d r14w r14b"), ("r15", "r15d r15w r15b"),
];
const VOLATILE: [&str; 7] = ["rax", "rcx", "rdx", "r8", "r9", "r10", "r11"];

/// `_GPR`: the 64-bit register a name is (a part of).
fn whole(name: &str) -> Option<&'static str> { REGS.iter().find(|(r, parts)| *r == name || parts.split(' ').any(|p| p == name)).map(|r| r.0) }

/// A 64-bit register by its own name.
fn reg64(name: &str) -> Option<&'static str> { whole(name).filter(|r| *r == name) }

/// `_NO_WRITE`: instructions that leave their first operand alone.
fn only_reads(m: &str) -> bool {
    matches!(m, "cmp" | "test" | "push" | "bt" | "jmp" | "call" | "ret" | "nop" | "ucomiss" | "ucomisd" | "comiss" | "comisd")
}

fn operands(x: &Ins) -> Vec<&str> { if x.op_str.is_empty() { Vec::new() } else { x.op_str.split(", ").collect() } }

/// `_reg_writes`: the 64-bit registers an instruction writes (its register destination, implicit ones,
/// a call's volatile ones); more where it does not know.
fn writes(x: &Ins) -> BTreeSet<&'static str> {
    let (m, ops) = (x.mnemonic.as_str(), operands(x));
    let mut out: BTreeSet<&'static str> = match m {
        "mul" | "div" | "idiv" | "rdtsc" => ["rax", "rdx"].into(),
        "cqo" | "cdq" => ["rdx"].into(),
        "cdqe" => ["rax"].into(),
        "cpuid" => ["rax", "rbx", "rcx", "rdx"].into(),
        "rep movsb" | "rep movsq" => ["rcx", "rsi", "rdi"].into(),
        "rep stosb" | "rep stosq" => ["rcx", "rdi"].into(),
        "syscall" => ["rax", "rcx", "r11"].into(),
        "call" => VOLATILE.into(),
        _ => BTreeSet::new(),
    };
    if m == "imul" && ops.len() == 1 { out.extend(["rax", "rdx"]); }
    let base = m.split_whitespace().next_back().unwrap_or("");   // without a lock or rep in front
    if base == "xchg" || base == "xadd" || base.starts_with("cmpxchg") { out.extend(ops.iter().filter_map(|o| whole(o))); }
    if base.starts_with("cmpxchg") { out.insert("rax"); }
    if let Some(r) = ops.first().and_then(|o| whole(o)) {
        if m == "pop" || !(only_reads(m) || m.starts_with('j') || m.starts_with("lock ")) { out.insert(r); }
    }
    out
}

/// Where a value sits: a register, or the 8 bytes at [rbp + X].
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Place { Reg(&'static str), Slot(i64) }

/// What is known before an instruction: which value sits where.
type State = BTreeMap<Place, &'static str>;

fn slot(op: &str) -> Option<Place> {
    let m = rmatch(r"qword ptr \[rbp ([+-]) (0x[0-9a-f]+)\]$", op)?;
    let n = parse_int(&m[2])?;
    Some(Place::Slot(if &m[1] == "-" { -n } else { n }))
}

/// The state after `x`. Values move with plain 64-bit movs and are lost on any other write.
fn step(x: &Ins, before: &State, seeds: &HashMap<(u64, &'static str), &'static str>) -> State {
    let mut d = before.clone();
    let (m, ops) = (x.mnemonic.as_str(), operands(x));
    let mut moved = None;
    if m == "mov" && ops.len() == 2 {
        let value = reg64(ops[1]).map(Place::Reg).or_else(|| slot(ops[1])).and_then(|p| d.get(&p).copied());
        if let Some(r) = reg64(ops[0]) { moved = value.map(|v| (r, v)); }
        else if let Some(to) = slot(ops[0]) {
            d.remove(&to);
            if let (Some(v), Some(_)) = (value, reg64(ops[1])) { d.insert(to, v); }
        }
    } else if ops.first().is_some_and(|o| o.contains("[rbp")) && !only_reads(m) {
        // a store of another size: the slots it overlaps are lost (all of them when that isn't known)
        let store = rmatch(r"(byte|word|dword|qword|xmmword|ymmword) ptr \[rbp(?: ([+-]) (0x[0-9a-f]+))?\]$", ops[0]).map(|w| {
            let at = w.get(3).and_then(|n| parse_int(n.as_str())).unwrap_or(0);
            let size = match &w[1] { "byte" => 1, "word" => 2, "dword" => 4, "qword" => 8, "xmmword" => 16, _ => 32 };
            (if w.get(2).is_some_and(|c| c.as_str() == "-") { -at } else { at }, size)
        });
        d.retain(|p, _| match (p, store) { (Place::Slot(k), Some((at, size))) => !(*k < at + size && at < k + 8), (Place::Slot(_), None) => false, _ => true });
    }
    for r in writes(x) { d.remove(&Place::Reg(r)); }
    if let Some((r, v)) = moved { d.insert(Place::Reg(r), v); }
    for ((at, r), v) in seeds { if *at == x.address { d.insert(Place::Reg(r), v); } }
    d
}

/// The instructions that can run after `ins[k]`.
fn next(s: &Scan, ins: &[Ins], at: &HashMap<u64, usize>, k: usize) -> R<Vec<usize>> {
    let x = &ins[k];
    let mut out = Vec::new();
    if !matches!(x.mnemonic.as_str(), "jmp" | "ret" | "ud2" | "int3") && k + 1 < ins.len() { out.push(k + 1); }
    if x.mnemonic.starts_with('j') && x.op_str.starts_with("0x") { out.extend(parse_int(&x.op_str).and_then(|t| at.get(&(t as u64)))); }
    if x.mnemonic != "jmp" || whole(&x.op_str).is_none() { return Ok(out); }
    // Only the shape of a jump table: lea t, [rip + T]; movsxd o, dword ptr [t + i*4]; add o, t.
    let o = &x.op_str;
    for j in k.saturating_sub(6)..k.saturating_sub(2) {
        let Some(t) = rmatch(r"(r\w+), \[rip \+ (0x[0-9a-f]+)\]$", &ins[j].op_str).filter(|_| ins[j].mnemonic == "lea") else { continue };
        let (t, table) = (t[1].to_string(), ins[j].address + ins[j].size as u64 + parse_int(&t[2]).unwrap_or(0) as u64);
        if ins[j + 1].mnemonic != "movsxd" || rmatch(&format!(r"{o}, dword ptr \[{t} \+ r\w+\*4\]$"), &ins[j + 1].op_str).is_none()
            || !is(&ins[j + 2], "add", &format!("{o}, {t}")) { continue; }
        for e in 0..64 {
            let Some(b) = s.img.bytes(table + 4 * e, 4) else { break };
            let to = table.wrapping_add_signed(i32::from_le_bytes(b.try_into().unwrap()) as i64);
            let Some(&n) = at.get(&to) else { break };
            out.push(n);
        }
        return Ok(out);
    }
    // where it goes is not known: the states after it can't be trusted
    miss!("value flow: the indirect jump at {:#x} is not a jump table", x.address)
}

/// `_value_flow`: what is known before each instruction of `ins`, on every way there: `entry` before the
/// first one, plus `seeds`, values that the instruction at an address puts into a register.
fn flow(s: &Scan, ins: &[Ins], entry: State, seeds: &HashMap<(u64, &'static str), &'static str>) -> R<Vec<Option<State>>> {
    let at: HashMap<u64, usize> = ins.iter().enumerate().map(|(k, x)| (x.address, k)).collect();
    let mut before: Vec<Option<State>> = vec![None; ins.len()];
    if ins.is_empty() { return Ok(before); }
    before[0] = Some(entry);
    let mut work = vec![0];
    while let Some(k) = work.pop() {
        let out = step(&ins[k], before[k].as_ref().unwrap(), seeds);
        for n in next(s, ins, &at, k)? {
            let new = match &before[n] { None => out.clone(), Some(b) => b.iter().filter(|(p, v)| out.get(p) == Some(v)).map(|(p, v)| (*p, *v)).collect() };
            if before[n].as_ref() != Some(&new) { before[n] = Some(new); work.push(n); }
        }
    }
    Ok(before)
}

// ---------------------------------------------------------------- the timer

const PRESENCE_RS: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/client/src\\ops\\presence.rs";

/// 10 minutes in milliseconds, as capstone writes it.
const TEN_MINUTES: &str = "0x927c0";

fn caps(ins: &[Ins]) -> bool { ins.iter().any(|x| (x.mnemonic == "mov" || x.mnemonic == "cmp") && x.op_str.ends_with(&format!(", {TEN_MINUTES}"))) }

/// threshold(): min(AFK timeout * 1000, 10 min), with one `imul rcx, .., 1000` and `cmovb rax, rcx`
/// before the first ret after it.
fn is_threshold(ins: &[Ins]) -> bool {
    let muls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "imul" && ins[k].op_str.ends_with(", 0x3e8")).collect();
    let [k] = muls[..] else { return false };
    if !ins[k].op_str.starts_with("rcx, ") || !caps(ins) { return false; }
    let Some(ret) = ins[k..].iter().position(|x| x.mnemonic == "ret") else { return false };
    ins[k..k + ret].iter().any(|x| is(x, "cmovb", "rax, rcx"))
}

#[derive(Clone, Copy)]
struct Spawn { site: u64, vtable: u64, poll: u64, size: u64, off: u64 }

/// `mov qword ptr [rbp - X], value`: (-X, value).
fn stored(x: &Ins) -> Option<(i64, String)> {
    if x.mnemonic != "mov" { return None; }
    let m = rmatch(r"qword ptr \[rbp - (0x[0-9a-f]+)\], (\S+)$", &x.op_str)?;
    Some((-parse_int(&m[1])?, m[2].to_string()))
}

/// Each boxed spawn in `ins` (`lea rdx, [rbp - Y]; mov r8d, N`, the copy, then `lea r9, [rip + V]`, V =
/// {drop, N, 8, poll}) whose future holds `value` in a stack slot stored before its copy.
fn spawns(s: &Scan, ins: &[Ins], value: &str) -> R<Vec<Spawn>> {
    let mut out = Vec::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "lea" || rmatch(r"r9, \[rip \+ 0x[0-9a-f]+\]$", &x.op_str).is_none() { continue; }
        let Some(vtable) = rip_target(x) else { continue };
        let Some(w) = s.words(vtable, 4) else { continue };
        let (n, poll) = (w[1], w[3].wrapping_sub(s.img.base()));
        if w[2] != 8 || !(0x20..=0x1000).contains(&n) { continue; }
        let mut copy = None;
        for j in k.saturating_sub(16)..k {
            let Some(m) = rmatch(r"rdx, \[rbp - (0x[0-9a-f]+)\]$", &ins[j].op_str).filter(|_| ins[j].mnemonic == "lea") else { continue };
            if ins[j + 1..ins.len().min(j + 3)].iter().any(|y| y.op_str == format!("r8d, {n:#x}")) { copy = parse_int(&m[1]).map(|y| (j, -y)); }
        }
        let Some((j, from)) = copy else { continue };
        // a helper's argument has to be untouched from its entry to the store
        let end = if value == "rdx" { ins[..j].iter().position(|y| writes(y).contains("rdx")).map_or(j, |w| w + 1) } else { j };
        let offs: BTreeSet<i64> = ins[..end].iter().filter_map(stored).filter(|y| y.1 == value).map(|y| y.0 - from)
            .filter(|o| (0..n as i64).contains(o) && o % 8 == 0).collect();
        if offs.len() > 1 { miss!("idle_timer: the spawn at {:#x} holds {value} at {offs:x?}", x.address); }
        if let Some(&off) = offs.first() { out.push(Spawn { site: x.address, vtable, poll, size: n, off: off as u64 }); }
    }
    Ok(out)
}

/// The presence update spawns a timer future that holds the idle timeout in milliseconds, 10 minutes.
/// Each time it is polled it compares the time since the last input with it. threshold() is the AFK
/// side and is left alone; that the poll calls it ties the poll to presence.rs.
pub fn timer(s: &Scan) -> R<Arc<Timer>> {
    s.memo("_idle_timer", || {
        let funcs: BTreeSet<u64> = s.location_funcs_any(PRESENCE_RS);
        if funcs.is_empty() { miss!("idle_timer: no presence.rs functions"); }
        let mut code = Vec::new();
        for &f in &funcs { code.push((f, s.lx_body(f, None)?)); }
        let threshold = one(code.iter().filter(|c| is_threshold(&c.1)).map(|c| c.0), "idle_timer: threshold() (afk * 1000, capped at 10 min)")?;
        let mut found = Vec::new();
        for (f, ins) in &code {
            if *f == threshold || !caps(ins) { continue; }
            found.extend(spawns(s, ins, TEN_MINUTES)?);
            for g in ins.iter().filter_map(callee).filter(|&g| g != threshold && s.lx_fn(g).is_some_and(|r| r.0 == g)) {
                let helper = s.lx_body(g, None)?;
                if helper.len() < 400 { found.extend(spawns(s, &helper, "rdx")?); }
            }
        }
        let kinds: BTreeSet<_> = found.iter().map(|x| (x.vtable, x.poll, x.size, x.off)).collect();
        if kinds.len() != 1 { miss!("idle_timer: expected one timer future, found {:x?}", kinds.iter().map(|k| (k.0, k.1, k.3)).collect::<Vec<_>>()); }
        let (vtable, poll, _, off) = kinds.into_iter().next().unwrap();
        // every use of the vtable is one of these spawns
        let sites: BTreeSet<u64> = found.iter().map(|x| x.site).collect();
        let refs: BTreeSet<u64> = s.refs(vtable).into_iter().collect();
        let within = |v: &BTreeSet<u64>| -> R<BTreeSet<u64>> { v.iter().map(|&a| Ok(s.func_of(a)?.0)).collect() };
        if refs.len() != sites.len() || within(&refs)? != within(&sites)? {
            miss!("idle_timer: the timer's vtable {vtable:#x} is used at {refs:x?}, the spawns found are at {sites:x?}");
        }
        let ins = s.lx_body(poll, None)?;
        if !ins.iter().any(|x| callee(x) == Some(threshold)) { miss!("idle_timer: the timer's poll {poll:#x} does not call threshold() {threshold:#x}"); }
        // The field is read through self (rcx at the entry, wherever the poll keeps it), and that value
        // compared with the time since the last input: `cmp elapsed, timeout; adc state, 1`.
        let entry = State::from([(Place::Reg("rcx"), "self")]);
        let field = if off == 0 { r"(r\w+), qword ptr \[(r\w+)\]$".to_string() } else { format!(r"(r\w+), qword ptr \[(r\w+) \+ {off:#x}\]$") };
        let known = flow(s, &ins, entry.clone(), &HashMap::new())?;
        let mut reads = HashMap::new();
        for (x, st) in ins.iter().zip(&known) {
            let (Some(st), "mov", Some(m)) = (st, x.mnemonic.as_str(), rmatch(&field, &x.op_str)) else { continue };
            let (Some(to), Some(from)) = (reg64(&m[1]), reg64(&m[2])) else { continue };
            if st.get(&Place::Reg(from)) == Some(&"self") { reads.insert((x.address, to), "timeout"); }
        }
        if reads.is_empty() { miss!("idle_timer: the timer's poll {poll:#x} never reads the field at {off:#x} through self"); }
        let known = flow(s, &ins, entry, &reads)?;
        let is_timeout = |st: &State, op: &str| reg64(op).is_some_and(|r| st.get(&Place::Reg(r)) == Some(&"timeout"));
        let compares = ins.windows(2).zip(&known).any(|(w, st)| {
            let (Some(st), "cmp", [a, b]) = (st, w[0].mnemonic.as_str(), &operands(&w[0])[..]) else { return false };
            is_timeout(st, b) && whole(a).is_some() && !is_timeout(st, a) && w[1].mnemonic == "adc" && rmatch(r"\w+, 1$", &w[1].op_str).is_some()
        });
        if !compares { miss!("idle_timer: the timer's poll {poll:#x} reads the field at {off:#x} but never compares the elapsed time with it"); }
        Ok(Timer { poll, off })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(mnemonic: &str, op: &str) -> Ins { Ins { address: 0x1000, size: 4, mnemonic: mnemonic.into(), op_str: op.into() } }
    fn after(x: &Ins, st: &[(Place, &'static str)]) -> Vec<Place> { step(x, &st.iter().copied().collect(), &HashMap::new()).into_keys().collect() }

    #[test]
    fn what_an_instruction_writes() {
        let w = |m, o| writes(&ins(m, o)).into_iter().collect::<Vec<_>>();
        assert_eq!(w("mov", "eax, dword ptr [rcx]"), ["rax"]);
        assert_eq!(w("cmp", "rax, rcx"), [""; 0]);
        assert_eq!(w("test", "al, al"), [""; 0]);
        assert_eq!(w("mov", "qword ptr [rbp - 0x10], rax"), [""; 0]);
        assert_eq!(w("imul", "rcx"), ["rax", "rcx", "rdx"]);
        assert_eq!(w("xchg", "rbx, r9"), ["r9", "rbx"]);
        assert_eq!(w("lock cmpxchg", "qword ptr [rcx], rdx"), ["rax", "rdx"]);
        assert_eq!(w("call", "0x2000"), ["r10", "r11", "r8", "r9", "rax", "rcx", "rdx"]);
        assert_eq!(w("pop", "rbp"), ["rbp"]);
    }

    #[test]
    fn a_value_moves_with_a_mov_and_is_lost_on_another_write() {
        let (rcx, rsi, at) = (Place::Reg("rcx"), Place::Reg("rsi"), Place::Slot(-0x10));
        assert_eq!(after(&ins("mov", "rsi, rcx"), &[(rcx, "self")]), [rcx, rsi]);
        assert_eq!(after(&ins("mov", "esi, ecx"), &[(rcx, "self"), (rsi, "x")]), [rcx]);
        assert_eq!(after(&ins("mov", "qword ptr [rbp - 0x10], rcx"), &[(rcx, "self")]), [rcx, at]);
        assert_eq!(after(&ins("mov", "rsi, qword ptr [rbp - 0x10]"), &[(at, "self")]), [rsi, at]);
        assert!(after(&ins("movups", "xmmword ptr [rbp - 0x18], xmm0"), &[(at, "self")]).is_empty());
        assert_eq!(after(&ins("movups", "xmmword ptr [rbp - 0x20], xmm0"), &[(at, "self")]), [at]);
        assert_eq!(after(&ins("call", "0x2000"), &[(rcx, "self"), (rsi, "self"), (at, "self")]), [rsi, at]);
    }
}
