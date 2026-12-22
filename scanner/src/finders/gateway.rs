//! Ports `sym_gateway_peek` and `_linux_gateway` (phxpatch.py): the gateway hooks on Linux.
//! See the Python docstrings for how peek, its two callers, the from_utf8 GOT slot and decode's
//! callers are told apart.
use super::util::{hex, rmatch, Miss, Scan, R};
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
    let (g0, gn) = s.img.got();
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
