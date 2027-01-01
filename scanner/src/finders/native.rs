//! Ports `_linux_native` (phxpatch.py): the native settings page builders (LINUX_NATIVE_NAMES).
//! What runtime/ui/native_page.cpp builds Cinder's settings pages from, on Linux: GPUI's Div
//! builders and Discord's Switch, Button and Select, plus the text field parts
//! (`_linux_native_text`). See the Python docstrings for the why of each search.
use super::themes::lx_locations;
use super::util::{find_bytes, par_map, par_map_by, bre, esc, le32, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::hash::Hash;
use std::sync::Arc;

pub struct Native {
    syms: Vec<(&'static str, u64)>,
    fields: Fields,
    /// `cache["_text_error"]`: why the optional text field parts were not found.
    text_error: Option<String>,
    /// `cache["_alone"]`: symbols nothing else depends on that were not found, and why.
    alone: Vec<(&'static str, Miss)>,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let n = find(s)?;
    if let Some(&(_, v)) = n.syms.iter().find(|p| p.0 == name) { return Ok(v); }
    if let Some((_, e)) = n.alone.iter().find(|p| p.0 == name) { return Err(e.clone()); }
    // Python raises KeyError here (the text part failed); report its error instead.
    match &n.text_error {
        Some(e) => Err(Miss::Error(e.clone())),
        None => Err(Miss::Error(format!("_linux_native has no {name}"))),
    }
}

/// `_linux_native(img)["fields"]`.
pub fn fields(s: &Scan) -> R<Fields> { Ok(find(s)?.fields.clone()) }

/// `_linux_native(img)`: found once per scan, its error remembered too.
pub fn find(s: &Scan) -> R<Arc<Native>> {
    s.memo("_linux_native", || search(s))
}

/// An insertion-ordered `collections.Counter`.
struct Counter<K> { order: Vec<K>, n: HashMap<K, usize> }

impl<K: Hash + Eq + Clone> Counter<K> {
    fn new() -> Self { Counter { order: Vec::new(), n: HashMap::new() } }
    fn add(&mut self, k: K) {
        let c = self.n.entry(k.clone()).or_insert(0);
        if *c == 0 { self.order.push(k); }
        *c += 1;
    }
    fn get(&self, k: &K) -> usize { self.n.get(k).copied().unwrap_or(0) }
    fn is_empty(&self) -> bool { self.order.is_empty() }
    fn len(&self) -> usize { self.order.len() }
    /// `most_common()`: by count, ties in insertion order (stable).
    fn most_common(&self) -> Vec<(K, usize)> {
        let mut v: Vec<(K, usize)> = self.order.iter().map(|k| (k.clone(), self.n[k])).collect();
        v.sort_by(|a, b| b.1.cmp(&a.1));
        v
    }
}

/// Python's `max(items, key=key)`: the first maximal item.
fn pymax<T: Copy, K: Ord>(items: impl IntoIterator<Item = T>, key: impl Fn(T) -> K) -> Option<T> {
    let mut best: Option<(T, K)> = None;
    for x in items {
        let k = key(x);
        if best.as_ref().map_or(true, |b| k > b.1) { best = Some((x, k)); }
    }
    best.map(|b| b.0)
}

/// `max(items, key=key)` over a Python set, whose order among equal keys is the set's hash order,
/// not one this port can repeat: the one item with the greatest key (None for no items), or a
/// miss naming two that tie for it, rather than a silent pick that may not be Python's.
fn max_unique<T: Copy + std::fmt::LowerHex, K: Ord + std::fmt::Display>(
    items: impl IntoIterator<Item = T>, key: impl Fn(T) -> K, what: &str,
) -> R<Option<T>> {
    let (mut best, mut tie): (Option<(T, K)>, Option<T>) = (None, None);
    for x in items {
        let k = key(x);
        match best.as_ref().map(|b| k.cmp(&b.1)) {
            None | Some(std::cmp::Ordering::Greater) => { best = Some((x, k)); tie = None; }
            Some(std::cmp::Ordering::Equal) => { tie.get_or_insert(x); }
            Some(std::cmp::Ordering::Less) => {}
        }
    }
    if let (Some((b, k)), Some(t)) = (&best, tie) { miss!("{what}: {b:#x} and {t:#x} tie with {k} each"); }
    Ok(best.map(|b| b.0))
}

/// Python's `d[a:b]` (negative indices count from the end; out-of-range ones are clamped).
fn pyslice(d: &[u8], a: i64, b: i64) -> &[u8] {
    let n = d.len() as i64;
    let norm = |i: i64| if i < 0 { (i + n).max(0) } else { i.min(n) };
    let (a, b) = (norm(a), norm(b));
    if a >= b { &d[0..0] } else { &d[a as usize..b as usize] }
}

/// `int.from_bytes(raw, "little", signed=True)` for up to 8 bytes.
fn from_le_signed(raw: &[u8]) -> i64 {
    if raw.is_empty() { return 0; }
    let mut v: u64 = 0;
    for (i, &b) in raw.iter().enumerate() { v |= (b as u64) << (8 * i); }
    let bits = 8 * raw.len() as u32;
    if bits < 64 && v & (1 << (bits - 1)) != 0 { (v as i64) - (1i64 << bits) } else { v as i64 }
}

fn contains(hay: &[u8], needle: &[u8]) -> bool { memchr::memmem::find(hay, needle).is_some() }

/// Python's `hex(n)` / `f"{n:#x}"` for any sign.
fn pyhex(n: i64) -> String { if n < 0 { format!("-{:#x}", -n) } else { format!("{n:#x}") } }

/// `int(s, 0)` for capstone's immediates ("0x1f" or "12").
fn int0(s: &str) -> Option<i64> {
    if s.starts_with("0x") { parse_int(s) } else { s.parse().ok() }
}

/// `call_target(img, rva)`: target of the rel32 call/jmp (or GOT call) at rva, or None.
fn call_target(s: &Scan, rva: u64) -> Option<u64> {
    let op = s.img.byte(rva)?;
    if op == 0xFF { return s.img.got_target(rva); }
    if op != 0xE8 && op != 0xE9 { return None; }
    let raw = s.img.read(rva + 1, 4);
    Some((rva as i64 + 5 + from_le_signed(&raw)) as u64)
}

/// `_lx_moves(ins, size)`: a move of `size` bytes, `mov edx, size` before memcpy.
fn lx_moves(ins: &[Ins], size: i64) -> bool {
    let want = format!("edx, {}", pyhex(size));
    ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == want)
}

/// Whether the code at [b, e) may hold `mov edx, size`, to skip disassembling what `lx_moves`
/// would reject: every encoding of it (BA or C7 C2, with any prefix) ends in the 32-bit
/// immediate. True when the bytes are not in the file, so that the disassembly raises as before.
fn may_move(s: &Scan, b: u64, e: u64, size: i64) -> bool {
    let Ok(imm) = i32::try_from(size).map(|v| v as u32).or_else(|_| u32::try_from(size)) else { return true };
    match s.img.bytes(b, e.wrapping_sub(b)) {
        Some(code) => memchr::memmem::find(code, &imm.to_le_bytes()).is_some(),
        None => true,
    }
}

/// `lx_moves(&s.lx_body(f, limit)?, size)`, without disassembling bodies `may_move` rules out.
fn body_moves(s: &Scan, f: u64, limit: Option<u64>, size: i64) -> R<bool> {
    let (b, e) = s.func_of(f)?;
    let e = limit.map_or(e, |l| e.min(b + l));
    Ok(may_move(s, b, e, size) && lx_moves(&s.disasm(b, e)?, size))
}

/// `_lx_most_called(img, cands, what)`: the candidate with the most callers (lowest on ties).
fn lx_most_called(s: &Scan, cands: impl IntoIterator<Item = u64>, what: &str) -> R<u64> {
    let set: BTreeSet<u64> = cands.into_iter().collect();
    if set.is_empty() { miss!("{what}: not found"); }
    Ok(pymax(set.iter().copied(), |f| s.lx_ncallers(f)).unwrap())
}

const OPTION_NEW: &str = "ui_select_option_new_str";

/// `_lx_takes_two_strs(ins)`: whether a SelectOption constructor has the arguments Cinder passes
/// (SelOptNewStr in native_page.cpp: out rdi, value rsi and rdx, label rcx and r8). It keeps the
/// label's length from r8 and hands it on as a &str's length, in rdx. Its twin for a label that is a
/// SharedString already takes a pointer to that in rcx, and would read Cinder's text as one.
fn takes_two_strs(body: &[Ins]) -> bool {
    body.iter().take(20).filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", r8"))
        .any(|len| body.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rdx, {len}")))
}

/// `_lx_code(ins)`: a function's code without what differs between two copies of it: its own
/// address in jumps, and distances to data. Calls keep their targets.
fn code_of(body: &[Ins]) -> Vec<String> {
    let start = body.first().map_or(0, |x| x.address);
    body.iter().map(|x| match parse_int(&x.op_str) {
        Some(to) if x.mnemonic != "call" && x.op_str.starts_with("0x") => format!("{} +{:#x}", x.mnemonic, (to as u64).wrapping_sub(start)),
        _ if x.op_str.contains("[rip") => format!("{} [rip]", x.mnemonic),
        _ => format!("{} {}", x.mnemonic, x.op_str),
    }).collect()
}

/// `_lx_one_function(cands, what)`: of candidates (address, code, callers) the most called one, when
/// all of them are copies of one function (generic code is compiled more than once). Otherwise a
/// miss: how often a function is called says nothing about which one it is.
fn one_function(cands: Vec<(u64, Vec<String>, usize)>, what: &str) -> R<u64> {
    if cands.is_empty() { miss!("{what}: not found"); }
    let kinds: BTreeSet<&Vec<String>> = cands.iter().map(|c| &c.1).collect();
    if kinds.len() > 1 { miss!("{what}: {} different functions fit", kinds.len()); }
    let by_address: BTreeSet<(u64, usize)> = cands.into_iter().map(|c| (c.0, c.2)).collect();   // the lowest on a tie
    Ok(pymax(by_address, |c| c.1).unwrap().0)
}

/// `_lx_to_return(ins)`: a function's instructions up to its first return: what it does when nothing
/// panics. The cleanup code after it calls each crate's own copies of the drops, so copies of one
/// function differ there. All of it when a jump leads past that return: then code after it runs as well.
fn to_return(ins: &[Ins]) -> &[Ins] {
    match ins.iter().position(|x| x.mnemonic == "ret") {
        Some(end) if jumps_stay(&ins[..end], ins[0].address, ins[end].address) => &ins[..=end],
        _ => ins,
    }
}

/// `_lx_jumps_stay(ins, lo, hi)`: whether every jump in ins leads to an address from lo to hi. A jump
/// through a register or a table can lead anywhere.
fn jumps_stay(ins: &[Ins], lo: u64, hi: u64) -> bool {
    ins.iter().filter(|x| x.mnemonic.starts_with('j')).all(|x| x.op_str.starts_with("0x")
        && parse_int(&x.op_str).is_some_and(|to| (lo..=hi).contains(&(to as u64))))
}

/// `_lx_steps(ins, at)`: `code_of` up to the first return, for generic code: a direct call other than
/// ins[at] loses its target, since a crate can call its own copies of the other generic functions. An
/// indirect call keeps its operand, one through the GOT the address of its slot.
fn steps(ins: &[Ins], at: usize) -> Vec<String> {
    let ins = to_return(ins);
    code_of(ins).into_iter().zip(ins).enumerate().map(|(i, (c, x))| {
        if x.mnemonic != "call" || i == at { return c; }
        if x.op_str.starts_with("0x") { return "call".into(); }
        match rip_target(x) { Some(slot) => format!("call [{slot:#x}]"), None => c }
    }).collect()
}

/// `_LX_REGS`: a register's names, the whole one first.
static REGS: [&[&str]; 16] = [
    &["rax", "eax", "ax", "al", "ah"], &["rbx", "ebx", "bx", "bl", "bh"], &["rcx", "ecx", "cx", "cl", "ch"],
    &["rdx", "edx", "dx", "dl", "dh"], &["rsi", "esi", "si", "sil"], &["rdi", "edi", "di", "dil"],
    &["rbp", "ebp", "bp", "bpl"], &["rsp", "esp", "sp", "spl"],
    &["r8", "r8d", "r8w", "r8b"], &["r9", "r9d", "r9w", "r9b"], &["r10", "r10d", "r10w", "r10b"], &["r11", "r11d", "r11w", "r11b"],
    &["r12", "r12d", "r12w", "r12b"], &["r13", "r13d", "r13w", "r13b"], &["r14", "r14d", "r14w", "r14b"], &["r15", "r15d", "r15w", "r15b"],
];
/// `_LX_LOST`: what a call may change.
const LOST: [&str; 9] = ["rax", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11"];

/// The names of a register named whole ("rdx").
fn names_of(reg: &str) -> &'static [&'static str] { REGS.iter().find(|r| r[0] == reg).copied().unwrap_or(&[]) }

/// The number a word starts with a digit of (`int(word, 0)`), if it does.
fn number(word: &str) -> Option<i64> { if word.starts_with(|c: char| c.is_ascii_digit()) { int0(word) } else { None } }

/// `_lx_sets(x, reg)`: whether an instruction writes a register (named whole: "rdx"), a part of it, or
/// may do so.
fn sets(x: &Ins, reg: &str) -> bool {
    let m = x.mnemonic.rsplit(' ').next().unwrap_or("");
    let ops: Vec<&str> = x.op_str.split(',').map(str::trim).collect();
    let names = names_of(reg);
    if m == "call" { return LOST.contains(&reg); }
    if m.starts_with('j') || matches!(m, "cmp" | "test" | "push" | "bt" | "ret" | "nop") { return false; }
    if names.contains(&ops[0]) { return true; }
    if matches!(m, "xchg" | "xadd" | "cmpxchg") && (names.contains(&ops[ops.len() - 1]) || reg == "rax") { return true; }
    if x.op_str.contains("es:[") { return matches!(reg, "rcx" | "rsi" | "rdi"); }   // movs, stos and the like
    if matches!(m, "mul" | "div" | "idiv" | "cqo" | "cdq" | "cwd" | "rdtsc" | "rdtscp" | "xgetbv") || m == "imul" && ops.len() == 1 {
        return matches!(reg, "rax" | "rdx") || m == "rdtscp" && reg == "rcx";
    }
    m == "cpuid" && matches!(reg, "rax" | "rbx" | "rcx" | "rdx") || matches!(m, "cdqe" | "cwde" | "cbw") && reg == "rax"
}

/// `_lx_reads(x, reg)`: whether an instruction uses what is in a register, as a value or in an address.
fn reads(x: &Ins, reg: &str) -> bool {
    let m = x.mnemonic.as_str();
    let text = match x.op_str.split_once(',') {
        Some((first, rest)) if !first.contains('[') && matches!(m, "mov" | "movabs" | "lea" | "movzx" | "movsx" | "movsxd") => rest,
        Some((first, rest)) if !first.contains('[') && m == "xor" && first.trim() == rest.trim() => "",
        _ => x.op_str.as_str(),
    };
    text.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| names_of(reg).contains(&w))
}

/// `_lx_memory(op)`: the memory operands of an instruction: (registers, offset, bytes), bytes 1 when
/// not given.
fn memory(op: &str) -> Vec<(Vec<&str>, i64, i64)> {
    let wide = match op.split_once(" ptr").map(|p| p.0.rsplit(' ').next().unwrap_or("")) {
        Some("word") => 2, Some("dword") => 4, Some("qword") => 8,
        Some("xmmword") => 16, Some("ymmword") => 32, Some("zmmword") => 64, _ => 1,
    };
    op.split('[').skip(1).map(|part| {
        let (mut regs, mut offset, mut sign) = (Vec::new(), 0, 1);
        for word in part.split(']').next().unwrap_or("").split(' ') {
            match word {
                "+" => sign = 1,
                "-" => sign = -1,
                _ => match number(word) {
                    Some(n) => offset += sign * n,
                    None => regs.push(word.split('*').next().unwrap_or("")),
                },
            }
        }
        (regs, offset, wide)
    }).collect()
}

/// `_lx_leaves_state(ins, at, end, slot, size)`: whether nothing between the call ins[at] and ins[end]
/// reads or writes the `size` bytes at [rsp + slot] or takes their address: straight, or through a
/// register known to hold an address on the stack. ins[at] returns the address of what it made there in
/// rax.
fn leaves_state(ins: &[Ins], at: usize, end: usize, slot: i64, size: i64) -> bool {
    let state = slot..slot + size;
    let mut known: BTreeMap<&str, i64> = BTreeMap::from([("rsp", 0)]);
    for (i, x) in ins[..end].iter().enumerate() {
        if i > at {
            for (regs, offset, wide) in memory(&x.op_str) {
                let Some(base) = regs.iter().find_map(|r| known.get(r)) else { continue };
                if regs.len() > 1 || base + offset < state.end && base + offset + wide > slot { return false; }
            }
            if x.op_str.contains("es:[") || known.iter().any(|(r, v)| state.contains(v) && reads(x, r)) { return false; }
        }
        if known.len() > 1 && (matches!(x.mnemonic.as_str(), "push" | "pop") || sets(x, "rsp")) { return false; }
        let (to, source) = x.op_str.split_once(", ").unwrap_or((x.op_str.as_str(), ""));
        let value = match x.mnemonic.as_str() {
            "lea" => memory(source).first().filter(|m| m.0.len() == 1).and_then(|m| known.get(m.0[0]).map(|v| v + m.1)),
            "mov" => known.get(source).copied(),
            "add" => known.get(to).zip(number(source)).map(|(v, n)| v + n),
            "sub" => known.get(to).zip(number(source)).map(|(v, n)| v - n),
            _ => None,
        };
        known.retain(|r, _| *r == "rsp" || !sets(x, r));
        if let (Some(v), Some(&r)) = (value, names_of(to).first().filter(|r| **r != "rsp")) { known.insert(r, v); }
        if i == at { known.insert("rax", slot); }
    }
    true
}

/// `_lx_only_makes_field(ins, at)`: whether an App::new::<FieldState> only makes the field; ins[at] is
/// its call of FieldState::new. Cinder passes (out, app, window), FieldNew in native_page.cpp: the
/// third argument has to go on to FieldState::new as it came, and the new state has to go into the
/// entity as it came. Its twins take a pointer to captured values there, or give the state a
/// placeholder or a first text on the way. Code that can't be followed line by line (other jumps than
/// short ones inside a part) is refused.
fn only_makes_field(ins: &[Ins], at: usize) -> bool {
    let before = &ins[..at];
    if before.iter().any(|x| x.mnemonic.starts_with('j')) { return false; }
    let last = |reg: &str| before.iter().rev().find(|x| sets(x, reg)).map(|x| (x.mnemonic.as_str(), x.op_str.as_str()));
    let (Some(("mov", window)), Some(("lea", state))) = (last("rsi"), last("rdi")) else { return false };
    let (Some(kept), Some(state)) = (window.strip_prefix("rsi, "), state.strip_prefix("rdi, ")) else { return false };
    if names_of(kept).is_empty() || LOST.contains(&kept) { return false; }
    let saved: Vec<usize> = (0..at).filter(|&i| sets(&before[i], kept)).collect();
    let [save] = saved[..] else { return false };
    if before[save].mnemonic != "mov" || before[save].op_str != format!("{kept}, rdx") || before[..save].iter().any(|x| sets(x, "rdx")) {
        return false;
    }
    let Some(slot) = state.strip_prefix("[rsp + 0x").and_then(|s| s.strip_suffix(']')).and_then(|n| i64::from_str_radix(n, 16).ok())
    else { return false };
    let moved = format!("rsi, {state}");
    let Some(end) = (at + 1..ins.len()).find(|&i| ins[i].mnemonic == "lea" && ins[i].op_str == moved) else { return false };
    if ins[at..end].iter().any(|x| x.mnemonic == "ret") || !jumps_stay(&ins[at..end], ins[at + 1].address, ins[end].address) { return false; }
    let size = ins[end..].iter().take(4).filter(|x| x.mnemonic == "mov")
        .find_map(|x| x.op_str.strip_prefix("edx, ").filter(|n| n.starts_with("0x")).and_then(parse_int)).unwrap_or(0);
    size > 0 && leaves_state(ins, at, end, slot, size)
}

/// `_lx_location_arg(ins, at)`: the address that the call ins[at] gets as its second argument when it is
/// one in the program's data (`lea rsi, [rip + ..]`, a &'static Location).
fn location_arg(ins: &[Ins], at: usize) -> Option<u64> {
    let x = ins[..at].iter().rev().find(|x| sets(x, "rsi"))?;
    if x.mnemonic == "lea" && x.op_str.starts_with("rsi, [rip") { rip_target(x) } else { None }
}

/// The function around a call site if it is under 0x100 bytes and moves a 0x88-byte value (a
/// Div::child::<T> for some T): the test of the `Div::child` loops.
fn small_mover(s: &Scan, site: u64) -> R<Option<u64>> {
    let Some(fe) = s.lx_fn(site) else { return Ok(None) };
    Ok((fe.1 - fe.0 < 0x100 && may_move(s, fe.0, fe.1, 0x88) && lx_moves(&s.disasm(fe.0, fe.1)?, 0x88)).then_some(fe.0))
}

/// `_lx_rc_slot(img, size, what)`: offset of the Rc<dyn Fn> slot Phoenix's setters fill most often
/// on a value of `size` bytes.
fn lx_rc_slot(s: &Scan, size: i64, what: &str) -> R<i64> {
    let d = s.img.text_bytes();
    let mut c: Counter<i64> = Counter::new();
    let mut tail = vec![0xBAu8];
    tail.extend_from_slice(&le32(size, what)?);
    for &(a, end) in rc_setters(s).iter() {
        if a < size && contains(&d[end..(end + 8).min(d.len())], &tail) {
            c.add(a);
        }
    }
    if c.is_empty() { miss!("{what}: no Rc setter on a {}-byte value", pyhex(size)); }
    let mc = c.most_common();
    let (slot, n) = mc[0];
    if mc.len() > 1 && mc[1].1 * 4 > n {
        miss!("{what}: slots {} ({n}) and {} ({}) are close", pyhex(slot), pyhex(mc[1].0), mc[1].1);
    }
    Ok(slot)
}

/// The stores lx_rc_slot counts, the same for every size: (slot offset, match end) of each match
/// of its pattern whose two offsets are 8 apart, in .text order. Found once (the Button and the
/// Select each ask).
fn rc_setters(s: &Scan) -> Arc<Vec<(i64, usize)>> {
    s.memo("_native/rc_setters", || {
        let d = s.img.text_bytes();
        let pat = r"[\x48\x4c]\x89[\x83\x8b\x93\x9b\xa3\xab\xb3\xbb](....)\x48\x8d\x05....\x48\x89\x83(....)";
        // Fixed length (21 bytes): the captures are bytes 3..7 and the last 4, sliced from the
        // matches (the same as the captures, and much faster).
        Ok(find_bytes(s.img.pool(), pat, d).into_iter().filter_map(|(start, end)| {
            let a = u32::from_le_bytes(d[start + 3..start + 7].try_into().unwrap()) as i64;
            let b = u32::from_le_bytes(d[end - 4..end].try_into().unwrap()) as i64;
            (b == a + 8).then_some((a, end))
        }).collect())
    }).unwrap()
}

/// `_lx_type_into_any(img, type_name, what)`: (into_any, size), the short AnyElement::new::<T>
/// that names T, moves the T in and calls what makes an AnyElement of it. 2.0.102305 has a second function like that
/// for a Button, which calls nothing: it only moves the Button into the larger element.
fn lx_type_into_any(s: &Scan, type_name: &str, what: &str) -> R<(u64, i64)> {
    let mut found = Vec::new();
    for (f, e) in s.funcs_referencing(type_name)? {
        if e - f > 0xa0 { continue; }
        let ins = s.disasm(f, e)?;
        let size = ins.iter().find(|x| x.mnemonic == "mov" && rmatch(r"^edx, 0x[0-9a-f]+$", &x.op_str).is_some())
            .map(|x| parse_int(x.op_str.split(", ").nth(1).unwrap()).unwrap());
        if let Some(sz) = size.filter(|_| !s.lx_direct(&ins).is_empty()) { found.push((f, sz)); }
    }
    if found.len() != 1 { miss!("{what}: expected 1 short into_any naming {type_name}, found {}", found.len()); }
    Ok(found[0])
}

/// Python's `S` (name -> rva, in insertion order) and `F` (fields, dict order).
#[derive(Clone)]
struct Out { s: Vec<(&'static str, u64)>, f: Fields }

impl Out {
    fn new() -> Out { Out { s: Vec::new(), f: Vec::new() } }
    fn sym(&mut self, k: &'static str, v: u64) {
        match self.s.iter_mut().find(|p| p.0 == k) { Some(p) => p.1 = v, None => self.s.push((k, v)) }
    }
    fn field(&mut self, k: &str, v: i64) {
        match self.f.iter_mut().find(|p| p.0 == k) { Some(p) => p.1 = v, None => self.f.push((k.to_string(), v)) }
    }
    /// `other`'s symbols and fields after these, in its order.
    fn extend(&mut self, other: &Out) {
        for &(k, v) in &other.s { self.sym(k, v); }
        for (k, v) in &other.f { self.field(k, *v); }
    }
}

/// The search in parts, in Python's order: each part one stretch of `_linux_native_find`, a memo
/// cell computed once by whichever thread asks first. `search` asks for them in order, so its
/// result, and the error it stops at, are the sequential search's; the scan also starts the
/// parts (`PARTS`) on threads of their own, so they are ready, or under way, when it asks. A part
/// started early that misses (or panics) is only reported if `search` gets to it, as in Python.
/// A part that uses another's results asks for that part first.
/// (name, what runs), longest first: the order the scan starts them in, right after the native
/// chain and before every other group, so the longest ones are not left for last.
pub const PARTS: &[(&str, fn(&Scan))] = &[
    ("text", |s| { let _ = part_text(s); }),
    ("switch", |s| { let _ = part_switch_setters(s); let _ = part_row(s); }),
    ("select", |s| { let _ = part_select(s); }),
    ("button", |s| { let _ = part_button(s); }),
    ("kids", |s| { let _ = part_kids(s); }),
    ("gap", |s| { let _ = part_gap(s); }),
];

/// `_linux_native_find(img, cache)`.
fn search(s: &Scan) -> R<Native> {
    let mut o = Out::new();
    for part in [part_flex, part_div, part_gap, part_spacing, part_kids, part_switch, part_switch_setters] {
        o.extend(&*part(s)?);
    }
    let (row, row_misses) = &*part_row(s)?;
    o.extend(row);
    // A tie in the Button's style fields is noted here, once the search gets to the Button: the
    // part may have run early, while a part before it misses.
    let (button, tie) = &*part_button(s)?;
    o.extend(button);
    if let Some(t) = tie { s.note("fields", t); }
    let (select, option_error) = &*part_select(s)?;
    o.extend(select);
    // Text fields are optional: without them the pages just have no search box or text options.
    let (t, text_error) = &*part_text(s)?;
    o.extend(t);
    if text_error.is_some() { o.field("ui_text_error", 1); }
    let mut alone = row_misses.clone();
    alone.extend(option_error.clone().map(|e| (OPTION_NEW, Miss::Error(e))));
    Ok(Native { syms: o.s, fields: o.f, text_error: text_error.clone(), alone })
}

/// Div::flex / flex_col: `mov rax, [div + 8]; mov rax, [rax + box]; mov byte [rax + 0x277|0x278], 1`.
fn part_flex(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/flex", || {
        let mut o = Out::new();
        let style_setter = |field: &str, what: &str| -> R<(u64, i64)> {
            let hits = s.lx_scan(&format!(r"\x48\x8b\x80(..)\x00\x00\xc6\x80{field}\x00\x00\x01"), Some(0x100), None);
            let mut kept = BTreeMap::new();
            for (f, v) in hits {
                if body_moves(s, f, None, 0x88)? { kept.insert(f, v); }
            }
            let f = one(kept.keys().copied(), what)?;
            let raw = s.img.read(kept[&f][0] + 3, 2);
            Ok((f, u16::from_le_bytes([raw[0], raw[1]]) as i64))
        };
        let (flex, bx) = style_setter(r"\x77\x02", "ui_flex")?;
        let (flex_col, bx2) = style_setter(r"\x78\x02", "ui_flex_col")?;
        o.sym("ui_flex", flex);
        o.sym("ui_flex_col", flex_col);
        if bx != bx2 { miss!("ui_flex: style box {} vs {}", pyhex(bx), pyhex(bx2)); }
        o.field("ui_style_box", bx);
        Ok(o)
    })
}

/// A symbol a part found (a part asks for another's by name).
fn got(o: &Out, k: &str) -> u64 { o.s.iter().find(|p| p.0 == k).expect("the part found it").1 }
/// A field a part found.
fn field(o: &Out, k: &str) -> i64 { o.f.iter().find(|p| p.0 == k).expect("the part found it").1 }

/// Whether `ins` makes the box a Div's style lies in: it allocates N bytes and moves N bytes, and the style, which
/// Div::flex finds at `style_box` in the box, fits in. What only changes a Div moves the Div itself, 0x88 bytes.
fn makes_style_box(ins: &[Ins], style_box: i64) -> bool {
    let sizes = |reg: &str| -> BTreeSet<i64> {
        ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| int0(x.op_str.strip_prefix(reg)?)).collect()
    };
    sizes("edi, ").intersection(&sizes("edx, ")).any(|&n| n > style_box)
}

/// div(out, &Location): the call right before most Div::flex calls, and the one that makes the box with the style.
fn part_div(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/div", || {
        let part = part_flex(s)?;
        let (flex, style_box) = (got(&part, "ui_flex"), field(&part, "ui_style_box"));
        let mut o = Out::new();
        let mut c: Counter<u64> = Counter::new();
        let sites: Vec<u64> = s.lx_callers(flex).into_iter().take(3000).collect();
        for prev in par_map(s.img.pool(), &sites, |&site| s.disasm(site - 0x40, site).map(|ins| s.lx_direct(&ins).last().copied())) {
            if let Some(p) = prev? { c.add(p); }
        }
        // Not the setters in between (`div().w_full().flex()`): those give their Div on, 0x88 bytes of it. 2.0.102305
        // calls one of them right before flex() a third as often as div().
        let mut mc = Vec::new();
        for (f, n) in c.most_common() {
            if mc.len() == 2 { break; }
            if !body_moves(s, f, None, 0x88).unwrap_or(false) { mc.push((f, n)); }
        }
        // Python: unpacking most_common(2) raises ValueError with fewer than two; a miss here.
        if mc.len() < 2 || mc[0].1 < 3 * mc[1].1 { miss!("ui_div: no clear call before Div::flex"); }
        let div = mc[0].0;
        if !makes_style_box(&s.lx_body(div, None)?, style_box) { miss!("ui_div {div:#x}: does not make the box with a Div's style"); }
        o.sym("ui_div", div);
        Ok(o)
    })
}

/// items_center / gap: style_mut(div) then a store, then the 0x88-byte move.
fn part_gap(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/gap", || {
        let mut o = Out::new();
        let mut ic = Vec::new();
        let fs: Vec<u64> = s.lx_scan(r"\xc6\x80\x79\x02\x00\x00\x04", Some(0x80), None).into_keys().collect();
        for (&f, ok) in fs.iter().zip(par_map(s.img.pool(), &fs, |&f| body_moves(s, f, None, 0x88))) {
            if ok? { ic.push(f); }
        }
        let items_center = lx_most_called(s, ic, "ui_items_center")?;
        o.sym("ui_items_center", items_center);
        let Some(&style_mut) = s.lx_direct(&s.lx_body(items_center, None)?).first() else {
            miss!("ui_items_center: no calls") // Python: IndexError
        };
        let mut gap = Vec::new();
        let fs: Vec<u64> = s.lx_scan(r"\x48\x89.\xb8\x01\x00\x00\x48\x89.\xc0\x01\x00\x00", Some(0x80), None).into_keys().collect();
        let oks = par_map(s.img.pool(), &fs, |&f| -> R<bool> {
            let (b, e) = s.func_of(f)?;
            if !may_move(s, b, e, 0x88) { return Ok(false); }
            let body = s.disasm(b, e)?;
            Ok(s.lx_direct(&body).contains(&style_mut) && lx_moves(&body, 0x88))
        });
        for (&f, ok) in fs.iter().zip(oks) {
            if ok? { gap.push(f); }
        }
        o.sym("ui_gap", lx_most_called(s, gap, "ui_gap")?);
        Ok(o)
    })
}

/// spacing(token) -> f32: `push rax; movzx eax, dil; cvtsi2ss xmm0, eax`, scaled by a thread local.
fn part_spacing(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/spacing", || {
        let mut o = Out::new();
        let (d, t0) = (s.img.text_bytes(), s.img.text.0);
        let sp: Vec<u64> = find_bytes(s.img.pool(), &esc(b"\x50\x40\x0f\xb6\xc7\xf3\x0f\x2a\xc0"), d).into_iter().map(|m| t0 + m.0 as u64).collect();
        o.sym("ui_spacing", one(sp, "ui_spacing")?);
        Ok(o)
    })
}

/// Div::child::<T>(out, parent, child): into_any::<T>, push onto [parent + 0x40], move 0x88.
fn part_kids(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/kids", || {
        let mut o = Out::new();
        let (d, t0) = (s.img.text_bytes(), s.img.text.0);
        let mut pc: Counter<u64> = Counter::new();
        for m in bre(r"\x48\x8d\x7b\x40\x48\x89\xe6(?:\xe8|\xff\x15)").find_iter(d) {
            if let Some(t) = call_target(s, t0 + m.start() as u64 + 7) {
                if t != 0 { pc.add(t); }
            }
        }
        if pc.is_empty() { miss!("ui_child_div: no Div child push"); }
        let push = pc.most_common()[0].0;
        let mut kids: Vec<(u64, Vec<u64>)> = Vec::new(); // dict: first position kept
        let kid = |&site: &u64| -> R<Option<(u64, Vec<u64>)>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0xa0 || !may_move(s, fe.0, fe.1, 0x88) { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let calls = s.lx_direct(&ins);
            Ok(calls.iter().position(|&t| t == push).filter(|&i| lx_moves(&ins, 0x88) && i >= 1).map(|i| (fe.0, calls[..i].to_vec())))
        };
        for r in par_map(s.img.pool(), &s.lx_callers(push), kid) {
            if let Some((f, v)) = r? {
                match kids.iter_mut().find(|k| k.0 == f) { Some(k) => k.1 = v, None => kids.push((f, v)) }
            }
        }
        let intos: BTreeSet<u64> = kids.iter().map(|k| *k.1.last().unwrap()).collect();
        let mut div_any = Vec::new();
        for &t in &intos {
            if body_moves(s, t, Some(0x80), 0x88)? { div_any.push(t); }
        }
        let div_into_any = one(div_any, "ui_div_into_any")?;
        o.sym("ui_div_into_any", div_into_any);
        o.sym("ui_child_div", lx_most_called(s, kids.iter().filter(|k| k.1 == [div_into_any]).map(|k| k.0), "ui_child_div")?);
        // child::<String> converts to a SharedString, then calls child::<SharedString>'s into_any.
        let str_any = one(kids.iter().filter(|k| k.1.len() == 2 && k.1[1] != div_into_any).map(|k| k.1[1]),
                          "ui_child_str (into_any of a SharedString)")?;
        o.sym("ui_child_str", lx_most_called(s, kids.iter().filter(|k| k.1 == [str_any]).map(|k| k.0), "ui_child_str")?);

        // child::<AnyElement>: copy the 0x20-byte element, push it onto the Div itself, move 0x88.
        let ident = b"\x48\x89\xf8\x0f\x10\x06\x0f\x10\x4e\x10\x0f\x11\x4f\x10\x0f\x11\x07\xc3";
        let idents: BTreeSet<u64> = find_bytes(s.img.pool(), &esc(ident), d).into_iter().map(|m| t0 + m.0 as u64).collect();
        let mut anys = Vec::new();
        let pairs: Vec<(u64, u64)> = idents.iter().flat_map(|&t| s.lx_callers(t).into_iter().map(move |site| (t, site))).collect();
        let any = |&(t, site): &(u64, u64)| -> R<Option<u64>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0xa0 || !may_move(s, fe.0, fe.1, 0x88) { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let calls = s.lx_direct(&ins);
            Ok((lx_moves(&ins, 0x88) && calls.len() >= 2 && calls[0] == t && calls[1] != push
                && ins.iter().any(|x| x.op_str == "rdi, rbx")).then_some(fe.0))
        };
        for r in par_map(s.img.pool(), &pairs, any) {
            if let Some(f) = r? { anys.push(f); }
        }
        o.sym("ui_child_any", lx_most_called(s, anys, "ui_child_any")?);
        Ok(o)
    })
}

/// The first 16 instructions of the function at `f` (`lx_body(f)`'s), most often from its first
/// 0x100 bytes alone: only the instructions before the last one decoded are sure to be the
/// whole body's, so a short head is read again whole.
fn head16(s: &Scan, f: u64) -> R<Vec<Ins>> {
    let (b, e) = s.func_of(f)?;
    if e - b > 0x100 && s.img.bytes(b, e - b).is_some() {
        let mut ins = s.disasm(b, b + 0x100)?;
        if ins.len() > 16 { ins.truncate(16); return Ok(ins); }
    }
    let mut ins = s.disasm(b, e)?;
    ins.truncate(16);
    Ok(ins)
}

/// Switch::new(out, id: &'static str, checked: cl): id as a static SharedString (tag 0x18) from
/// rsi/rdx; checked at +C, +C+3 = 2; the inner part (moved with `mov edx, inner`) at 0.
fn part_switch(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/switch", || {
        let mut o = Out::new();
        let mut sw: Vec<(u64, i64, i64)> = Vec::new();
        let cands: Vec<(u64, Vec<u64>)> = s.lx_scan(r"\xc6\x83(..)\x00\x00\x02", Some(0x300), None).into_iter().collect();
        let switch = |(f, sites): &(u64, Vec<u64>)| -> R<Option<(u64, i64, i64)>> {
            // most candidates fail on their first 16 instructions: those alone first
            let head = head16(s, *f)?;
            let ops: Vec<&str> = head.iter().map(|x| x.op_str.as_str()).collect();
            if !(ops.contains(&"ebp, ecx") && ops.iter().any(|o| o.ends_with(", 0x18") && o.starts_with("byte ptr [rsp"))
                && ops.iter().any(|o| o.ends_with("], rsi")) && ops.iter().any(|o| o.ends_with("], rdx")))
            {
                return Ok(None);
            }
            let ins = s.lx_body(*f, None)?;
            let raw = s.img.read(sites[0] + 2, 2);
            let two = u16::from_le_bytes([raw[0], raw[1]]) as i64;
            let want = format!("byte ptr [rbx + {}], bpl", pyhex(two - 3));
            let chk = ins.iter().any(|x| x.op_str == want);
            let inner = ins.iter().find(|x| x.mnemonic == "mov" && rmatch(r"^edx, 0x1[0-9a-f]{2}$", &x.op_str).is_some())
                .map(|x| parse_int(&x.op_str[5..]).unwrap());
            Ok(if let (true, Some(inner)) = (chk, inner) { Some((*f, two - 3, inner)) } else { None })
        };
        for r in par_map(s.img.pool(), &cands, switch) {
            if let Some(w) = r? { sw.push(w); }
        }
        if sw.is_empty() { miss!("ui_switch_new: not found"); }
        let switch_new = lx_most_called(s, sw.iter().map(|w| w.0), "ui_switch_new")?;
        let &(_, checked, inner) = sw.iter().find(|w| w.0 == switch_new).unwrap();
        o.sym("ui_switch_new", switch_new);
        let sw_size = (checked + 4 + 7) & !7;
        let slot = checked - 0x10;
        let (z, r) = (format!("qword ptr [rbx + {}], 0", pyhex(slot)), format!("qword ptr [rbx + {}], rax", pyhex(slot)));
        if !s.lx_body(switch_new, None)?.iter().any(|x| x.op_str == z || x.op_str == r) {
            miss!("ui_switch_new: on_change slot {} is not cleared", pyhex(slot));
        }
        o.field("ui_switch_size", sw_size);
        o.field("ui_switch_inner", inner);
        o.field("ui_switch_slot", slot);
        Ok(o)
    })
}

/// Switch::label/description are inlined; their setters on the inner part are called with the
/// whole Switch moved right after (`mov edx, sw_size`).
fn part_switch_setters(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/switch_setters", || {
        let sw_size = field(&*part_switch(s)?, "ui_switch_size");
        let mut o = Out::new();
        let (d, t0) = (s.img.text_bytes(), s.img.text.0);
        let size_le = le32(sw_size, "ui_switch size")?;
        let inner_setter = |pattern: &str, extra: &dyn Fn(u64) -> bool, what: &str| -> R<u64> {
            let cands: Vec<u64> = s.lx_scan(pattern, None, Some(0x40)).into_keys().filter(|&f| extra(f)).collect();
            let score = |f: u64| s.lx_callers(f).into_iter()
                .filter(|&c| { let a = c as i64 - t0 as i64; contains(pyslice(d, a, a + 0xa0), &size_le) }).count();
            // sorted(((score(f), f) ...), reverse=True)[0]: the top score, then the highest f
            let best = cands.iter().map(|&f| (score(f), f)).max();
            match best {
                Some((sc, f)) if sc != 0 => Ok(f),
                _ => miss!("{what}: not found"),
            }
        };
        o.sym("ui_switch_inner_label", inner_setter(&esc(b"\x0f\xb6\x86\x98\x00\x00\x00\x3c\xff"), &|_| true, "ui_switch_inner_label")?);
        o.sym("ui_switch_inner_description", inner_setter(
            r"[\x48\x4c]\x8d[\x86\x8e\x96\x9e\xa6\xae\xb6\xbe]\xb0\x00\x00\x00",
            &|f| { let a = f as i64 - t0 as i64; contains(pyslice(d, a, a + 0x80), b"\x48\xc7\x43\x30\xff\xff\xff\xff") },
            "ui_switch_inner_description")?);
        Ok(o)
    })
}

/// The forms.rs row around a Switch: div first, the spacing scale, the Switch moved in. Other pages
/// have rows of their own like that (overlay.rs: a caption below the Switch), so the file decides
/// that the div's own Location names. Code from forms.rs built into another function isn't enough.
/// 2.0.102218 has the row built into every page that shows one. Div::child::<Switch> is looked for then
/// (`child_switch`), with which the runtime makes the row itself. With why one of the two is missing.
fn part_row(s: &Scan) -> R<Arc<(Out, Vec<(&'static str, Miss)>)>> {
    s.memo("_native/row", || {
        let div = got(&*part_div(s)?, "ui_div");
        let spacing = got(&*part_spacing(s)?, "ui_spacing");
        let sw_size = field(&*part_switch(s)?, "ui_switch_size");
        let mut o = Out::new();
        let forms = lx_locations(s, "discord-desktop-kit/src/forms.rs");
        let mut rows = Vec::new();
        let row = |&site: &u64| -> R<Option<(u64, Vec<String>, usize)>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0x200 || !may_move(s, fe.0, fe.1, sw_size) { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let calls = s.lx_direct(&ins);
            Ok((!calls.is_empty() && calls[0] == div && calls.iter().take(6).any(|&t| t == spacing) && lx_moves(&ins, sw_size)
                && (0..ins.len()).find(|&i| s.lx_direct(&ins[i..=i]).contains(&div)).and_then(|at| location_arg(&ins, at))
                    .is_some_and(|at| forms.contains(&at)))
                .then(|| (fe.0, code_of(to_return(&ins)), s.lx_ncallers(fe.0))))
        };
        for r in par_map(s.img.pool(), &s.lx_callers(div), row) {
            if let Some(f) = r? { rows.push(f); }
        }
        // Missed alone: the functions after it don't depend on it.
        let row = one_function(rows, ROW);
        let child = match row {
            Ok(_) => Err(Miss::Absent(format!("{CHILD_SWITCH}: not needed, this build has {ROW}"))),
            Err(_) => child_switch(s, sw_size),
        };
        let mut misses = Vec::new();
        match (row, child) {
            (Ok(f), Err(e)) => { o.sym(ROW, f); misses.push((CHILD_SWITCH, e)); }
            (Err(e), Ok(f)) => { o.sym(CHILD_SWITCH, f); misses.push((ROW, Miss::Absent(format!("{} ({CHILD_SWITCH} is there)", e.msg())))); }
            (Err(e), Err(c)) => misses = vec![(ROW, e), (CHILD_SWITCH, c)],
            (Ok(_), Ok(_)) => unreachable!(),
        }
        Ok((o, misses))
    })
}

const ROW: &str = "ui_switch_row";
const CHILD_SWITCH: &str = "ui_child_switch";

/// Div::child::<Switch>(out, parent, switch): makes the Switch an AnyElement with a short function that
/// moves its `size` bytes, puts that where child::<AnyElement> puts one, and moves the Div. Functions with
/// the same steps are for other elements of that size; only this one is called where a Switch was made.
fn child_switch(s: &Scan, size: i64) -> R<u64> {
    let child_any = got(&*part_kids(s)?, "ui_child_any");
    let new = got(&*part_switch(s)?, "ui_switch_new");
    let push = s.lx_direct(&s.lx_body(child_any, None)?).get(1).copied();
    let Some(push) = push else { miss!("{CHILD_SWITCH}: ui_child_any pushes nothing") };
    let fits = |&site: &u64| -> R<Option<u64>> {
        let Some(f) = s.lx_fn(site) else { return Ok(None) };
        if f.1 - f.0 > 0xa0 || !may_move(s, f.0, f.1, 0x88) { return Ok(None); }
        let ins = s.disasm(f.0, f.1)?;
        let calls = s.lx_direct(&ins);
        if !lx_moves(&ins, 0x88) || calls.len() < 2 || calls[1] != push { return Ok(None); }
        let Some(any) = s.lx_fn(calls[0]) else { return Ok(None) };
        Ok((any.0 == calls[0] && any.1 - any.0 <= 0xc0 && body_moves(s, any.0, None, size)?).then_some(f.0))
    };
    let mut found = BTreeSet::new();
    for r in par_map(s.img.pool(), &s.lx_callers(push), fits) { found.extend(r?); }
    let makers: BTreeSet<u64> = s.lx_callers(new).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
    found.retain(|&f| s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).any(|g| makers.contains(&g.0)));
    one(found, CHILD_SWITCH)
}

/// Button: into_any names the type (and gives its size); Div::child::<Button> calls it. With the
/// tie that left the style fields out, if one did, for `search` to note.
fn part_button(s: &Scan) -> R<Arc<(Out, Option<String>)>> {
    s.memo("_native/button", || {
        let mut o = Out::new();
        let (btn_any, btn_size) = lx_type_into_any(s, "mana_gpui::components::button::Button", "ui_button")?;
        let mut cb = Vec::new();
        for r in par_map(s.img.pool(), &s.lx_callers(btn_any), |&site| small_mover(s, site)) {
            if let Some(f) = r? { cb.push(f); }
        }
        o.sym("ui_child_button", lx_most_called(s, cb, "ui_child_button")?);
        // Button::new(out, id, id_len, label: rcx): a leaf that starts with the label's move.
        let bn: Vec<u64> = s.lx_scan(r"\x48\x89\xf8\x48\x8b\x79\x10\x48\x89\xb8..\x00\x00\x0f\x10\x01\x0f\x11\x80", Some(0x300), None)
            .into_keys()
            .filter(|&f| s.lx_fn(f).map(|fe| fe.0) == Some(f))
            .filter(|&f| &s.img.read(f, 3)[..] == b"\x48\x89\xf8")
            .collect();
        let button_new = lx_most_called(s, bn, "ui_button_new")?;
        o.sym("ui_button_new", button_new);
        o.field("ui_button_size", btn_size);
        o.field("ui_button_slot", lx_rc_slot(s, btn_size, "ui_button on_click")?);
        let tie = std::cell::Cell::new(None);
        if let Ok(style) = lx_button_style(s, button_new, btn_size, &tie) {
            for (k, v) in style { o.field(k, v); }
        } // optional: plain buttons
        Ok((o, tie.take()))
    })
}

/// Select: into_any names the type; Select::new is the &str constructor that also writes fields
/// past 0x400 (only Select is that large); its setters follow it. With why ui_select_option_new_str
/// alone was not found, if it was not.
fn part_select(s: &Scan) -> R<Arc<(Out, Option<String>)>> {
    s.memo("_native/select", || {
        let switch_new = got(&*part_switch(s)?, "ui_switch_new");
        let mut o = Out::new();
        let (sel_any, sel_size) = lx_type_into_any(s, "leyline::hosted::select::Select", "ui_select")?;
        o.sym("ui_select_into_any", sel_any);
        // Select::new calls Switch::new's second callee, the builder of the inner part that takes the id
        // (the first builds the default style, a helper Select::new does not call on 2.0.102033).
        let sw_calls = s.lx_direct(&s.lx_body(switch_new, None)?);
        if sw_calls.len() < 2 {
            miss!("ui_select_new: Switch::new has fewer than 2 calls");
        }
        let inner_new = sw_calls[1];
        let mut news = Vec::new();
        let select_new = |&site: &u64| -> R<Option<u64>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0x400 { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let ops: Vec<&str> = ins.iter().take(12).map(|x| x.op_str.as_str()).collect();
            let hi = ins.iter().filter_map(|x| rmatch(r"^\w+ ptr \[rbx \+ (0x[0-9a-f]+)\]", &x.op_str).map(|m| parse_int(&m[1]).unwrap())).max();
            Ok((ops.iter().any(|o| o.ends_with(", 0x18")) && ops.iter().any(|o| o.ends_with("], rsi"))
                && ops.iter().any(|o| o.ends_with("], rdx")) && hi.is_some_and(|h| 0x400 <= h && h < sel_size))
                .then_some(fe.0))
        };
        for r in par_map(s.img.pool(), &s.lx_callers(inner_new), select_new) {
            if let Some(f) = r? { news.push(f); }
        }
        let new = lx_most_called(s, news, "ui_select_new")?;
        o.sym("ui_select_new", new);
        let (mut label, mut value, mut options): (Option<u64>, Option<u64>, Option<u64>) = (None, None, None);
        let mut opt_size: i64 = 0;
        let mut a = s.func_of(new)?.1;
        while a < new + 0x2000 {
            let Some(fe) = s.lx_fn(a) else { a += 1; continue };
            a = fe.1;
            if !may_move(s, fe.0, fe.1, sel_size) { continue; }
            let ins = s.disasm(fe.0, fe.1)?;
            if fe.1 - fe.0 > 0x200 || !lx_moves(&ins, sel_size) { continue; }
            let ops: Vec<(&str, &str)> = ins.iter().take(12).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
            if value.is_none() && ops.contains(&("mov", "bpl, byte ptr [rdx]")) && ops.contains(&("cmp", "bpl, 0xff")) {
                value = Some(fe.0);
            } else if options.is_none()
                && ops.iter().any(|&(m, o)| m == "imul" && rmatch(r"^rcx, qword ptr \[rdx \+ 0x10\], 0x[0-9a-f]+$", o).is_some())
            {
                options = Some(fe.0);
                let first = ops.iter().find(|p| p.0 == "imul").unwrap().1; // the first imul, as Python's next()
                opt_size = parse_int(first.rsplit(", ").next().unwrap()).unwrap();
            } else if label.is_none()
                && ops.iter().take(10).any(|&(m, o)| m == "lea" && rmatch(r"^r\w+, \[rsi \+ 0x[0-9a-f]+\]$", o).is_some())
                && ops.contains(&("mov", "r15, rdx")) && !ops.iter().any(|p| p.1.contains("rcx"))
            {
                label = Some(fe.0);
            }
        }
        let (Some(label), Some(value), Some(options)) = (label, value, options) else {
            let p = |v: Option<u64>| v.map_or("None".to_string(), |x| x.to_string());
            miss!("ui_select setters: label {}, value {}, options {}", p(label), p(value), p(options));
        };
        o.sym("ui_select_label", label);
        o.sym("ui_select_value", value);
        o.sym("ui_select_options", options);
        // SelectOption::new(out, value: &str, label: &str): both converted to SharedStrings, value at
        // +0x28, label at +0x40, and the option's last field (a u16 0xffff) at size - 8. The twin that takes
        // the label as a SharedString looks the same but for its arguments, and is the most called one
        // since 2.0.101989.
        if opt_size < 8 { miss!("ui_select_option_new_str: option size {}", pyhex(opt_size)); } // Python: OverflowError
        let mut pat = b"\x66\xc7\x83".to_vec();
        pat.extend_from_slice(&le32(opt_size - 8, "ui_select_option_new_str: option size - 8")?);
        pat.extend_from_slice(b"\xff\xff");
        let mut so = Vec::new();
        let fs: Vec<u64> = s.lx_scan(&esc(&pat), Some(0x140), None).into_keys().collect();
        let codes = par_map(s.img.pool(), &fs, |&f| s.lx_body(f, None).map(|body| (body.iter().any(|x| x.op_str == "xmmword ptr [rbx + 0x28], xmm0")
            && body.iter().any(|x| x.op_str == "xmmword ptr [rbx + 0x40], xmm0") && takes_two_strs(&body)).then(|| code_of(&body))));
        for (&f, code) in fs.iter().zip(codes) {
            if let Some(code) = code? { so.push((f, code, s.lx_ncallers(f))); }
        }
        // Missed alone: the functions after it don't depend on it.
        let mut option_error = None;
        match one_function(so, OPTION_NEW) {
            Ok(f) => o.sym(OPTION_NEW, f),
            Err(e) => option_error = Some(e.msg().to_string()),
        }
        o.field("ui_select_size", sel_size);
        o.field("ui_select_option_size", opt_size);
        o.field("ui_select_slot", lx_rc_slot(s, sel_size, "ui_select on_change")?);
        Ok((o, option_error))
    })
}

/// The text field parts (optional): what `linux_native_text` found, and why it stopped if it did.
fn part_text(s: &Scan) -> R<Arc<(Out, Option<String>)>> {
    s.memo("_native/text", || {
        let mut o = Out::new();
        let e = linux_native_text(s, &mut o).err().map(|e| e.msg().to_string());
        Ok((o, e))
    })
}

/// `_lx_button_style(img, new, size)`: the Button style fields Phoenix's call sites write right
/// after Button::new (icon u16, scale u8, variant u8). A tie is also put in `tie`, for the
/// search to note.
fn lx_button_style(s: &Scan, new: u64, size: i64, tie: &std::cell::Cell<Option<String>>) -> R<Vec<(&'static str, i64)>> {
    let (mut ffff, mut twos) = (BTreeSet::new(), BTreeSet::new());
    let mut reg: HashMap<String, i64> = HashMap::new();
    let (b, e) = s.func_of(new)?;
    for x in s.disasm(b, e)? {
        if x.mnemonic != "mov" { continue; }
        if let Some(m) = rmatch(r"^(\w+), (0x[0-9a-f]+|\d+)$", &x.op_str) {
            if let Some(v) = int0(&m[2]) { reg.insert(m[1].to_string(), v); }
        }
        if let Some(m) = rmatch(r"^(byte|word) ptr \[rax \+ (0x[0-9a-f]+)\], (\w+)$", &x.op_str) {
            let g3 = &m[3];
            let v = if g3.starts_with("0x") || g3.bytes().all(|c| c.is_ascii_digit()) { int0(g3) } else { reg.get(g3).copied() };
            let off = parse_int(&m[2]).unwrap();
            if &m[1] == "word" && v == Some(0xffff) {
                ffff.insert(off);
            } else if &m[1] == "byte" && v == Some(2) {
                twos.insert(off);
            }
        }
    }
    let mut words: Counter<i64> = Counter::new();
    // defaultdict(Counter), in insertion order
    let mut bytes_: Vec<(i64, Counter<i64>)> = Vec::new();
    let mut callers = s.lx_callers(new);
    callers.sort();
    // Each site's stores into the Button, (word?, offset, value), then counted in site order.
    let sites: Vec<u64> = callers.into_iter().take(600).collect();
    let stores = |&site: &u64| -> R<Vec<(bool, i64, i64)>> {
        let mut out = Vec::new();
        let mut a: Option<i64> = None;
        let mut regs: HashMap<String, i64> = HashMap::new();
        for x in s.disasm(site - 0x40, site + 0x140)? {
            if x.address < site {
                if x.mnemonic == "lea" {
                    if let Some(m) = rmatch(r"^rdi, \[rsp(?: \+ (0x[0-9a-f]+))?\]$", &x.op_str) {
                        a = Some(m.get(1).map_or(0, |g| parse_int(g.as_str()).unwrap()));
                    }
                }
                continue;
            }
            let Some(base) = a else { continue };
            if x.address == site { continue; }
            if x.mnemonic == "lea" {
                if let Some(m) = rmatch(r"^(r\w+), \[rsp(?: \+ (0x[0-9a-f]+))?\]$", &x.op_str) {
                    regs.insert(m[1].to_string(), m.get(2).map_or(0, |g| parse_int(g.as_str()).unwrap()));
                }
            }
            if x.mnemonic == "mov" {
                if let Some(m) = rmatch(r"^(byte|word) ptr \[(r\w+)(?: \+ (0x[0-9a-f]+))?\], (0x[0-9a-f]+|\d+)$", &x.op_str) {
                    let r = &m[2];
                    let mut off = m.get(3).map_or(0, |g| parse_int(g.as_str()).unwrap());
                    if r == "rsp" {
                        off -= base;
                    } else if let Some(&rv) = regs.get(r) {
                        off += rv - base;
                    } else {
                        continue;
                    }
                    let v = int0(&m[4]).unwrap();
                    if 0 <= off && off < size { out.push((&m[1] == "word", off, v)); }
                }
            }
            if x.mnemonic == "call" && !x.op_str.contains("rip") { break; }
        }
        Ok(out)
    };
    for site in par_map(s.img.pool(), &sites, stores) {
        for (word, off, v) in site? {
            if word {
                words.add(off);
            } else {
                match bytes_.iter_mut().find(|p| p.0 == off) {
                    Some(p) => p.1.add(v),
                    None => { let mut c = Counter::new(); c.add(v); bytes_.push((off, c)); }
                }
            }
        }
    }
    // max over sets (Python: hash order on ties): a tie is a miss. The style fields are optional
    // and the caller goes on without them, so the tie is noted (--errors lists it under "fields").
    let tie = |e: &Miss| tie.set(Some(format!("{} (the button style fields are left out)", e.msg())));
    let icon = max_unique(ffff.iter().copied(), |o| words.get(&o), "ui_button_icon").inspect_err(tie)?;
    // `bytes_[o][1]` inserts an empty Counter for each o in twos (defaultdict)
    for &t in &twos {
        if !bytes_.iter().any(|p| p.0 == t) { bytes_.push((t, Counter::new())); }
    }
    let byte_count = |o: i64, v: i64| bytes_.iter().find(|p| p.0 == o).map_or(0, |p| p.1.get(&v));
    let scale = max_unique(twos.iter().copied(), |o| byte_count(o, 1), "ui_button_scale").inspect_err(tie)?;
    let variant = pymax(bytes_.iter().map(|p| p.0), |o| {
        bytes_.iter().find(|p| p.0 == o).unwrap().1.order.iter().filter(|&&v| v < 16).count()
    });
    let (Some(icon), Some(scale), Some(variant)) = (icon, scale, variant) else { miss!("ui_button style fields not found") };
    let nvar = bytes_.iter().find(|p| p.0 == variant).unwrap().1.len();
    if words.get(&icon) == 0 || byte_count(scale, 1) == 0 || nvar < 4
        || icon == scale || icon == variant || scale == variant
    {
        miss!("ui_button style fields not found");
    }
    Ok(vec![("ui_button_icon", icon), ("ui_button_scale", scale), ("ui_button_variant", variant)])
}

/// The call that gets what ins[at] puts into r9 together with a type name of 0x22 bytes (its length in ecx), whichever
/// of the two comes first.
fn takes_name(ins: &[Ins], at: usize) -> Option<usize> {
    let call = at + ins[at..].iter().position(|x| x.mnemonic == "call")?;
    let args = &ins[ins[..at].iter().rposition(|x| x.mnemonic == "call").map_or(0, |k| k + 1)..call];
    (call - at < 6 && ins[at].op_str.starts_with("r9, ") && args.iter().any(|x| x.op_str == "ecx, 0x22")).then_some(call)
}

/// The targets that are functions. Code read from a fixed distance before a call can begin in the middle of an instruction:
/// what looks like a call there leads anywhere, also out of every function (2.0.102344).
fn functions_of(targets: &[u64], func: impl Fn(u64) -> Option<(u64, u64)>) -> Vec<u64> {
    targets.iter().copied().filter(|&t| func(t).is_some_and(|(b, _)| b == t)).collect()
}

/// Whether f is TextInput::placeholder(out, self, s): it puts s at +0x1d8 of self and moves the whole input.
fn sets_placeholder(s: &Scan, f: u64, size: i64) -> R<bool> {
    Ok(s.lx_body(f, Some(0x60))?.iter().take(10).any(|x| x.mnemonic == "lea" && rmatch(r"^r\w+, \[rsi \+ 0x1d8\]$", &x.op_str).is_some())
        && lx_moves(&s.lx_body(f, None)?, size))
}

/// The placeholder's setter by its code alone. In 2.0.102305 most inputs with one have it built in, and nothing that calls
/// the function adds the input to a Div right after.
fn placeholder_by_code(s: &Scan, size: i64) -> R<u64> {
    let mut hits = Vec::new();
    for f in s.lx_scan(r"[\x48\x4c]\x8d[\x86\x8e\x96\x9e\xa6\xae\xb6\xbe]\xd8\x01\x00\x00", Some(0x100), Some(0x20))
        .into_keys() {
        if sets_placeholder(s, f, size)? { hits.push(f); }
    }
    one(hits, "ui_text_input_placeholder")
}

/// The same for the reference builds (scanner/tests/rust_only.rs).
pub fn text_input_placeholder(s: &Scan) -> R<u64> {
    placeholder_by_code(s, lx_type_into_any(s, "leyline::hosted::text_input::TextInput", "ui_text_input")?.1)
}

/// `_linux_native_text(img, S, F)`: a leyline TextInput element over an Entity<FieldState> that
/// owns the text. What it finds before a miss stays in `o`, as in Python.
fn linux_native_text(s: &Scan, o: &mut Out) -> R<()> {
    let d = s.img.text_bytes();
    let t0 = s.img.text.0;
    let (ti_any, ti_size) = lx_type_into_any(s, "leyline::hosted::text_input::TextInput", "ui_text_input")?;
    o.field("ui_text_input_size", ti_size);
    let mut cti = Vec::new();
    for r in par_map(s.img.pool(), &s.lx_callers(ti_any), |&site| small_mover(s, site)) {
        if let Some(f) = r? { cti.push(f); }
    }
    let child = lx_most_called(s, cti, "ui_child_text_input")?;
    o.sym("ui_child_text_input", child);

    // TextInput::new(out, &entity) and .placeholder(out, self, s): called right before the child.
    let mut near: Counter<u64> = Counter::new();
    let sites: Vec<u64> = s.lx_callers(child).into_iter().take(400).collect();
    for calls in par_map(s.img.pool(), &sites, |&site| s.disasm(site - 0x100, site).map(|ins| s.lx_direct(&ins))) {
        let calls = calls?;
        for t in functions_of(&calls[calls.len().saturating_sub(6)..], |t| s.lx_fn(t)) { near.add(t); }
    }
    let (mut new, mut ph) = (None, None);
    for (t, _) in near.most_common().into_iter().take(40) {
        let head = s.img.read(t, 16);
        if new.is_none() && head.starts_with(b"\x53\x48\x89\xfb\x48\x81\xc7\x98\x02\x00\x00") {
            new = Some(t);
        }
        if ph.is_none() && sets_placeholder(s, t, ti_size)? { ph = Some(t); }
    }
    if ph.is_none() { ph = Some(placeholder_by_code(s, ti_size)?); }
    let (Some(new), Some(ph)) = (new, ph) else {
        let p = |v: Option<u64>| v.map_or("None".to_string(), |x| x.to_string());
        miss!("ui_text_input: new {}, placeholder {}", p(new), p(ph));
    };
    o.sym("ui_text_input_new", new);
    o.sym("ui_text_input_placeholder", ph);

    // cx.new(|window, cx| FieldState::new(window, cx)) -> Entity<FieldState>: (out, app, window). Most
    // callers of the helper add something to the field; the plain one is compiled into many crates, and
    // one of them calls its own copies of the entity map's reserve and insert.
    let named: Vec<(u64, u64)> = s.funcs_referencing("mana_gpui::field_state::FieldState")?.into_iter()
        .filter(|&(b, e)| 0x40 <= e - b && e - b <= 0xc0).collect();
    if named.is_empty() { miss!("ui_field_state_new: no FieldState helper"); }
    // max over a Python set of tuples (hash order on ties): a tie is a miss
    let helper = max_unique(named.iter().map(|p| p.0), |b| s.lx_ncallers(b), "ui_field_state_new: FieldState helper")?.unwrap();
    let thunks: BTreeSet<u64> = find_bytes(s.img.pool(), &esc(b"\x53\x48\x89\xd1\x48\x89\xf2\x48\x89\xfb\x31\xf6\xe8"), d)
        .into_iter().map(|m| t0 + m.0 as u64).collect();
    let mut fsn = Vec::new();
    let calls_thunk = |&c: &u64| -> R<Option<(u64, Vec<String>, usize)>> {
        let Some(fe) = s.lx_fn(c) else { return Ok(None) };
        if !(0x120..=0x400).contains(&(fe.1 - fe.0)) { return Ok(None); }
        let body = s.disasm(fe.0, fe.1)?;
        let ins = to_return(&body);
        let at = (0..ins.len()).find(|&i| s.lx_direct(&ins[i..=i]).iter().any(|t| thunks.contains(t)));
        Ok(at.filter(|&at| only_makes_field(ins, at)).map(|at| (fe.0, steps(ins, at), s.lx_ncallers(fe.0))))
    };
    for r in par_map(s.img.pool(), &s.lx_callers(helper), calls_thunk) {
        if let Some(f) = r? { fsn.push(f); }
    }
    let fsn = one_function(fsn, "ui_field_state_new")?;
    o.sym("ui_field_state_new", fsn);

    // FieldState::text(out, field, app): EntityMap::get(app + 0x28, field+0xb0 ids) for the
    // RichTextState, then a copy of its text: ptr and len read off it (+0x38 and +0x40; 2.0.102218: +0x58
    // and +0x60). Its twin gives the state's rope and reads no such pair.
    let mut ft = Vec::new();
    for (b, e) in s.funcs_referencing("mana_gpui::components::rich_text::state::RichTextState")? {
        if e - b > 0x300 { continue; }
        let ins = s.disasm(b, e.min(b + 0x80))?;
        let has = |t: &str| ins.iter().any(|x| x.op_str == t);
        if has("rdi, [rdx + 0x28]") && has("eax, dword ptr [rsi + 0xb0]")
            && reads_text(&ins)
        {
            ft.push(b);
        }
    }
    let ftext = lx_most_called(s, ft, "ui_field_state_text")?;
    o.sym("ui_field_state_text", ftext);
    let Some(&emg) = s.lx_direct(&s.lx_body(ftext, None)?).first() else {
        miss!("ui_entity_map_get: FieldState::text has no calls") // Python: IndexError
    };
    o.sym("ui_entity_map_get", emg);

    // Discord's set_value closure (call_mut): takes its String (cap := -1), checks FieldState's
    // TypeId (the constant field_state_new stores in the handle), calls FieldState::set_value.
    let mut tid: Option<Vec<u8>> = None;
    for x in s.lx_body(fsn, None)? {
        if x.mnemonic.starts_with("mov") && x.op_str.contains("xmm") && x.op_str.contains("rip") {
            let Some(t) = rip_target(&x) else { miss!("ui_field_set_value_call: FieldState TypeId not found") };
            tid = Some(s.img.read(t, 16).to_vec());
            break;
        }
    }
    let Some(tid) = tid else { miss!("ui_field_set_value_call: FieldState TypeId not found") };
    let rts: BTreeSet<u64> = s.strings("mana_gpui::components::rich_text::state::RichTextState").into_iter().collect();
    let (begs, ends) = s.img.funcs()?;
    let setv = bre(r"[\x48\x49]\xc7[\x00-\x07]\xff\xff\xff\xff|\x48\x83[\x08-\x0f]\xff");
    let mut found: Vec<(u64, u64)> = Vec::new();
    for (&b, &e) in begs.iter().zip(ends.iter()) {
        let (b, e) = (b as u64, e as u64);
        if !(0x80 <= e - b && e - b <= 0x180) { continue; }
        let w = pyslice(d, b as i64 - t0 as i64, e as i64 - t0 as i64);
        let Some(j) = memchr::memmem::find(w, b"\x66\x0f\x74\x05") else { continue };
        let c = b as i64 + j as i64 + 8 + from_le_signed(&w[(j + 4).min(w.len())..(j + 8).min(w.len())]);
        if c < 0 || s.img.read(c as u64, 16)[..] != tid[..] { continue; }
        if !setv.is_match(&w[..w.len().min(0x60)]) { continue; }
        let ins = s.disasm(b, e)?;
        if !ins.iter().any(|x| x.op_str == "byte ptr [rax], 1") { continue; } // *done = 1
        for t in s.lx_direct(&ins) {
            // FieldState::set_value: large, names RichTextState, 2+ callers
            let Some(fe) = s.lx_fn(t) else { continue };
            if 0x180 <= fe.1 - fe.0 && fe.1 - fe.0 <= 0x600 && s.lx_ncallers(t) >= 2
                && s.disasm(fe.0, fe.1)?.iter().any(|x| x.mnemonic == "lea" && x.op_str.contains("rip")
                    && rip_target(x).is_some_and(|r| rts.contains(&r)))
            {
                found.push((e - b, b));
                break;
            }
        }
    }
    let Some(&(_, call)) = found.iter().min() else { miss!("ui_field_set_value_call: not found") };
    o.sym("ui_field_set_value_call", call);
    // Its FnMut vtable {drop, size 0x18, align 8, call_once, call_mut} and App::update_entity,
    // called with that vtable in r9 and the type name's length (0x22) in ecx.
    let mut vts = Vec::new();
    for at in s.qword_hits(call) {
        let vt = at.wrapping_sub(0x20);
        if s.qword(vt + 8) == 0x18 && s.qword(vt + 16) == 8 { vts.push(vt); }
    }
    let vt = one(vts, "ui_field_set_value vtable")?;
    o.field("ui_field_set_value_vtable", vt as i64);
    let mut ue = BTreeSet::new();
    for site in s.refs(vt) {
        let Some(f) = s.lx_fn(site) else { continue };
        let ins = s.lx_body(f.0, None)?;
        ue.extend(ins.iter().position(|x| x.address == site).and_then(|at| takes_name(&ins, at)).and_then(|call| s.lx_direct(&ins[call..=call]).first().copied()));
    }
    o.sym("ui_update_entity", one(ue, "ui_update_entity")?);
    // gpui App::notify(app: rdi, entity id: esi lo, edx hi), what a view's cx.notify() calls.
    let mut notify = BTreeSet::new();
    let outer: Vec<u64> = s.lx_direct(&s.lx_body(call, None)?).into_iter().collect::<BTreeSet<u64>>().into_iter().collect();
    // each callee's callees that look like notify, the callees in order, as their own work
    let notifies = |&t: &u64| -> R<Vec<u64>> {
        let Ok(body) = s.lx_body(t, None) else { return Ok(Vec::new()) };
        let inner: BTreeSet<u64> = s.lx_direct(&body).into_iter().collect();
        let mut out = Vec::new();
        for u in inner {
            if s.lx_ncallers(u) < 1000 { continue; }
            let head: Vec<Ins> = s.disasm(u, u + 0x40)?.into_iter().take(16).collect();
            if stores_id_pair(&head) { out.push(u); }
        }
        Ok(out)
    };
    for r in par_map_by(s.img.pool(), &outer, 2, notifies) { notify.extend(r?); }
    o.sym("ui_app_notify", one(notify, "ui_app_notify")?);
    Ok(())
}

/// FieldState::text takes the text's pointer and length off the state it was given in rax:
/// `mov S, rax`, then `mov P, [S + N]` and right after it `mov L, [S + N + 8]`.
fn reads_text(ins: &[Ins]) -> bool {
    let states: Vec<&str> = ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", rax")).collect();
    let field = |x: &Ins| (x.mnemonic == "mov").then(|| rmatch(r"^r\w+, qword ptr \[(r\w+) \+ (0x[0-9a-f]+|\d+)\]$", &x.op_str)
        .and_then(|m| Some((m[1].to_string(), int0(&m[2])?)))).flatten();
    ins.windows(2).any(|w| matches!((field(&w[0]), field(&w[1])),
        (Some((s, n)), Some((t, m))) if s == t && m == n + 8 && states.contains(&s.as_str())))
}

/// `_lx_stores_id_pair`: App::notify's head stores the entity id pair it gets in esi, edx to the
/// stack: `mov dword ptr [rsp], esi; mov dword ptr [rsp + 4], r32`, r32 being edx or a copy of it
/// (2.0.102033 copies it to ecx first; 2.0.102086 stores edx itself and copies it to ebp).
fn stores_id_pair(head: &[Ins]) -> bool {
    let movs = || head.iter().filter(|x| x.mnemonic == "mov");
    let hi: BTreeSet<&str> = movs().filter_map(|x| x.op_str.strip_prefix("dword ptr [rsp + 4], "))
        .filter(|r| r.len() > 1 && r.starts_with('e') && r[1..].bytes().all(|c| c.is_ascii_lowercase())).collect();
    let copied = |r: &str| r == "edx" || movs().any(|x| x.op_str.strip_suffix(", edx") == Some(r));
    movs().any(|x| x.op_str == "dword ptr [rsp], esi") && !hi.is_empty()
        && (hi.iter().any(|r| copied(r)) || head.iter().any(|x| x.op_str == "ecx, edx"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Instructions from "address mnemonic operands" lines.
    fn code(lines: &str) -> Vec<Ins> {
        lines.trim().lines().map(|l| {
            let mut p = l.trim().splitn(3, ' ');
            let address = u64::from_str_radix(p.next().unwrap(), 16).unwrap();
            Ins { address, size: 4, mnemonic: p.next().unwrap().into(), op_str: p.next().unwrap_or("").into() }
        }).collect()
    }

    #[test]
    fn only_the_start_of_a_function_is_a_call_target() {
        let func = |t: u64| [(0x1000, 0x1080), (0x1080, 0x10c0)].into_iter().find(|&(b, e)| b <= t && t < e);
        assert_eq!(functions_of(&[0x1080, 0x7ad14bc6, 0x1000, 0x1010, 0x1080], func), [0x1080, 0x1000, 0x1080]);   // outside of all, and in the middle of one
    }

    #[test]
    fn what_makes_a_div_makes_the_box_its_style_lies_in() {
        // Canary 2.0.102344: div(), shortened, and the setter that often comes before Div::flex.
        let div = "10 mov edi, 0x4f8\n14 mov esi, 8\n18 call 0x900\n1c mov r14, rax\n20 mov edx, 0x4f8\n24 mov rdi, r14\n28 call 0x910";
        assert!(makes_style_box(&code(div), 0x448));
        assert!(!makes_style_box(&code(div), 0x4f8));
        assert!(!makes_style_box(&code(&div.replace("edx, 0x4f8", "edx, 0x88")), 0x448));
        let setter = "10 mov rbx, rsi\n14 mov rax, qword ptr [rax + 0x448]\n18 mov edx, 0x88\n1c mov rdi, r14\n20 call 0x910";
        assert!(!makes_style_box(&code(setter), 0x448));
    }

    // SelectOption::new(out, value: &str, label: &str) and its twin with a SharedString label, as on
    // stable 2.0.101686 and 2.0.101989 (shortened).
    const STRS: &str = "10 push rbx\n14 mov r14, r8\n18 mov r15, rcx\n1c mov rbx, rdi\n20 call 0x900\n24 mov rsi, r15\n\
                        28 mov rdx, r14\n2c call 0x900\n30 lea rax, [rip + 0x500]\n34 je 0x3c\n38 mov rax, rbx\n3c ret";
    const TWIN: &str = "50 push rbx\n54 mov r14, rcx\n58 mov rbx, rdi\n5c call 0x900\n60 mov rax, qword ptr [r14 + 0x10]\n64 ret";

    #[test]
    fn select_option_takes_the_label_as_text() {
        assert!(takes_two_strs(&code(STRS)));
        assert!(!takes_two_strs(&code(TWIN)));
        // r8 kept for something else than a &str's length
        assert!(!takes_two_strs(&code("10 mov r14, r8\n14 mov qword ptr [rbx], r14\n18 ret")));
        assert!(!takes_two_strs(&[]));
    }

    #[test]
    fn the_call_that_gets_the_type_s_name_with_the_vtable() {
        // 2.0.102253: the vtable first; 2.0.102305: the name first.
        let old = "10 call 0x700\n14 lea r9, [rip + 0x20]\n18 mov ecx, 0x22\n1c mov rdi, rbx\n20 call 0x900\n24 call 0xa00";
        let new = "10 call 0x700\n14 mov ecx, 0x22\n18 lea r8, [rsp + 0x18]\n1c lea r9, [rip + 0x20]\n20 call 0x900\n24 call 0xa00";
        assert_eq!((takes_name(&code(old), 1), takes_name(&code(new), 3)), (Some(4), Some(4)));
        assert_eq!(takes_name(&code(&new.replace("ecx, 0x22", "ecx, 0x23")), 3), None);
        assert_eq!(takes_name(&code(&new.replace("r9, ", "rdx, ")), 3), None);
        // the length belongs to the call before
        assert_eq!(takes_name(&code("10 mov ecx, 0x22\n14 call 0x700\n18 lea r9, [rip + 0x20]\n1c call 0x900"), 2), None);
        assert_eq!(takes_name(&code("10 mov ecx, 0x22\n14 lea r9, [rip + 0x20]\n18 ret"), 1), None);
    }

    #[test]
    fn one_function_takes_copies_and_misses_on_two_kinds() {
        let a = code_of(&code(STRS));
        // the same function compiled a second time, at 0x110: its jump and its distance to the data differ
        let copy = code_of(&code(&STRS.replace("10 push", "110 push").replace("je 0x3c", "je 0x13c").replace("0x500", "0x400")));
        assert_eq!(a, copy);
        let other = code_of(&code(&STRS.replace("28 mov rdx, r14\n2c call 0x900", "28 mov rdx, r14\n2c call 0x908")));
        assert_ne!(a, other);
        assert_eq!(one_function(vec![(0x10, a.clone(), 18), (0x110, copy.clone(), 43)], "x"), Ok(0x110));
        assert_eq!(one_function(vec![(0x10, a.clone(), 1)], "x"), Ok(0x10));
        assert_eq!(one_function(vec![(0x10, a, 1), (0x110, copy, 2), (0x210, other, 500)], "x"),
                   Err(Miss::Error("x: 2 different functions fit".into())));
        assert_eq!(one_function(vec![], "x"), Err(Miss::Error("x: not found".into())));
    }

    // App::new::<FieldState>(out, app, window), shortened: 0x900 is FieldState::new, 0x980 puts the
    // state (0xe8 bytes) into the entity, and after the return comes the cleanup with a drop of the
    // crate's own. The same cases as in patcher/tests/test_linux_row_and_field.py.
    const FIELD: &str = "10 mov r12, rdx\n14 mov rbx, rsi\n18 mov r14, rdi\n1c lea rdi, [rsp + 0x190]\n20 lea rsi, [rsp + 8]\n\
                         24 call 0x880\n28 lea rdi, [rsp + 0x190]\n2c movups xmm0, xmmword ptr [rdi]\n30 lea rdx, [rsp + 0x88]\n\
                         34 mov rsi, r12\n38 call 0x900\n3c lea r12, [rsp + 0x170]\n40 lea r13, [rsp + 0x88]\n\
                         44 lea rsi, [rsp + 0x190]\n48 mov edx, 0xe8\n4c mov rdi, r13\n50 call 0x980\n54 mov rax, r14\n58 ret\n\
                         5c lea rdi, [rsp + 0x190]\n60 call 0xa00";
    const CALL: &str = "38 call 0x900\n";

    fn only_makes(lines: &str) -> bool {
        let body = code(lines);
        let ins = to_return(&body);
        only_makes_field(ins, ins.iter().position(|x| x.op_str == "0x900").unwrap())
    }

    #[test]
    fn a_plain_field_is_told_from_its_twins() {
        assert!(only_makes(FIELD));
        assert!(only_makes(&after("39 mov byte ptr [rsp + 0x278], 1")));   // behind the state
        // a placeholder: the state is made in one place and moved to another with a text
        assert!(!only_makes(&after("39 lea rdi, [rsp + 0x280]\n3a lea rsi, [rsp + 0x190]\n3b call 0xb00")
            .replace("44 lea rsi, [rsp + 0x190]", "44 lea rsi, [rsp + 0x280]")));
        assert!(!only_makes(&after("39 mov byte ptr [rsp + 0x210], 1")));   // a flag set without a call
        // rdx is a pointer to captured values
        assert!(!only_makes(&FIELD.replace("34 mov rsi, r12", "34 mov rsi, qword ptr [r12 + 0x18]")));
        assert!(!only_makes(&FIELD.replace("2c movups", "2a mov r12, qword ptr [r12]\n2c movups")));
        assert!(!only_makes(&FIELD.replace("48 mov edx, 0xe8\n", "")));   // no size: no move of the state
        assert!(!only_makes("10 call 0x900\n14 ret"));
    }

    #[test]
    fn the_cleanup_after_the_return_does_not_count() {
        let look = |lines: &str| code_of(to_return(&code(lines)));
        assert_eq!(look(FIELD), look(&FIELD.replace("call 0xa00", "call 0xa80")));
        assert_ne!(look(FIELD), look(&FIELD.replace("call 0x980", "call 0x988")));
        assert_eq!(to_return(&code("10 nop\n14 jmp 0x10")).len(), 2);
        assert!(to_return(&[]).is_empty());
    }

    /// FIELD with a line put after the call of FieldState::new.
    fn after(more: &str) -> String { FIELD.replace(CALL, &format!("{CALL}{more}\n")) }

    #[test]
    fn the_window_is_saved_as_it_came() {
        for early in ["0c mov rdx, qword ptr [rdx + 0x18]", "0c lea rdx, [rsi + 8]", "0c mov edx, 1", "0c call 0x880", "0c mul rcx", "0c xchg rax, rdx"] {
            assert!(!only_makes(&format!("{early}\n{FIELD}")), "{early}");
        }
        assert!(only_makes(&format!("0c mov rax, rdx\n{FIELD}")));                    // read, not written
        assert!(!only_makes(&FIELD.replace("28 lea rdi", "26 mov r12b, 1\n28 lea rdi")));   // a part of the saved one
        assert!(!only_makes(&FIELD.replace("28 lea rdi", "26 je 0x30\n28 lea rdi")));
    }

    #[test]
    fn the_new_state_is_not_changed_through_a_register() {
        for more in ["39 mov byte ptr [rax + 0x80], 1",                          // rax: what FieldState::new returns
                     "39 mov r15, rax",
                     "39 lea rcx, [rsp + 0x100]\n3a mov qword ptr [rcx + 0x98], 0",
                     "39 mov rcx, rsp\n3a add rcx, 0x180\n3b movups xmmword ptr [rcx + 8], xmm0",   // only its end is in there
                     "39 mov byte ptr [rsp + rcx + 8], 1",
                     "39 mov dword ptr [rsp + 0x18e], 1",
                     "39 jmp 0x5c", "39 jmp rcx"] {
            assert!(!only_makes(&after(more)), "{more}");
        }
        let held = FIELD.replace("20 lea rsi", "1e mov r15, rdi\n20 lea rsi");
        assert!(only_makes(&held));
        assert!(!only_makes(&held.replace(CALL, &format!("{CALL}39 mov dword ptr [r15 + 4], 1\n"))));
        assert!(only_makes(&after("39 lea rcx, [rsp + 0x100]\n3a mov qword ptr [rcx + 0x88], 0\n3b je 0x40")));   // just below it
        assert!(only_makes(&after("39 mov eax, 5\n3a mov byte ptr [rax + 8], 1")));   // rax is something else by then
    }

    #[test]
    fn code_after_the_return_counts_when_a_jump_leads_there() {
        let jumps = FIELD.replace("54 mov rax, r14", "52 je 0x5c\n54 mov rax, r14");
        let look = |lines: &str| code_of(to_return(&code(lines)));
        assert_ne!(look(&jumps), look(&jumps.replace("call 0xa00", "call 0xa80")));
        let table = jumps.replace("je 0x5c", "jmp rcx");
        assert_ne!(look(&table), look(&table.replace("call 0xa00", "call 0xa80")));
        let short = FIELD.replace("50 call", "4e je 0x54\n50 call");
        assert_eq!(look(&short), look(&short.replace("call 0xa00", "call 0xa80")));
    }

    #[test]
    fn indirect_calls_keep_their_operand() {
        let kind = |call: &str| steps(&code(&FIELD.replace("50 call 0x980", call)), 10);
        assert_eq!(kind("50 call 0x980"), kind("50 call 0x988"));
        assert_ne!(kind("50 call qword ptr [rax + 0x18]"), kind("50 call qword ptr [rax + 0x20]"));
        assert_ne!(kind("50 call qword ptr [rip + 0x100]"), kind("50 call qword ptr [rip + 0x108]"));   // another slot of the GOT
        assert_ne!(kind("50 call rcx"), kind("50 call 0x980"));
    }

    #[test]
    fn one_function_takes_the_lowest_of_equals_in_any_order() {
        let a = code_of(&code(STRS));
        assert_eq!(one_function(vec![(0x110, a.clone(), 7), (0x10, a.clone(), 7), (0x210, a, 7)], "x"), Ok(0x10));
    }

    #[test]
    fn the_row_s_location_is_the_div_s_own() {
        // 0x1000: forms.rs; 0x2000: another file. The second one only mentions forms.rs.
        let own = code("10 mov rbx, rsi\n14 lea rsi, [rip + 0xfe8]\n18 lea rdi, [rsp + 8]\n1c call 0x900\n20 lea rsi, [rip + 0x1fdc]\n24 call 0x980");
        let other = code("10 lea rdx, [rip + 0xfec]\n14 lea rsi, [rip + 0x1fe8]\n18 lea rdi, [rsp + 8]\n1c call 0x900\n20 lea rsi, [rip + 0xfdc]\n24 call 0x980");
        assert_eq!(location_arg(&own, 3), Some(0x1000));
        assert_eq!(location_arg(&other, 3), Some(0x2000));
        assert_eq!(location_arg(&code("10 lea rsi, [rip + 0xfec]\n14 mov esi, 1\n18 call 0x900"), 2), None);
        assert_eq!(location_arg(&code("10 lea rsi, [rip + 0xfec]\n14 call 0x880\n18 call 0x900"), 2), None);
        assert_eq!(location_arg(&code("10 call 0x900"), 0), None);
    }

    #[test]
    fn copies_of_a_plain_field_share_field_state_new() {
        let at = code(FIELD).iter().position(|x| x.op_str == "0x900").unwrap();
        let kind = |lines: &str| steps(&code(lines), at);
        let own = FIELD.replace("call 0x980", "call 0x988");   // the crate's own copy of what puts the state into the entity
        assert_eq!(one_function(vec![(0x10, kind(FIELD), 1), (0x110, kind(&own), 16)], "x"), Ok(0x110));
        // another function in place of FieldState::new, a call less, the same steps in another order
        for other in [FIELD.replace("38 call 0x900", "38 call 0x908"), FIELD.replace("50 call 0x980\n", ""),
                      FIELD.replace("50 call 0x980\n54 mov rax, r14", "50 mov rax, r14\n54 call 0x980")] {
            assert_eq!(one_function(vec![(0x10, kind(FIELD), 1), (0x110, kind(&other), 16)], "ui_field_state_new"),
                       Err(Miss::Error("ui_field_state_new: 2 different functions fit".into())));
        }
    }

    /// The first 16 instructions of `hex`.
    fn head(hex: &str) -> Vec<Ins> {
        use capstone::prelude::*;
        let code: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        let cs = Capstone::new().x86().mode(arch::x86::ArchMode::Mode64).build().unwrap();
        let insns = cs.disasm_all(&code, 0x1000).unwrap();
        insns.iter().take(16)
            .map(|x| Ins { address: x.address(), size: x.len() as u8, mnemonic: x.mnemonic().unwrap().into(), op_str: x.op_str().unwrap().into() }).collect()
    }

    #[test]
    fn field_text_is_read_off_the_state() {
        // 2.0.102204 and 2.0.102218 differ in where the text is; the twin takes the address of the rope
        let text = |ptr: &str, len: &str| format!("10 lea rdi, [rdx + 0x28]\n14 call 0x900\n18 mov r14, rax\n1c mov rsi, rax\n\
            20 call qword ptr [rdx + 0x18]\n24 mov r15, qword ptr [r14 + {ptr}]\n28 mov r14, qword ptr [r14 + {len}]");
        assert!(reads_text(&code(&text("0x38", "0x40"))));
        assert!(reads_text(&code(&text("0x58", "0x60"))));
        assert!(!reads_text(&code(&text("0x58", "0x68"))));                               // no pair
        assert!(!reads_text(&code(&text("0x58", "0x60").replace("mov r14, rax", "mov r12, rax"))));   // not off the state
        assert!(!reads_text(&code("18 mov r14, rax\n1c mov rdi, rsp\n20 call qword ptr [rdx + 0x18]\n24 add r14, 0x140")));
    }

    /// The heads patcher/tests/test_canary_drift.py checks the Python with.
    #[test]
    fn app_notify_stores_its_id_pair() {
        // 2.0.102086: six pushes, sub rsp, 0xc8; mov ebp, edx; ..; mov [rsp], esi; mov [rsp + 4], edx
        let yes = ["554157415641554154534881ecc800000089d54189f74989fd89342489542404",
                   "89d1893424894c2404"];   // 2.0.102033: mov ecx, edx; mov [rsp], esi; mov [rsp + 4], ecx
        for hex in yes { assert!(stores_id_pair(&head(hex)), "{hex}"); }
        let no = ["5541565348837f4800757589d589f34989fe48c74748ffffffff",   // the ids kept in ebx, ebp
                  "4156534883ec284c89cb4d89c14989c889d189f24889fe4c8d7424104c89",   // mov ecx, edx, no stores
                  "893424895c2404"];   // the high half from a register that is not edx
        for hex in no { assert!(!stores_id_pair(&head(hex)), "{hex}"); }
    }

    #[test]
    fn max_unique_misses_on_a_tie() {
        assert_eq!(max_unique([3u64, 5, 4], |x| x, "x"), Ok(Some(5)));
        assert_eq!(max_unique(Vec::<u64>::new(), |x| x, "x"), Ok(None));
        // a tie below the maximum is no matter
        assert_eq!(max_unique([0x10i64, 0x20, 0x30], |o| if o == 0x30 { 2 } else { 1 }, "x"), Ok(Some(0x30)));
        assert_eq!(max_unique([0x10i64, 0x20, 0x30], |o| if o == 0x10 { 1 } else { 2 }, "ui_button_icon"),
                   Err(Miss::Error("ui_button_icon: 0x20 and 0x30 tie with 2 each".into())));
    }
}
