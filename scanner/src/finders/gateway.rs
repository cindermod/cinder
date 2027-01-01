//! Ports `sym_gateway_peek` and `_linux_gateway` (phxpatch.py): the gateway hooks on Linux.
//! See the Python docstrings for how peek, its two callers, the from_utf8 GOT slot and decode's
//! callers are told apart.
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
        return Ok(ws_next(s)?.0);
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

/// Field ws_message_tag: the tag of gateway_ws_next's websocket message.
pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("ws_message_tag".into(), ws_next(s)?.1)]) }

/// gateway_ws_next(out (rdi), stream (rsi), cx (rdx)), the gateway task's poll of all it waits for, and the tag
/// of a websocket message in `out` (`_gateway_ws`, phxpatch.py, for Windows).
fn ws_next(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_gateway_ws", || {
        let g = find(s)?;
        let ins = s.lx_body(g.poll, None)?;
        let found = one(selects(&ins), "gateway_ws_next (the poll in gateway_poll whose result is told apart by a table)")?;
        let message = one((0..found.kinds).filter(|&k| {
            let case = jump_table(s, found.table, k).map(|at| block(&ins, at)).unwrap_or_default();
            is_message(case, |table, k| jump_table(s, table, k).map(|at| block(&ins, at)).unwrap_or_default(), g.decode_text, g.on_message)
        }), "ws_message_tag: the kind whose text goes to gateway_decode_text and whose bytes go to gateway_on_message")?;
        Ok((found.next, found.base + message as i64))
    })
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
struct Select { next: u64, base: i64, kinds: u64, table: u64 }

/// The calls whose result is compared with -2 (Poll::Pending) and then goes through a jump table on tag - base:
/// `mov rax, <tag>; sub rax, base; mov ecx, kinds; cmovge rcx, rax; lea rax, [rip + table]`. Any other tag is one
/// more kind, the last. The task's wait for the first message is such a call too, with 3 kinds.
fn selects(ins: &[Ins]) -> Vec<Select> {
    let mut out = Vec::new();
    for (k, x) in ins.iter().enumerate() {
        let Some(next) = (x.mnemonic == "call").then(|| parse_int(&x.op_str)).flatten() else { continue };
        let after = |n: usize| &ins[k + 1..(k + 1 + n).min(ins.len())];
        let Some(tag) = after(4).iter().filter(|y| y.mnemonic == "cmp").find_map(|y| rmatch(r"(r\w+), -2$", &y.op_str).map(|m| m[1].to_string())) else { continue };
        for w in after(60).windows(5) {
            if !(w[0].mnemonic == "mov" && w[0].op_str == format!("rax, {tag}") && w[1].mnemonic == "sub" && w[2].mnemonic == "mov"
                && w[3].mnemonic == "cmovge" && w[3].op_str == "rcx, rax") { continue; }
            let (Some(b), Some(n)) = (rmatch(r"rax, (0x[0-9a-f]+)$", &w[1].op_str), rmatch(r"ecx, (0x[0-9a-f]+|\d+)$", &w[2].op_str)) else { continue };
            let (base, kinds) = (parse_int(&b[1]).unwrap(), parse_int(&n[1]).unwrap());
            let (true, Some(table)) = (w[4].mnemonic == "lea", rip_target(&w[4])) else { continue };
            if (0x10..=0x40).contains(&base) && (5..=12).contains(&kinds) {
                out.push(Select { next: next as u64, base, kinds: kinds as u64, table });
            }
            break;
        }
    }
    out
}

/// Entry `k` of a jump table of offsets from the table.
fn jump_table(s: &Scan, table: u64, k: u64) -> Option<u64> {
    let raw = s.img.bytes(table + 4 * k, 4)?;
    Some((table as i64 + i32::from_le_bytes(raw.try_into().ok()?) as i64) as u64)
}

/// The code from `at` to its first jmp or ret.
fn block(ins: &[Ins], at: u64) -> &[Ins] {
    let Ok(b) = ins.binary_search_by_key(&at, |x| x.address) else { return &[] };
    let n = ins[b..].iter().position(|x| x.mnemonic == "jmp" || x.mnemonic == "ret").unwrap_or(ins.len() - b - 1);
    &ins[b..b + n + 1]
}

/// Whether a kind's code is a websocket message's: it goes through a second table on the message's kind, of which
/// Text (2) goes to gateway_decode_text and Binary (3, the one the runtime makes) to gateway_on_message.
fn is_message<'a>(case: &[Ins], kind: impl Fn(u64, u64) -> &'a [Ins], decode_text: u64, on_message: u64) -> bool {
    let calls = |b: &[Ins], f: u64| b.iter().any(|x| x.mnemonic == "call" && x.op_str == hex(f));
    let text_first = case.iter().any(|x| x.mnemonic == "sub" && rmatch(r"r\w+, 2$", &x.op_str).is_some());
    let Some(table) = case.iter().rev().filter(|x| x.mnemonic == "lea").find_map(rip_target) else { return false };
    text_first && calls(kind(table, 0), decode_text) && calls(kind(table, 1), on_message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(at: u64, lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: at + 7 * i as u64, size: 7, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.102204's; 2.0.102335 has one kind more.
    const SELECT: &[&str] = &["mov rdx, qword ptr [rsp + 8]", "call 0x5000", "mov r14, qword ptr [rsp + 0xd0]", "cmp r14, -2", "je 0x90",
        "call 0x6000", "mov rax, r14", "sub rax, 0x18", "mov ecx, 8", "cmovge rcx, rax", "lea rax, [rip + 0x100]", "jmp rcx"];

    fn with(at: usize, line: &str) -> Vec<Select> {
        let mut l = SELECT.to_vec();
        l[at] = line;
        selects(&code(0x1000, &l))
    }

    #[test]
    fn the_poll_of_all_the_gateway_waits_for() {
        let want = Select { next: 0x5000, base: 0x18, kinds: 8, table: 0x1000 + 7 * 11 + 0x100 };
        assert_eq!(with(0, SELECT[0]), [want.clone()]);
        assert_eq!(with(8, "mov ecx, 9"), [Select { kinds: 9, ..want }]);
        assert_eq!(with(8, "mov ecx, 3"), []);                 // the wait for the first message
        assert_eq!(with(3, "cmp r14, -1"), []);                // not a poll's result
        assert_eq!(with(6, "mov rax, r15"), []);               // another value's table
        assert_eq!(with(1, "call qword ptr [rax + 0x18]"), []);
    }

    #[test]
    fn a_message_is_the_kind_whose_text_and_bytes_are_decoded() {
        let case = ["mov rax, qword ptr [r15]", "sub rax, 2", "mov ecx, 2", "cmovae rcx, rax", "lea rax, [rip + 0x100]", "jmp rcx"];
        let (text, bytes) = (code(0, &["call 0x7000", "jmp 0x90"]), code(0, &["call 0x8000", "jmp 0x90"]));
        let kinds = |_: u64, k: u64| -> &[Ins] { if k == 0 { &text } else { &bytes } };
        assert!(is_message(&code(0, &case), kinds, 0x7000, 0x8000));
        assert!(!is_message(&code(0, &case), kinds, 0x8000, 0x7000));          // the other way round
        assert!(!is_message(&code(0, &case[..4]), kinds, 0x7000, 0x8000));     // no second table
        let mut moved = case;
        moved[1] = "sub rax, 3";                                               // Binary isn't 3 any more
        assert!(!is_message(&code(0, &moved), kinds, 0x7000, 0x8000));
    }

    #[test]
    fn a_kinds_code_ends_at_its_jump() {
        let ins = code(0x1000, &["nop", "call 0x7000", "jmp 0x90", "call 0x8000", "ret"]);
        assert_eq!(block(&ins, 0x1007).len(), 2);
        assert_eq!(block(&ins, 0x1015).len(), 2);
        assert!(block(&ins, 0x1008).is_empty());               // not an instruction's start
    }
}
