//! The server list's own list, whose items have remembered heights. For platform/linux/rail_heights.cpp. cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). The same code on 2.0.101686 and 2.0.101989.
//!
//!   - rail_render: RailView's render, `(out: rdi, RailView: rsi, window: rdx, cx: rcx)`: the one function that names both
//!     "rail-list" and "rail-scroll".
//!   - rail_remeasure: gpui's `ListState::remeasure(&self)`, which forgets every item's height. The server list calls it
//!     when Discord's density setting changed, which the function naming "rail-measured-density" sees to:
//!     `lea rdi, [RailView + a]; call`, there `add rdi, b; jmp`.
//!   - rail_list: a + b, the ListState in the RailView: a pointer to {counts, RefCell flag +0x10, state}. rail_render
//!     has to use the same one.
use super::util::{one, parse_int, rmatch, Fields, Scan, R};
use crate::miss;
use std::sync::Arc;

pub struct Rail { render: u64, remeasure: u64, list: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let r = find(s)?;
    Ok(if name == "rail_render" { r.render } else { r.remeasure })
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("rail_list".into(), find(s)?.list as i64)]) }

fn find(s: &Scan) -> R<Arc<Rail>> { s.memo("rail", || search(s)) }

fn search(s: &Scan) -> R<Rail> {
    let density = one(s.string_funcs("rail-measured-density"), "the server list's density check")?;
    let (b, e) = s.func_of(density)?;
    let ins = s.disasm(b, e)?;
    let mut hits = Vec::new();
    for w in ins.windows(2) {
        let (Some(at), true) = ((w[0].mnemonic == "lea").then(|| rmatch(r"^rdi, \[r\w+ \+ (0x[0-9a-f]+)\]$", &w[0].op_str)
            .and_then(|m| parse_int(&m[1]))).flatten(), w[1].mnemonic == "call") else { continue };
        if let Some((f, inner)) = parse_int(&w[1].op_str).and_then(|f| remeasure(s, f as u64)) { hits.push((f, at as u64 + inner)); }
    }
    let (remeasure, list) = one(hits, "ListState::remeasure")?;
    let mut funcs = s.string_funcs("rail-list");
    let scroll = s.string_funcs("rail-scroll");
    funcs.retain(|f| scroll.contains(f));
    let render = one(funcs, "the server list's render")?;
    let (b, e) = s.func_of(render)?;
    let field = format!(" + {list:#x}]");
    if b != render || !s.disasm(b, e)?.iter().any(|x| x.op_str.ends_with(&field)) {
        miss!("the server list's render doesn't use the list at {list:#x}");
    }
    Ok(Rail { render, remeasure, list })
}

/// `add rdi, n; jmp f`, f (through more jumps) starting with the check that the RefCell isn't borrowed: (f, n).
fn remeasure(s: &Scan, f: u64) -> Option<(u64, u64)> {
    let ins = s.disasm(f, f + 0x10).ok()?;
    let n = (ins.first()?.mnemonic == "add").then(|| ins[0].op_str.strip_prefix("rdi, ").and_then(parse_int)).flatten()?;
    let jump = |x: &crate::dis::Ins| (x.mnemonic == "jmp").then(|| parse_int(&x.op_str)).flatten().map(|t| t as u64);
    let mut to = jump(ins.get(1)?)?;
    for _ in 0..3 {
        match s.disasm(to, to + 8).ok()?.first().and_then(jump) { Some(next) => to = next, None => break }
    }
    let head = s.disasm(to, to + 0x20).ok()?;
    let rc = head.iter().take(6).find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_suffix(", qword ptr [rdi]")).flatten())?;
    let check = head.iter().position(|x| x.mnemonic == "cmp" && x.op_str == format!("qword ptr [{rc} + 0x10], 0"))?;
    (head.get(check + 1)?.mnemonic == "jne").then_some((to, n as u64))
}
