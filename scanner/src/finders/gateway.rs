//! Ports `sym_gateway_peek` and `_linux_gateway` (phxpatch.py): the gateway hooks on Linux.
//! See the Python docstrings for how peek, its two callers, the from_utf8 GOT slot and decode's
//! callers are told apart. `ws_next` ports `_gateway_ws` (the Windows finder); the Python Linux scan
//! has no finder for it (patcher/cinder_symbols.py LINUX_RUST_ONLY).
use super::util::{hex, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub struct Gateway {
    pub parse_a: u64,
    pub decode: u64,
    pub utf8_got: u64,
    pub utf8_ret_a: u64,
    pub utf8_ret_b: u64,
    pub decode_text: u64,
    pub on_message: u64,
    pub poll: u64,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name == "gateway_peek" {
        return gateway_peek(s);
    }
    if name == "gateway_ws_next" {
        return Ok(ws_next(s)?.next);
    }
    let g = find(s)?;
    Ok(match name {
        "gateway_parse_a" => g.parse_a,
        "gateway_decode" => g.decode,
        "gateway_utf8_got" => g.utf8_got,
        "gateway_utf8_ret_a" => g.utf8_ret_a,
        "gateway_utf8_ret_b" => g.utf8_ret_b,
        "gateway_decode_text" => g.decode_text,
        "gateway_on_message" => g.on_message,
        "gateway_poll" => g.poll,
        _ => return Err(Miss::Error(format!("_linux_gateway has no {name}"))),
    })
}

/// `sym_gateway_peek`: the raw-JSON peek over every inbound gateway message (gateway/src/compression.rs).
pub fn gateway_peek(s: &Scan) -> R<u64> {
    // Python computes this and drops it; kept for its error (a site outside any function).
    s.funcs_referencing("\"READY\"")?;
    let mut exact = BTreeSet::new();
    for st in s.strings("\"READY\"") {
        for site in s.refs(st) {
            exact.insert(s.func_of(site)?);
        }
    }
    if exact.len() != 1 {
        miss!("gateway_peek: expected 1 function referencing '\"READY\"', found {}", exact.len());
    }
    let (beg, end) = exact.into_iter().next().unwrap();
    let head = s.disasm(beg, end.min(beg + 0x60))?;
    if !head.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(", 0x7b")) {
        miss!("gateway_peek: no '{{' check at function start");
    }
    Ok(beg)
}

pub fn find(s: &Scan) -> R<Arc<Gateway>> {
    s.memo("_linux_gateway", || search(s))
}

/// Starts of the functions calling `target` (`{img.func_of(c)[0] for c in _call_sites(img, target)}`).
fn caller_funcs(s: &Scan, target: u64) -> R<BTreeSet<u64>> {
    let mut out = BTreeSet::new();
    for c in s.call_sites(target) {
        out.insert(s.func_of(c)?.0);
    }
    Ok(out)
}

/// `utf8_sites(func)` in `_linux_gateway`: GOT calls (ff 15) followed by the call to peek within 12
/// instructions, as (site, slot).
fn utf8_sites(s: &Scan, func: u64, peek: u64) -> R<Vec<(u64, u64)>> {
    let (b, e) = s.func_of(func)?;
    let ins = s.disasm(b, e)?;
    let want = hex(peek);
    let mut out = Vec::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "call" || x.op_str != want { continue; }
        for y in ins[k.saturating_sub(12)..k].iter().rev() {
            if y.mnemonic == "call" {
                let raw = s.img.read(y.address, 6);
                if raw.len() >= 6 && raw[..2] == [0xff, 0x15] {
                    let disp = i32::from_le_bytes(raw[2..6].try_into().unwrap()) as i64;
                    out.push((y.address, (y.address as i64 + 6 + disp) as u64));
                }
                break;
            }
        }
    }
    Ok(out)
}

/// Python's `int(x, 0)` for the stack offsets capstone prints ("0x10" or "8").
fn int0(t: &str) -> Option<i64> {
    match t.strip_prefix("0x") {
        Some(h) => i64::from_str_radix(h, 16).ok(),
        None => t.parse().ok(),
    }
}

/// `stores_ptr_len(ops)` in `_linux_gateway`: {ptr, len} stored from rdx/rcx in adjacent stack slots.
fn stores_ptr_len(ops: &[(&str, &str)]) -> bool {
    let mut at: BTreeMap<&str, BTreeSet<i64>> = BTreeMap::new();
    for &(m, o) in ops {
        if m != "mov" { continue; }
        if let Some(c) = rmatch(r"qword ptr \[rsp(?: \+ (0x[0-9a-f]+|\d+))?\], (rdx|rcx)$", o) {
            let k = int0(c.get(1).map_or("0", |g| g.as_str())).unwrap_or(0);
            at.entry(c.get(2).unwrap().as_str()).or_default().insert(k);
        }
    }
    let (rdx, rcx) = (at.get("rdx"), at.get("rcx"));
    match (rdx, rcx) {
        (Some(d), Some(c)) => d.iter().any(|k| c.contains(&(k + 8))),
        _ => false,
    }
}

fn search(s: &Scan) -> R<Gateway> {
    let peek = gateway_peek(s)?;
    let callers: Vec<u64> = caller_funcs(s, peek)?.into_iter().collect();
    if callers.len() != 2 {
        miss!("gateway: expected 2 callers of gateway_peek, found {}", callers.len());
    }
    let mut pa = Vec::new();
    for &f in &callers {
        for c in s.call_sites(f) {
            let g = s.func_of(c)?.0;
            if callers.contains(&g) && g != f {
                pa.push(f);
                break;
            }
        }
    }
    if pa.len() != 1 {
        miss!("gateway: expected 1 parser called by the other peek caller, found {}", pa.len());
    }
    let parse_a = pa[0];
    let decode = *callers.iter().find(|&&f| f != parse_a).unwrap();

    let (a, b) = (utf8_sites(s, parse_a, peek)?, utf8_sites(s, decode, peek)?);
    if a.len() != 1 || b.len() != 1 || a[0].1 != b[0].1 {
        miss!("gateway: expected one from_utf8 GOT call before each peek, found {}+{}", a.len(), b.len());
    }
    let slot = a[0].1;
    let (g0, gn) = s.img.got;
    if !(g0 <= slot && slot < g0 + gn) {
        miss!("gateway: from_utf8 slot {slot:#x} is not in .got");
    }
    // decode's small callers: decode_text builds {ptr, len} on the stack; on_message takes the
    // transport's inflater (lea r, [rsi + 0x3xx]).
    let (mut dt, mut om) = (Vec::new(), Vec::new());
    for f in caller_funcs(s, decode)? {
        let (fb, fe) = s.func_of(f)?;
        let xs = s.disasm(fb, fe.min(fb + 0x80))?;
        let ops: Vec<(&str, &str)> = xs.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
        if fe - fb <= 0x60 && stores_ptr_len(&ops) {
            dt.push(f);
        } else if ops.iter().any(|&(m, o)| m == "lea" && rmatch(r"r\w+, \[r(si|14) \+ 0x3[0-9a-f]{2}\]$", o).is_some()) {
            om.push(f);
        }
    }
    if dt.len() != 1 || om.len() != 1 {
        miss!("gateway: expected 1 decode_text and 1 on_message among decode's callers, found {}+{}", dt.len(), om.len());
    }
    let polls = caller_funcs(s, om[0])?;
    if polls.len() != 1 {
        miss!("gateway: expected 1 caller of on_message, found {}", polls.len());
    }
    Ok(Gateway {
        parse_a,
        decode,
        utf8_got: slot,
        utf8_ret_a: a[0].0 + 6,
        utf8_ret_b: b[0].0 + 6,
        decode_text: dt[0],
        on_message: om[0],
        poll: polls.into_iter().next().unwrap(),
    })
}

/// gateway_ws_next(out, stream, cx) and the tag of its Ready(Message) result (field ws_message_tag).
pub struct WsNext {
    pub next: u64,
    pub message_tag: i64,
}

/// `{"ws_message_tag": _gateway_ws(img)["message_tag"]}`.
pub fn fields(s: &Scan) -> R<Fields> {
    Ok(vec![("ws_message_tag".into(), ws_next(s)?.message_tag)])
}

/// The gateway task's select over its inputs (websocket messages, timers, commands): the one call in
/// gateway_poll whose result tag is compared with -2 (Pending) and then switched on, tag - N, with a
/// case per input. The Message case is the one that switches again, on the message's own tag - 2: entry 0
/// (Text) calls gateway_decode_text, entry 1 (Binary, tag 3) gateway_on_message with ptr and len from
/// the result. So all the runtime writes into an injected result (core/vpcore.cpp ws_next_hook) is read here.
fn ws_next(s: &Scan) -> R<std::sync::Arc<WsNext>> {
    s.memo("_lx_ws_next", || {
        let g = find(s)?;
        let (b, e) = s.func_of(g.poll)?;
        let ins = s.disasm(b, e)?;
        let code = Code {
            from: &|at| if (b..e).contains(&at) { s.disasm(at, e.min(at + 0x400)).unwrap_or_default() } else { vec![] },
            entry: &|table, k| Some((table as i64 + i32::from_le_bytes(s.img.bytes(table + 4 * k, 4)?.try_into().ok()?) as i64) as u64),
        };
        let (mut hits, mut why) = (Vec::new(), Vec::new());
        for (k, x) in ins.iter().enumerate() {
            let Some(next) = call_target(x) else { continue };
            match select_at(&ins, k, &code, g.decode_text, g.on_message) {
                Some(Ok(tag)) => hits.push((next, tag)),
                Some(Err(m)) => why.push(m.msg().to_string()),
                None => {}
            }
        }
        if hits.is_empty() && !why.is_empty() { miss!("gateway_ws_next: {}", why.join("; ")); }
        let (next, message_tag) = one(hits, "gateway_ws_next: selects in gateway_poll with a Message case")?;
        if s.lx_callers(next).len() != 1 { miss!("gateway_ws_next: {next:#x} has callers besides gateway_poll's select"); }
        Ok(WsNext { next, message_tag })
    })
}

/// gateway_poll's code from an address on, and entry k of a jump table.
struct Code<'a> {
    from: &'a dyn Fn(u64) -> Vec<Ins>,
    entry: &'a dyn Fn(u64, u64) -> Option<u64>,
}

fn call_target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

/// What a register or stack slot holds: the qword at this offset of the select's result, or the
/// address base + offset.
#[derive(Clone, Debug, PartialEq)]
enum Val { Out(i64), Addr(String, i64) }

/// The values followed along one straight path (branches not taken).
#[derive(Clone, Default)]
struct Track(BTreeMap<String, Val>);

/// The 64-bit register an operand names ("eax" -> "rax"), "" for memory and numbers.
fn full(op: &str) -> String {
    if let Some(m) = rmatch(r"(r\d+)[dwb]?$", op) { return m[1].into(); }
    if let Some(m) = rmatch(r"[re]?([abcd]x|[sd]i|[sb]p)$", op) { return format!("r{}", &m[1]); }
    if let Some(m) = rmatch(r"([abcd])[lh]$", op) { return format!("r{}x", &m[1]); }
    if let Some(m) = rmatch(r"([sd]i|[sb]p)l$", op) { return format!("r{}", &m[1]); }
    if op.starts_with("xmm") && !op.contains(' ') { return op.into(); }   // (not "xmmword ptr [..]")
    String::new()
}

impl Track {
    /// `[reg]`, `[reg + off]` as (base, offset), through a register that holds an address.
    fn place(&self, op: &str) -> Option<(String, i64)> {
        let m = rmatch(r"(?:\w+ ptr )?\[(r\w+)(?: ([+-]) (0x[0-9a-f]+|\d+))?\]$", op)?;
        if &m[1] == "rip" { return None; }
        let off = m.get(3).map_or(Some(0), |v| parse_int(v.as_str()))? * if m.get(2).is_some_and(|s| s.as_str() == "-") { -1 } else { 1 };
        Some(match self.0.get(&m[1]) {
            Some(Val::Addr(base, o)) => (base.clone(), o + off),
            _ => (m[1].into(), off),
        })
    }

    fn get(&self, key: &str) -> Option<Val> { self.0.get(key).cloned() }
    fn mem(&self, at: &(String, i64), more: i64) -> Option<Val> { self.get(&format!("[{}+{:#x}]", at.0, at.1 + more)) }

    fn set(&mut self, key: String, v: Option<Val>) {
        match v { Some(v) => self.0.insert(key, v), None => self.0.remove(&key) };
    }

    /// A register changes: what was known through it as a base is gone too.
    fn set_reg(&mut self, reg: &str, v: Option<Val>) {
        let (old, half) = (format!("[{reg}+"), format!("{reg}+"));   // xmm registers: two halves
        self.0.retain(|k, x| !k.starts_with(&old) && !k.starts_with(&half) && !matches!(x, Val::Addr(b, _) if b == reg));
        self.set(reg.into(), v);
    }

    fn step(&mut self, x: &Ins) {
        if x.mnemonic == "call" {
            for r in ["rax", "rcx", "rdx", "rsi", "rdi", "r8", "r9", "r10", "r11"] { self.set_reg(r, None); }
            self.0.retain(|k, _| !k.starts_with("xmm"));
            return;
        }
        if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "nop") || x.mnemonic.starts_with('j') { return; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let (to, from) = (full(dst), full(src));
        let wide = matches!(x.mnemonic.as_str(), "movups" | "movaps" | "movupd" | "movapd" | "movdqu" | "movdqa");
        if wide && !to.is_empty() {
            let at = self.place(src);
            for i in [0, 8] { let v = at.as_ref().and_then(|a| self.mem(a, i)); self.set(format!("{to}+{i}"), v); }
        } else if !to.is_empty() {
            // a 32-bit move drops the upper half: only whole registers are followed
            let v = if to != dst { None } else {
                match x.mnemonic.as_str() {
                    "mov" if !from.is_empty() => (from == src).then(|| self.get(&from)).flatten(),
                    "mov" => self.place(src).and_then(|a| self.mem(&a, 0)),
                    "lea" => self.place(src).map(|(b, o)| Val::Addr(b, o)),
                    _ => None,
                }
            };
            self.set_reg(&to, v);
        } else if let Some(at) = self.place(dst) {
            let size = if dst.starts_with("xmmword") { 16 } else { 8 };   // a smaller store counts as 8: it only forgets more
            let had = |k: &str| k.strip_prefix(&format!("[{}+", at.0)).and_then(|r| parse_int(r.trim_end_matches(']')));
            self.0.retain(|k, _| had(k).is_none_or(|o| o + 8 <= at.1 || o >= at.1 + size));
            for i in (0..size).step_by(8) {
                let v = if wide { self.get(&format!("{from}+{i}")) } else if x.mnemonic == "mov" && from == src { self.get(&from) } else { None };
                self.set(format!("[{}+{:#x}]", at.0, at.1 + i), v);
            }
        }
    }
}

/// `sub R, N; mov ecx, K; cmovge/cmovae rcx, R; lea T; movsxd; add; jmp` at `i`, R holding the
/// result's qword `off`: (N, K, the jump table).
fn switch(ins: &[Ins], i: usize, t: &Track, off: i64) -> Option<(i64, i64, u64)> {
    let w = ins.get(i..i + 7)?;
    if w.iter().map(|x| x.mnemonic.as_str()).zip(["sub", "mov", "cmov", "lea", "movsxd", "add", "jmp"]).any(|(m, p)| !m.starts_with(p)) { return None; }
    let (reg, n) = w[0].op_str.split_once(", ")?;
    let (cnt, k) = w[1].op_str.split_once(", ")?;
    if t.get(reg) != Some(Val::Out(off)) || !matches!(w[2].mnemonic.as_str(), "cmovge" | "cmovae") || w[2].op_str != format!("{}, {reg}", full(cnt)) { return None; }
    if Some(w[6].op_str.as_str()) != w[4].op_str.split(',').next() { return None; }
    Some((parse_int(n)?, parse_int(k)?, rip_target(&w[3])?))
}

/// Whether the call at ins[k] is the select, and the tag of its Message result: None when it is
/// another call, Err when it is a select that does not hold what the runtime needs.
fn select_at(ins: &[Ins], k: usize, code: &Code, decode_text: u64, on_message: u64) -> Option<R<i64>> {
    let near = &ins[k + 1..ins.len().min(k + 6)];
    if !near.iter().any(|x| x.mnemonic == "cmp" && x.op_str.ends_with(", -2")) { return None; }
    let mut t = Track::default();
    for x in &ins[k.saturating_sub(12)..k] { t.step(x); }
    let Some(Val::Addr(base, at)) = t.get("rdi") else { return None };   // out
    if !matches!(t.get("rsi"), Some(Val::Addr(..))) { return None; }      // &mut the select's futures
    t.step(&ins[k]);
    for i in (0..0xa8).step_by(8) { t.set(format!("[{base}+{:#x}]", at + i), Some(Val::Out(i))); }
    // Pending is told apart first, then the tag is switched on
    let (mut pending, mut found) = (false, None);
    for i in k + 1..ins.len().min(k + 60) {
        if let Some(sw) = switch(ins, i, &t, 0) { found = Some(sw); break; }
        if ins[i].mnemonic == "call" && !pending { return None; }
        let tag = ins[i].op_str.strip_suffix(", -2").filter(|_| ins[i].mnemonic == "cmp").and_then(|r| t.get(r));
        pending |= tag == Some(Val::Out(0)) && ins.get(i + 1).is_some_and(|x| x.mnemonic == "je");
        t.step(&ins[i]);
    }
    let (n, kinds, table) = found.filter(|_| pending)?;
    // the shorter selects in the same function (HELLO, reconnecting) have 1 and 3 kinds
    if !(0x10..=0x40).contains(&n) || !(5..=12).contains(&kinds) { return None; }
    let mut tags = Vec::new();
    for case in 0..kinds {
        let Some(to) = (code.entry)(table, case as u64) else { return Some(Err(Miss::Error(format!("no jump table entry {case}")))) };
        if message_case(to, &t, code, decode_text, on_message) { tags.push(n + case); }
    }
    if tags.len() != 1 {
        return Some(Err(Miss::Error(format!("expected 1 Message case of the {kinds} at tag - {n:#x}, found {tags:?}"))));
    }
    Some(Ok(tags[0]))
}

/// Whether the case at `to` handles a websocket message { tag, cap, ptr, len } at the result's +8:
/// Text (2) goes to gateway_decode_text and Binary (3) to gateway_on_message, with ptr and len. Before
/// that the tags -1 (the socket's error) and -2 (its end) are told apart.
fn message_case(to: u64, t: &Track, code: &Code, decode_text: u64, on_message: u64) -> bool {
    let (mut t, ins) = (t.clone(), (code.from)(to));
    let mut ends = [false; 2];
    for (i, x) in ins.iter().enumerate() {
        for (k, end) in [", -1", ", -2"].iter().enumerate() {
            let tag = x.op_str.strip_suffix(end).filter(|_| x.mnemonic == "cmp").and_then(|r| t.get(&full(r)));
            ends[k] |= tag == Some(Val::Out(8)) && ins.get(i + 1).is_some_and(|x| x.mnemonic == "je");
        }
        if let Some((2, _, table)) = switch(&ins, i, &t, 8).filter(|_| ends == [true; 2]) {
            return [(0, decode_text), (1, on_message)].iter()
                .all(|&(k, f)| (code.entry)(table, k).is_some_and(|at| hands_over(&(code.from)(at), t.clone(), f)));
        }
        if x.mnemonic == "ret" || x.mnemonic == "jmp" { return false; }
        t.step(x);
    }
    false
}

/// Whether `ins` calls `f(out, transport, ptr, len, ..)` with the message's ptr and len, before it
/// goes anywhere else.
fn hands_over(ins: &[Ins], mut t: Track, f: u64) -> bool {
    for x in ins {
        if call_target(x) == Some(f) { return t.get("rdx") == Some(Val::Out(0x18)) && t.get("rcx") == Some(Val::Out(0x20)); }
        if x.mnemonic == "ret" || x.mnemonic == "jmp" { return false; }
        t.step(x);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: u64 = 0x5000;
    const BINARY: u64 = 0x6000;

    /// gateway_poll's select in the shape of 2.0.101989: `kinds` cases from tag 0x18, table 0x900, and the
    /// Message case (0x200) with the message's own switch, table 0xa00. Instructions are one byte long.
    fn poll(kinds: i64) -> BTreeMap<u64, Vec<String>> {
        let l = |s: &str| s.split("; ").map(String::from).collect::<Vec<_>>();
        BTreeMap::from([
            (0x100, l(&format!("lea rsi, [rbx + 0xa58]; lea r13, [rsp + 0xd0]; mov rdi, r13; mov rdx, qword ptr [rsp + 8]; call 0x4000; \
                mov r14, qword ptr [rsp + 0xd0]; cmp r14, -2; je 0x7000; mov rax, qword ptr [rsp + 0x108]; mov qword ptr [rsp + 0x470], rax; \
                movups xmm0, xmmword ptr [rsp + 0xd8]; movups xmm1, xmmword ptr [rsp + 0xe8]; movaps xmmword ptr [rsp + 0x450], xmm1; \
                movaps xmmword ptr [rsp + 0x440], xmm0; lea r12, [rbx + 0x8a8]; mov rdi, r12; call 0x4100; mov rax, r14; sub rax, 0x18; \
                mov ecx, {}; cmovge rcx, rax; lea rax, [rip + {:#x}]; movsxd rcx, dword ptr [rax + rcx*4]; add rcx, rax; jmp rcx",
                if kinds < 10 { kinds.to_string() } else { format!("{kinds:#x}") }, 0x900 - 0x116))),
            (0x200, l(&format!("lea r15, [rbx + 0x620]; movaps xmm0, xmmword ptr [rsp + 0x440]; movaps xmm1, xmmword ptr [rsp + 0x450]; \
                movups xmmword ptr [rbx + 0x620], xmm0; movups xmmword ptr [rbx + 0x630], xmm1; mov r14, qword ptr [rbx + 0x610]; \
                call 0x4200; jne 0x206; mov rax, qword ptr [r15]; cmp rax, -1; je 0x7000; cmp eax, -2; je 0x7000; sub rax, 2; mov ecx, 2; \
                cmovae rcx, rax; lea rax, [rip + {:#x}]; movsxd rcx, dword ptr [rax + rcx*4]; add rcx, rax; jmp rcx", 0xa00 - 0x211))),
            (0x300, l("jmp 0x7000")),
            (0x400, l("mov rax, qword ptr [rbx + 0x638]; mov qword ptr [rsp + 0xe0], rax; movups xmm0, xmmword ptr [rbx + 0x628]; \
                movaps xmmword ptr [rsp + 0xd0], xmm0; call 0x4300; mov r15, qword ptr [rsp + 0xd8]; mov rbp, qword ptr [rsp + 0xe0]; \
                call qword ptr [rax + 0x18]; lea rdi, [rsp + 0x3e0]; mov rsi, r14; mov rdx, r15; mov rcx, rbp; mov r8, rax; call 0x5000; jmp 0x7000")),
            (0x500, l("mov rax, qword ptr [rbx + 0x638]; mov qword ptr [rsp + 0x220], rax; movups xmm0, xmmword ptr [rbx + 0x628]; \
                movaps xmmword ptr [rsp + 0x210], xmm0; mov r15, qword ptr [rsp + 0x218]; mov rbp, qword ptr [rsp + 0x220]; \
                mov rdx, r15; mov rcx, rbp; call 0x6000; ret")),
        ])
    }

    fn ins(at: u64, lines: &[String]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l, ""));
            Ins { address: at + i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// The answer for the first call in `p`, the Message case at `case`.
    fn select(p: &BTreeMap<u64, Vec<String>>, case: &[u64]) -> Option<R<i64>> {
        let main = ins(0x100, &p[&0x100]);
        let k = main.iter().position(|x| x.mnemonic == "call").unwrap();
        let code = Code {
            from: &|at| p.get(&at).map_or(vec![], |l| ins(at, l)),
            entry: &|table, k| match table {
                0x900 => Some(if case.contains(&k) { 0x200 } else { 0x300 }),
                0xa00 => Some([0x400, 0x500, 0x300][k as usize]),
                t => panic!("table {t:#x}"),
            },
        };
        select_at(&main, k, &code, TEXT, BINARY)
    }

    /// `poll(8)` with one line's text changed.
    fn with(from: &str, to: &str) -> Option<R<i64>> {
        let mut p = poll(8);
        let mut n = 0;
        for l in p.values_mut().flatten() { if l == from { *l = to.into(); n += 1; } }
        assert!(n > 0, "{from}");
        select(&p, &[3])
    }

    #[test]
    fn the_message_tag_of_the_gateways_select() {
        for kinds in 5..=12 {
            assert_eq!(select(&poll(kinds), &[3]), Some(Ok(0x18 + 3)), "{kinds}");
            assert_eq!(select(&poll(kinds), &[kinds as u64 - 1]), Some(Ok(0x18 + kinds - 1)), "{kinds}");
        }
        assert_eq!(with("sub rax, 0x18", "sub rax, 0x17"), Some(Ok(26)));   // 2.0.101686
    }

    #[test]
    fn other_selects_are_passed_over() {
        for kinds in [1, 3, 4, 13] { assert_eq!(select(&poll(kinds), &[3]), None, "{kinds}"); }
        for (from, to) in [("sub rax, 0x18", "sub rax, 2"), ("cmp r14, -2", "cmp r14, -3"), ("mov rdi, r13", "mov rdi, r12"),
                           ("mov rax, r14", "mov rax, r15"), ("mov r14, qword ptr [rsp + 0xd0]", "mov r14, qword ptr [rsp + 0xd8]")] {
            assert_eq!(with(from, to), None, "{to}");
        }
    }

    #[test]
    fn a_message_laid_out_differently_is_refused() {
        assert!(matches!(select(&poll(8), &[]), Some(Err(_))));
        assert!(matches!(select(&poll(8), &[3, 5]), Some(Err(_))));
        for (from, to) in [("sub rax, 2", "sub rax, 1"),                                 // Binary is not 3
                           ("mov rax, qword ptr [r15]", "mov rax, qword ptr [r15 + 8]"),   // the tag elsewhere
                           ("mov r15, qword ptr [rsp + 0x218]", "mov r15, qword ptr [rsp + 0x210]"),   // ptr first
                           ("mov rcx, rbp", "mov ecx, ebp"),
                           ("cmp rax, -1", "cmp rax, -3"), ("cmp eax, -2", "cmp ecx, -2"),   // the socket's end told in another way
                           ("call 0x6000", "call 0x6001"), ("call 0x5000", "call 0x5001")] {
            assert!(matches!(with(from, to), Some(Err(_))), "{to}");
        }
    }
}
