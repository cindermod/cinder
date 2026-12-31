//! Where the account panel takes its first card, on Linux (runtime/ui/ui_inject.cpp, user_panels_install):
//! no Python finder, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101686,
//! 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//! The panel's builder, the one function with "user-panels-host" and "user-panels-card", makes the host
//! div and gives it its cards. The first, after the host's id, goes through
//! child(out, &host, &card) -> out: it copies the card, an AnyElement of 0x20 bytes, puts it into the host's
//! children and moves the host to out. user_panels_child_call is that call, user_panels_child what it
//! calls: a copy of that function of its own, not the ui_child_any that Cinder calls.
//!
//! What the panels cover: Discord measures them (user-panels-card) and leaves room for them in the column of
//! the channel list or the DM list and in the server list.
//! user_panels_space(height) -> the room below a list, in the units of Discord's zoom: the height, a gap per
//! density from a table, and a constant. A small function without any other argument; the column asks it, and
//! that is also a function that asks for the width of both columns, as the panel's builder does.
//! rail_height(view, window, app) -> how high the server list is, in pixels: the window's height without the
//! bars above and the same room, which it adds up itself (same density, same table).
//! user_panels_hidden(view, app) -> bool: what rail_height asks first. On a page without the panel (applying to
//! join a server, a server's onboarding) it leaves that room out.
use super::calls::{address, put, target};
use super::util::{one, parse_int, rip_target, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "user_panels_child_call" => Ok(find(s)?.0),
        "user_panels_child" => Ok(find(s)?.1),
        "user_panels_space" => Ok(space(s)?.0),
        "rail_height" => Ok(space(s)?.1),
        "user_panels_hidden" => Ok(space(s)?.2),
        _ => Err(Miss::Error(format!("panel has no {name}"))),
    }
}

/// `mov rax, rdi; movups xmm0, [rsi]; movups xmm1, [rsi + 0x10]; movups [rdi + 0x10], xmm1; movups [rdi], xmm0; ret`:
/// an AnyElement as it is.
const AS_IT_IS: [u8; 18] = [0x48, 0x89, 0xf8, 0x0f, 0x10, 0x06, 0x0f, 0x10, 0x4e, 0x10, 0x0f, 0x11, 0x4f, 0x10, 0x0f, 0x11, 0x07, 0xc3];
/// A div's bytes (kDiv in runtime/ui/native_page.cpp).
const DIV: &str = "edx, 0x88";

/// Whether `ins` is child(out, &div, &any) -> out: (the call that takes the element is looked at by the caller).
/// The div's register gets the push and is what the copy to out comes from.
fn child_shape(ins: &[Ins]) -> bool {
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").take(3).collect();
    let [take, push, copy] = calls[..] else { return false };
    let holds = |v: &str| ins[..take].iter().find(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", {v}"))).and_then(|x| x.op_str.split(", ").next());
    let (Some(out), Some(div)) = (holds("rdi"), holds("rsi")) else { return false };
    put(ins, take, "rsi", 8) == Some("rdx") && put(ins, take, "rdi", 8).and_then(address).is_some()
        && put(ins, push, "rdi", 6) == Some(div)
        && put(ins, copy, "rdi", 6) == Some(out) && put(ins, copy, "rsi", 6) == Some(div)
        && ins[push..copy].iter().any(|x| x.mnemonic == "mov" && x.op_str == DIV)
        && ins[copy..].iter().take_while(|x| x.mnemonic != "ret").any(|x| x.mnemonic == "mov" && x.op_str == format!("rax, {out}"))
}

fn is_child(s: &Scan, f: u64) -> R<bool> {
    if !s.lx_fn(f).is_some_and(|(b, e)| b == f && e - b <= 0x100) { return Ok(false); }
    let ins = s.lx_body(f, None)?;
    let takes = ins.iter().find(|x| x.mnemonic == "call").and_then(target);
    Ok(child_shape(&ins) && takes.is_some_and(|t| s.img.bytes(t, 18) == Some(&AS_IT_IS[..])))
}

fn builder(s: &Scan) -> R<u64> {
    let cards = s.string_funcs("user-panels-card");
    one(s.string_funcs("user-panels-host").into_iter().filter(|f| cards.contains(f)), "the account panel's builder")
}

/// Where `lea reg, [rip + x]` of the next instructions points and the function that is called with it: (static, callee).
fn density(ins: &[Ins], k: usize) -> Option<(u64, u64)> {
    let lea = ins.get(k).filter(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdi, [rip "))?;
    Some((rip_target(lea)?, target(ins.get(k + 1)?)?))
}

/// What user_panels_space adds to its argument: (the density's static, the function that reads it, the table).
fn adds(ins: &[Ins]) -> Option<(u64, u64, u64)> {
    let ops: Vec<&str> = ins.iter().map(|x| x.mnemonic.as_str()).collect();
    if ops != ["push", "movss", "lea", "call", "movzx", "lea", "movss", "addss", "addss", "pop", "ret"]
        || !ins[1].op_str.ends_with(", xmm0") || !ins[7].op_str.starts_with("xmm0, ") || !ins[7].op_str.ends_with("*4]") || !ins[8].op_str.starts_with("xmm0, dword ptr [rip ") { return None; }
    let (stat, get) = density(ins, 2)?;
    Some((stat, get, rip_target(&ins[5])?))
}

/// (user_panels_space, rail_height, user_panels_hidden)
fn space(s: &Scan) -> R<Arc<(u64, u64, u64)>> {
    s.memo("_lx_user_panels_space", || {
        let small = |t: u64, most: u64| s.lx_fn(t).is_some_and(|(b, e)| b == t && e - b <= most);
        let panel = builder(s)?;
        let mut hits = std::collections::BTreeMap::new();
        for width in s.lx_direct(&s.lx_body(panel, None)?).into_iter().collect::<std::collections::BTreeSet<_>>() {
            if !(2..=40).contains(&s.lx_ncallers(width)) { continue; }
            for f in s.lx_callers(width).into_iter().filter_map(|at| s.lx_fn(at)).map(|(b, _)| b).collect::<std::collections::BTreeSet<_>>() {
                for t in s.lx_direct(&s.lx_body(f, None)?) {
                    if hits.contains_key(&t) || !small(t, 0x40) { continue; }
                    if let Some(a) = adds(&s.lx_body(t, None)?) { hits.insert(t, a); }
                }
            }
        }
        let (space, (stat, get, table)) = one(hits.into_iter().collect::<Vec<_>>(), "user_panels_space")?;
        let mut rails = Vec::new();
        for f in s.lx_callers(get).into_iter().filter_map(|at| s.lx_fn(at)).map(|(b, _)| b).collect::<std::collections::BTreeSet<_>>() {
            if f == space || !small(f, 0x200) { continue; }
            let ins = s.lx_body(f, None)?;
            if !(0..ins.len()).any(|k| density(&ins, k) == Some((stat, get))) { continue; }
            if let Some(hidden) = rail(&ins, table) { rails.push((f, hidden)); }
        }
        let (rail, hidden) = one(rails, "rail_height")?;
        if !s.lx_fn(hidden).is_some_and(|(b, _)| b == hidden) { miss!("user_panels_hidden: {hidden:#x} is no function's start"); }
        Ok((space, rail, hidden))
    })
}

/// Adds the gap from `table` to something, and takes something from the window's height, times the zoom. Before that it
/// asks a function about the view and the app, and goes past the gap when that says yes: which function.
fn rail(ins: &[Ins], table: u64) -> Option<u64> {
    let t = ins.iter().position(|x| x.mnemonic == "lea" && rip_target(x) == Some(table))?;
    let after = |op: &str, from: usize| (from..ins.len()).find(|&k| ins[k].mnemonic == op);
    let gap = after("addss", t).filter(|&k| ins[k].op_str.ends_with("*4]"))?;
    after("mulss", gap).and_then(|k| after("subss", k))?;
    // the view, its first argument, is still in rdi there, and the app, its third, goes into rsi
    let asks = after("call", 0).filter(|&k| k < t)?;
    if put(ins, asks, "rsi", 12) != Some("rdx") || ins[..asks].iter().any(|x| x.op_str.split(", ").next() == Some("rdi")) { return None; }
    let said = (asks + 1..t).find(|&k| ins[k].mnemonic == "test" && ins[k].op_str == "al, al")?;
    let past = ins.get(said + 1).filter(|x| x.mnemonic == "jne").and_then(|x| parse_int(&x.op_str))?;
    if past as u64 <= ins[gap].address { return None; }
    target(&ins[asks])
}

fn find(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_user_panels", || {
        let hosts = s.strings("user-panels-host");
        let f = builder(s)?;
        let ins = s.lx_body(f, None)?;
        let ids: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "lea" && rip_target(&ins[k]).is_some_and(|t| hosts.contains(&t))).collect();
        let [k] = ids[..] else { miss!("the account panel's builder {f:#x}: {} hosts", ids.len()) };
        let (mut hits, mut asked) = (Vec::new(), std::collections::HashMap::new());
        for j in k..ins.len() {
            let Some(c) = target(&ins[j]) else { continue };
            let child = match asked.get(&c) { Some(&v) => v, None => { let v = is_child(s, c)?; asked.insert(c, v); v } };
            // out, the host and the card, each in the builder's frame
            if child && ["rdi", "rsi", "rdx"].iter().all(|r| put(&ins, j, r, 12).and_then(address).is_some()) { hits.push((ins[j].address, c)); }
        }
        let (site, callee) = one(hits, "user_panels_child_call")?;
        // The runtime rewrites the call: `e8 rel32`, `67 e8 rel32` (one the linker shortened) or `ff 15 rel32`.
        let b = s.img.read(site, 2);
        if !(b[0] == 0xe8 || b[..] == [0x67, 0xe8] || b[..] == [0xff, 0x15]) { miss!("user_panels_child_call: {site:#x} is {:02x} {:02x}, no known call", b[0], b[1]); }
        Ok((site, callee))
    })
}

#[cfg(test)]
mod tests {
    use super::super::calls::code;
    use super::*;

    #[test]
    fn the_room_is_the_height_and_what_two_places_say() {
        let f = ["push rax", "movss dword ptr [rsp + 4], xmm0", "lea rdi, [rip + 0x100]", "call 0x1000", "movzx eax, al", "lea rcx, [rip - 0x200]",
            "movss xmm0, dword ptr [rsp + 4]", "addss xmm0, dword ptr [rcx + rax*4]", "addss xmm0, dword ptr [rip - 0x30]", "pop rax", "ret "];
        let got = adds(&code(&f));
        assert!(got.is_some_and(|(_, get, _)| get == 0x1000));
        for (at, line) in [(1, "movss dword ptr [rsp + 4], xmm1"), (7, "addss xmm0, dword ptr [rcx + 4]"), (8, "addss xmm1, dword ptr [rip - 0x30]"), (8, "subss xmm0, dword ptr [rip - 0x30]")] {
            let mut other = f.to_vec();
            other[at] = line;
            assert_eq!(adds(&code(&other)), None, "{line}");
        }
        let table = got.unwrap().2;
        assert_eq!(rail(&code(&f), table), None);
        let height = ["mov rsi, rdx", "call 0x900", "test al, al", "jne 0xb", "lea rdi, [rip + 0x100]", "call 0x1000", "movzx eax, al", "lea rcx, [rip - 0x202]",
            "movss xmm0, dword ptr [rsp + 4]", "addss xmm0, dword ptr [rcx + rax*4]", "movss dword ptr [rsp + 0xc], xmm0", "call 0x2000", "mulss xmm0, dword ptr [rsp + 0xc]",
            "subss xmm1, xmm0", "ret "];
        assert_eq!((rail(&code(&height), table), rail(&code(&height), table + 4)), (Some(0x900), None));
        for (at, line) in [(0, "mov rsi, rcx"),                              // it isn't asked about the app
                           (0, "mov rdi, rdx"),                              // nor about the view
                           (1, "call qword ptr [rax + 0x18]"),               // no function that is known
                           (3, "je 0xb"),                                    // the other way round
                           (3, "jne 8"),                                     // the gap is added all the same
                           (9, "addss xmm0, dword ptr [rcx + 4]")] {         // no gap from the table
            let mut other = height.to_vec();
            other[at] = line;
            assert_eq!(rail(&code(&other), table), None, "{line}");
        }
    }

    const CHILD: [&str; 22] = ["push r14", "push rbx", "sub rsp, 0x48", "mov rbx, rsi", "mov r14, rdi", "lea rdi, [rsp + 0x28]", "mov rsi, rdx",
        "call 0x1000", "movups xmm0, xmmword ptr [rsp + 0x28]", "movaps xmmword ptr [rsp], xmm0", "mov rsi, rsp", "mov rdi, rbx", "call 0x2000",
        "mov edx, 0x88", "mov rdi, r14", "mov rsi, rbx", "call 0x3000", "mov rax, r14", "add rsp, 0x48", "pop rbx", "pop r14", "ret "];

    #[test]
    fn a_child_call_moves_the_div_to_its_result() {
        assert!(child_shape(&code(&CHILD)));
        for (at, line) in [(6, "mov rsi, rcx"),       // takes another argument
                           (11, "mov rdi, r14"),      // pushes into something else
                           (13, "mov edx, 0x90"),     // no div
                           (15, "mov rsi, r14"),      // moves something else
                           (17, "mov rax, rbx")] {    // returns something else
            let mut other = CHILD.to_vec();
            other[at] = line;
            assert!(!child_shape(&code(&other)), "{line}");
        }
    }
}
