//! Ports `sym_gateway_peek` and `_linux_gateway` (phxpatch.py): the gateway hooks on Linux.
//! See the Python docstrings for how peek, its two callers, the from_utf8 GOT slot and decode's
//! callers are told apart.
use super::util::{hex, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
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

/// Where gateway_poll waits for its next input, and the tag of a websocket message there.
pub struct WsNext {
    pub next: u64,
    pub message_tag: i64,
}

/// `{"ws_message_tag": _}` (cinder-scan only, like gateway_ws_next).
pub fn ws_fields(s: &Scan) -> R<Fields> {
    Ok(vec![("ws_message_tag".to_string(), ws_next(s)?.message_tag)])
}

/// gateway_ws_next(out, &{flags, inputs}, cx), phxpatch's `_gateway_ws` for the Linux code: the
/// task's poll of its merged input (websocket messages, commands, timers), the one call in
/// gateway_poll whose result tag is compared with -2 (Poll::Pending) and goes through a jump table
/// one of whose cases, and only one, decodes a text message. That case's tag is Ready(Message)'s,
/// which the runtime writes when it injects.
pub fn ws_next(s: &Scan) -> R<Arc<WsNext>> {
    s.memo("gateway_ws_next", || {
        let g = find(s)?;
        let (b, e) = s.func_of(g.poll)?;
        let ins = s.disasm(b, e)?;
        let mut hits = Vec::new();
        for d in dispatches(&ins) {
            let mut msg = Vec::new();
            for case in 0..d.kinds {
                let raw = s.img.read(d.table + 4 * case, 4);
                if raw.len() < 4 { break; }
                let at = (d.table as i64 + i32::from_le_bytes(raw[..4].try_into().unwrap()) as i64) as u64;
                if !(b..e).contains(&at) { break; }
                if reaches(&s.disasm(at, e.min(at + 0x400))?, g.decode_text) { msg.push(case); }
            }
            if msg.len() == 1 { hits.push((d.next, d.base + msg[0] as i64)); }
        }
        hits.sort();
        hits.dedup();
        match hits[..] {
            [(next, message_tag)] => Ok(WsNext { next, message_tag }),
            _ => miss!("gateway_ws_next: expected 1 input poll with 1 Message case in gateway_poll, found {}", hits.len()),
        }
    })
}

/// A poll whose result is taken apart by a jump table: `next` called, tag - `base` the case.
struct Dispatch { next: u64, base: i64, kinds: u64, table: u64 }

/// Every `call F; mov R, [out]; cmp R, -2` in `ins` followed by `mov rax, R; sub rax, base; mov ecx,
/// kinds; cmovge rcx, rax; lea rax, [table]` (Linux keeps the default case, `kinds`, last in the table).
fn dispatches(ins: &[Ins]) -> Vec<Dispatch> {
    let mut out = Vec::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "call" || !x.op_str.starts_with("0x") { continue; }
        let Some(reg) = ins[k + 1..].iter().take(4).filter(|y| y.mnemonic == "cmp")
            .find_map(|y| rmatch(r"(r\w+), -2$", &y.op_str).map(|m| m[1].to_string())) else { continue };
        let body = &ins[k + 1..ins.len().min(k + 70)];
        for j in 0..body.len().saturating_sub(4) {
            let w = &body[j..];
            if w[0].mnemonic != "mov" || w[0].op_str != format!("rax, {reg}") || w[1].mnemonic != "sub"
                || w[2].mnemonic != "mov" || w[3].mnemonic != "cmovge" || w[3].op_str != "rcx, rax" { continue; }
            let base = rmatch(r"rax, (0x[0-9a-f]+)$", &w[1].op_str).and_then(|m| parse_int(&m[1]));
            let kinds = rmatch(r"ecx, (0x[0-9a-f]+|\d+)$", &w[2].op_str).and_then(|m| int0(&m[1]));
            let table = w[4..].iter().take(4).find(|y| y.mnemonic == "lea" && y.op_str.starts_with("rax,")).and_then(rip_target);
            let (Some(base), Some(kinds), Some(table)) = (base, kinds, table) else { continue };
            if (0x10..=0x40).contains(&base) && (5..=12).contains(&kinds) {
                let Some(next) = parse_int(&x.op_str) else { continue };
                out.push(Dispatch { next: next as u64, base, kinds: kinds as u64, table });
            }
            break;
        }
    }
    out
}

/// Whether the code from its start to its first direct jump or return calls `target`.
fn reaches(ins: &[Ins], target: u64) -> bool {
    let want = hex(target);
    for x in ins {
        if x.mnemonic == "ret" || (x.mnemonic == "jmp" && x.op_str.starts_with("0x")) { return false; }
        if x.mnemonic == "call" && x.op_str == want { return true; }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::finders::util::asm;

    /// 2.0.102170's poll of the task's input, cut to what matters.
    const POLL: &str = "mov rdx, qword ptr [rsp + 8]; call 0x180a1810; mov r14, qword ptr [rsp + 0xd0]; cmp r14, -2; je 0x17a718c0; \
        mov rax, qword ptr [rsp + 0x108]; call 0x17734460; mov rax, r14; sub rax, 0x18; mov ecx, 8; cmovge rcx, rax; \
        lea rax, [rip + 0x1000]; movsxd rcx, dword ptr [rax + rcx*4]; add rcx, rax; jmp rcx";

    #[test]
    fn reads_the_dispatch_of_a_polled_input() {
        let d = dispatches(&asm(POLL));
        assert_eq!(d.iter().map(|d| (d.next, d.base, d.kinds)).collect::<Vec<_>>(), [(0x180a1810, 0x18, 8)]);
        for (from, to) in [("cmp r14, -2", "cmp r14, -1"), ("mov ecx, 8", "mov ecx, 3"), ("sub rax, 0x18", "sub rax, 2"),
                           ("mov rax, r14", "mov rax, r12"), ("cmovge", "cmovae"), ("lea rax", "lea rdx")] {
            assert!(POLL.contains(from));
            assert!(dispatches(&asm(&POLL.replacen(from, to, 1))).is_empty(), "{from} -> {to}");
        }
    }

    #[test]
    fn a_case_reaches_its_call_before_it_leaves() {
        assert!(reaches(&asm("mov rax, 1; je 0x10; jmp rcx; call 0x20"), 0x20));   // an inner jump table goes on
        assert!(!reaches(&asm("mov rax, 1; jmp 0x10; call 0x20"), 0x20));
        assert!(!reaches(&asm("ret ; call 0x20"), 0x20));
        assert!(!reaches(&asm("call 0x21"), 0x20));
    }
}
