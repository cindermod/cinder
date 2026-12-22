//! Ports `_channel_list_click` (phxpatch.py): what Phoenix runs for a click on a channel in a server's
//! channel list.
use super::{callee, callees, is, last_run, naming};
use crate::finders::util::{one, parse_int, rip_target, Scan, R};
use crate::miss;
use crate::patterns::refers_to;
use std::collections::BTreeSet;

/// What `call` in the closure's vtable does before it jumps to the click: only reorders its arguments.
const REORDER: [&str; 6] = ["rax, rdx", "r10, rcx", "rcx, r8", "rdx, r9", "r8, r10", "r9, rax"];

struct Closure { size: u64, call: u64, after: u64 }

/// Each closure vtable `f` has the address of: {drop, size, align, call_once, call, the slot after it}.
fn closures(s: &Scan, f: u64) -> R<Vec<Closure>> {
    let (lo, n) = s.img.rdata();
    let (base, text) = (s.img.base(), s.img.text().0);
    let mut out = Vec::new();
    for x in s.lx_body(f, None)? {
        if x.mnemonic != "lea" { continue; }
        let Some(t) = rip_target(&x).filter(|&t| t >= lo && t + 48 < lo + n) else { continue };
        let Some(w) = s.words(t, 6) else { continue };
        let code = |v: u64| (text..lo).contains(&v.wrapping_sub(base));
        if matches!(w[2], 1 | 2 | 4 | 8 | 16) && w[1] < 0x1000 && code(w[3]) && code(w[4]) {
            out.push(Closure { size: w[1], call: w[4] - base, after: w[5].wrapping_sub(base) });
        }
    }
    Ok(out)
}

/// Whether `f` opens channels: it, or what it calls and the closures it makes, refers to nav_core.rs.
fn opens(s: &Scan, f: u64, depth: u32) -> R<bool> {
    let Some((b, e)) = s.lx_fn(f) else { return Ok(false) };
    if refers_to(s, f)?.iter().any(|r| r.contains("nav_core.rs")) { return Ok(true); }
    if depth == 0 || e - b > 0x200 { return Ok(false); }
    for g in callees(s, f)? { if opens(s, g, depth - 1)? { return Ok(true); } }
    for c in closures(s, f)? { if opens(s, c.call, depth - 1)? { return Ok(true); } }
    Ok(false)
}

/// click(window, app, row, event). The row's builder (the function naming its "ch-chat-ix" and
/// "ch-inv-ix" buttons) gives its captures, 0x30 bytes with the channel's id at +0x20, to a helper that
/// boxes them with a closure vtable, whose `call` jumps to the click.
pub fn click(s: &Scan) -> R<u64> {
    let what = "channel_list_click";
    let builder = one(&naming(s, "ch-chat-ix")? & &naming(s, "ch-inv-ix")?, "channel_list_click: the channel row's builder")?;
    let (_, end) = s.func_of(builder)?;
    let mut sites = BTreeSet::new();
    for f in callees(s, builder)? { sites.extend(s.call_sites(f).into_iter().filter(|c| (builder..end).contains(c))); }
    let mut hits = BTreeSet::new();
    for site in sites {
        if !last_run(s, site)?.iter().any(|x| is(x, "mov", "qword ptr [r8 + 0x20], rdi")) { continue; }
        let Some(helper) = s.disasm(site, site + 5)?.first().and_then(callee) else { continue };
        for c in closures(s, helper)? {
            if c.size != 0x30 || c.call != c.after { continue; }
            let ins = s.disasm(c.call, c.call + 0x20)?;
            if ins.len() < 7 || !ins.iter().zip(REORDER).all(|(x, op)| is(x, "mov", op)) || ins[6].mnemonic != "jmp" { continue; }
            hits.extend(parse_int(&ins[6].op_str).map(|t| t as u64));
        }
    }
    let f = one(hits, "channel_list_click: the row's click")?;
    if s.func_of(f)?.0 != f { miss!("{what}: {f:#x} is not a function"); }
    if !opens(s, f, 6)? { miss!("{what}: {f:#x} does not open channels"); }
    // The ClickEvent's layout (+0x2e == 2: not the mouse, else the count at +0x08), as the upload
    // button's listener reads it.
    if s.match_code(r"\x48\x89\xd0\x48\x8b\x49\x08\xba\x01\x00\x00\x00\x80\x79\x2e\x02\x74\x04\x48\x8b\x51\x08\x48\x89\xc1\xe9").is_empty() {
        miss!("{what}: the click event is not laid out as known");
    }
    Ok(f)
}
