//! Ports `_tokio`, `sym_tokio_try_current`, `sym_rust_dealloc` and `sym_rust_alloc` (phxpatch.py): what
//! Cinder needs to run its own requests on a thread of its own (runtime/core/rest.cpp).
use super::{calls_in, has, net_symbol};
use crate::dis::Ins;
use crate::finders::net::callers;
use crate::finders::util::{one, par_map, parse_int, Miss, Scan, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "tokio_enter" => Ok(tokio(s)?.enter),
        "tokio_try_current" => tokio_try_current(s),
        "rust_dealloc" => rust_dealloc(s),
        "rust_alloc" => rust_alloc(s),
        _ => Err(Miss::Error(format!("the runtime group has no {name}"))),
    }
}

struct Tokio { getter: Option<u64>, enter: u64 }

/// `_tokio`: set_current by its string, try_set_current its one small caller, Handle::enter that
/// one's small caller; and the first other function try_set_current calls (on some builds the getter
/// of tokio's thread-local CONTEXT).
fn tokio(s: &Scan) -> R<Arc<Tokio>> {
    s.memo("_tokio", || {
        let set = one(s.funcs_referencing("reached max `enter` depth")?.into_iter().map(|f| f.0), "tokio set_current")?;
        let mut sizes = Vec::new();
        for c in callers(s, set) { let (b, e) = s.func_of(c)?; sizes.push((e - b, b)); }
        sizes.sort();
        if sizes.is_empty() || sizes[0].0 >= 0xa0 || (sizes.len() > 1 && sizes[1].0 < 0xc0) {
            let near: Vec<String> = sizes.iter().take(3).map(|x| format!("'{:#x}'", x.0)).collect();
            miss!("tokio try_set_current: no clear small caller [{}]", near.join(", "));
        }
        let try_set = sizes[0].1;
        let getter = calls_in(&s.lx_body(try_set, None)?).find(|&t| t != set);
        let mut enter = Vec::new();
        for c in callers(s, try_set) { let (b, e) = s.func_of(c)?; if e - b < 0x40 { enter.push(b); } }
        Ok(Tokio { getter, enter: one(enter, "tokio Handle::enter")? })
    })
}

/// `sym_tokio_try_current`: reads CONTEXT (through the getter, or inline from the thread's TLS block)
/// and writes Err as tag 2 with its kind byte 1.
fn tokio_try_current(s: &Scan) -> R<u64> {
    let mut cands = BTreeSet::new();
    if let Some(g) = tokio(s)?.getter { cands.extend(s.call_sites(g).into_iter().filter_map(|c| s.lx_fn(c))); }
    // mov r64, gs:[0x58]
    for (at, _) in s.match_code(r"\x65[\x48\x4c]\x8b[\x04\x0c\x14\x1c\x24\x2c\x34\x3c]\x25\x58\x00\x00\x00") {
        if let Some((b, e)) = s.lx_fn(at) { if e - b < 0x180 { cands.insert((b, e)); } }
    }
    let cands: Vec<(u64, u64)> = cands.into_iter().collect();
    let fits = par_map(s.img.pool(), &cands, |&(b, e)| -> R<bool> {
        let ins = s.disasm(b, e)?;
        Ok(has(&ins, "mov", |o| o == "qword ptr [rsi], 2") && has(&ins, "mov", |o| o == "byte ptr [rsi + 8], 1") && has(&ins, "cmp", |o| o.ends_with(", 2")))
    }).into_iter().collect::<R<Vec<bool>>>()?;
    one(cands.iter().zip(fits).filter(|x| x.1).map(|x| x.0.0), "tokio Handle::try_current")
}

/// `sym_rust_dealloc`: what the drop of a Box<dyn> calls in rest_request's callers (`mov rdx, [r+8];
/// test rdx, rdx; je; mov r8, [r+0x10]; call`), by far more often than anything else.
fn rust_dealloc(s: &Scan) -> R<u64> {
    let mut seen: BTreeMap<u64, usize> = BTreeMap::new();
    for f in callers(s, net_symbol(s, "rest_request")?) {
        let ins = s.lx_body(f, None)?;

        for w in ins.windows(5) {
            let loads = |x: &Ins, reg: &str, off: &str| x.op_str.starts_with(&format!("{reg}, qword ptr [r")) && x.op_str.ends_with(off);
            if w[0].mnemonic == "mov" && loads(&w[0], "rdx", "+ 8]") && w[1].op_str == "rdx, rdx" && w[2].mnemonic == "je"
                && loads(&w[3], "r8", "+ 0x10]") && w[4].mnemonic == "call" && w[4].op_str.starts_with("0x") {
                *seen.entry(parse_int(&w[4].op_str).unwrap() as u64).or_default() += 1;
            }
        }
    }
    let mut ranked: Vec<(usize, u64)> = seen.into_iter().map(|(f, n)| (n, f)).collect();
    ranked.sort_by(|a, b| b.cmp(a));
    match ranked[..] {
        [] => miss!("__rust_dealloc: drop idiom not found"),
        [(n, f)] if n >= 3 => Ok(f),
        [(n, f), (m, _), ..] if n >= 3 && m * 2 < n => Ok(f),
        _ => miss!("__rust_dealloc: no clear winner {:x?}", &ranked[..ranked.len().min(3)]),
    }
}

/// `sym_rust_alloc`: what Div::new calls to box its state (`mov ecx, size; mov edx, 8; call`).
fn rust_alloc(s: &Scan) -> R<u64> {
    let div = crate::patterns::symbol(s, "ui_div")?;
    for w in s.lx_body(div, None)?.windows(3) {
        if w[2].mnemonic == "call" && w[1].op_str == "edx, 8" && w[0].op_str.starts_with("ecx, 0x") && w[2].op_str.starts_with("0x") {
            return Ok(parse_int(&w[2].op_str).unwrap() as u64);
        }
    }
    miss!("rust_alloc: Div::new's allocation not found")
}

