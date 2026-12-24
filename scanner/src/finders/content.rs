//! Plugin elements above a message's text on Linux (runtime/ui/message_top.cpp): no Python finder,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). The same functions as on Windows
//! (docs/ui-inject-research.md, "Above the message text").
//!
//!   - ui_node_new_node, ui_node_keyed_element, ui_node_add_cached: from the reaction bar, the one function
//!     with the key "reaction-bar-{id}". After the key it makes a node and boxes it, writes {5, box}, and
//!     calls a wrapper (out, key, closure's data, that block), then add_cached(bar, out). The wrapper puts
//!     the data in an Rc and calls keyed_element with a dyn Fn vtable, whose size the Rc's must fit.
//!   - field content_props_message_id: where the reaction bar reads the id it puts in that key.
//!   - msg_text_build(node, env) -> node: of the functions that set the font sizes 16 and 22 as one
//!     immediate, the one that begins with `if !*env[0]`, copies env + 8 and reads that id from what the
//!     copy's first word points to. The markdown text of a message; it has one caller.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "msg_text_build" => text_build(s)?,
        "ui_node_new_node" => node_api(s)?.new_node,
        "ui_node_add_cached" => node_api(s)?.add_cached,
        "ui_node_keyed_element" => node_api(s)?.keyed,
        _ => return Err(Miss::Error(format!("content has no {name}"))),
    })
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("content_props_message_id".into(), node_api(s)?.id)]) }

struct NodeApi { new_node: u64, add_cached: u64, keyed: u64, id: i64 }

fn node_api(s: &Scan) -> R<Arc<NodeApi>> {
    s.memo("_lx_node_api", || {
        const KEY: &str = "\u{d}reaction-bar-";
        let bar = one(s.string_funcs(KEY), "node api (the reaction bar's key)")?;
        let ins = s.lx_body(bar, None)?;
        let keys = s.strings(KEY);
        let at = one((0..ins.len()).filter(|&i| ins[i].mnemonic == "lea" && rip_target(&ins[i]).is_some_and(|t| keys.contains(&t))),
                     "node api (the reaction bar's key, used once)")?;
        let id = key_id(&ins[..at])?;
        let (new_node, wrapper, add_cached) = bar_calls(&ins[at..])?;
        let w = s.lx_body(wrapper, None)?;
        let (keyed, vtable) = keyed_call(&w)?;
        let size = s.qword(vtable + 8);
        let methods = (3..6).all(|k| { let f = s.qword(vtable + 8 * k); s.lx_fn(f).is_some_and(|r| r.0 == f) });
        if !methods || s.qword(vtable + 16) != 8 || !w.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("edi, {:#x}", size + 0x10)) {
            miss!("ui_node_keyed_element: {vtable:#x} is not the vtable of the closure in the Rc");
        }
        // The runtime's buffers: 0x200 bytes for the block, 0x400 for the element.
        let copies = |ins: &[Ins], max: i64| ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_prefix("edx, ").and_then(parse_int)).all(|n| n <= max);
        let after = w.iter().position(|x| x.op_str == format!("edi, {:#x}", size + 0x10)).unwrap();
        let block = w[after..].iter().filter(|x| x.mnemonic == "mov" && x.op_str != format!("edx, {:#x}", size + 0x10)).cloned().collect::<Vec<_>>();
        if !copies(&block, 0x200) || !copies(&s.lx_body(add_cached, None)?, 0x400) { miss!("node api: an element or its block is larger than the runtime's"); }
        if s.lx_ncallers(keyed) < 10 || s.lx_ncallers(add_cached) < 50 || s.lx_ncallers(new_node) < 500 {
            miss!("node api: a function found is not as widely used as the node API is");
        }
        Ok(NodeApi { new_node, add_cached, keyed, id })
    })
}

/// The id's offset, from the code before the key's template: `mov r, [props + K]; mov [rsp + S], r` and
/// later `lea rax, [rsp + S]; .. mov [args], rax`, the formatter's first argument.
fn key_id(before: &[Ins]) -> R<i64> {
    let near = &before[before.len().saturating_sub(8)..];
    let slot = one(near.windows(3).filter_map(|w| {
        let m = rmatch(r"(r\w+), \[rsp \+ (0x[0-9a-f]+)\]$", &w[0].op_str).filter(|_| w[0].mnemonic == "lea")?;
        w[1..].iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"qword ptr \[r\w+\], {}$", &m[1]), &x.op_str).is_some()).then(|| parse_int(&m[2])).flatten()
    }), "content_props_message_id (the key's argument)")?;
    let Some(k) = before.iter().rposition(|x| x.mnemonic == "mov" && x.op_str.starts_with(&format!("qword ptr [rsp + {slot:#x}], "))) else {
        miss!("content_props_message_id: the key's argument is not stored");
    };
    let from = before[k].op_str.split(", ").nth(1).unwrap();
    let load = k.checked_sub(1).map(|j| &before[j]).filter(|x| x.mnemonic == "mov");
    match load.and_then(|x| rmatch(&format!(r"{from}, qword ptr \[r\w+ \+ (0x[0-9a-f]+)\]$"), &x.op_str)).and_then(|m| parse_int(&m[1])) {
        Some(id) if id < 0x1000 => Ok(id),
        _ => miss!("content_props_message_id: the key's argument is not read from the message"),
    }
}

/// (new_node, the wrapper, add_cached) from the reaction bar's code after its key.
fn bar_calls(ins: &[Ins]) -> R<(u64, u64, u64)> {
    let call = |x: &Ins| if x.mnemonic == "call" { parse_int(&x.op_str).map(|v| v as u64) } else { None };
    let Some(five) = ins.iter().position(|x| x.mnemonic == "mov" && rmatch(r"qword ptr \[r\w+\], 5$", &x.op_str).is_some()) else {
        miss!("node api: the reaction bar's block not found");
    };
    if five > 60 { miss!("node api: the reaction bar's block is far from its key"); }
    // `mov [rax], node` boxes the node; `mov node, rax` right after the call that made it.
    let node = one(ins[..five].iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_prefix("qword ptr [rax], ")), "node api (the boxed node)")?;
    let made = one(ins[..five].windows(2).filter_map(|w| call(&w[0]).filter(|_| w[1].mnemonic == "mov" && w[1].op_str == format!("{node}, rax"))), "ui_node_new_node")?;
    // {5, box} at the wrapper's fourth argument.
    let block = rmatch(r"qword ptr \[(r\w+)\], 5$", &ins[five].op_str).unwrap()[1].to_string();
    if block != "rcx" || !ins[five.saturating_sub(3)..five].iter().any(|x| x.mnemonic == "mov" && x.op_str == "qword ptr [rcx + 8], rax") {
        miss!("node api: the block is not {{5, box}} in rcx");
    }
    let mut calls = ins[five..].iter().enumerate().filter_map(|(k, x)| call(x).map(|c| (five + k, c)));
    let (Some((w, wrapper)), Some((a, add_cached))) = (calls.next(), calls.next()) else { miss!("node api: the reaction bar's calls not found") };
    let out = |r: &str, part: &[Ins]| part.iter().rev().find_map(|x| x.op_str.strip_prefix(&format!("{r}, ")).filter(|_| x.mnemonic == "lea").map(str::to_string));
    let element = out("rdi", &ins[five..w]);
    if w - five > 6 || a - w > 5 || element.is_none() || element != out("rsi", &ins[w..a]) { miss!("node api: what the wrapper makes is not what add_cached adds"); }
    Ok((made, wrapper, add_cached))
}

/// (keyed_element, the closure's vtable) from the wrapper: its one call with a static fourth argument.
fn keyed_call(ins: &[Ins]) -> R<(u64, u64)> {
    let mut vtable = None;
    let mut hits = Vec::new();
    for x in ins {
        if x.mnemonic == "lea" && x.op_str.starts_with("rcx, [rip ") { vtable = rip_target(x); continue; }
        if x.mnemonic == "call" {
            if let (Some(v), Some(f)) = (vtable, parse_int(&x.op_str)) { hits.push((f as u64, v)); }
            vtable = None;
        }
    }
    one(hits, "ui_node_keyed_element")
}

fn text_build(s: &Scan) -> R<u64> {
    let id = node_api(s)?.id;
    let mut hits = Vec::new();
    // movabs r, 0x41b0000041800000: 16.0 and 22.0
    for &f in s.lx_scan(r"[\x48\x49][\xb8-\xbf]\x00\x00\x80\x41\x00\x00\xb0\x41", None, Some(0x400)).keys() {
        if builds_text(&s.lx_body(f, None)?, id) && s.lx_ncallers(f) == 1 { hits.push(f); }
    }
    one(hits, "msg_text_build (font sizes 16 and 22, the message behind env + 8)")
}

/// Whether it begins with `if !*env[0]`, copies env + 8, and reads the message's id behind the copy's first word.
fn builds_text(ins: &[Ins], id: i64) -> bool {
    let head = &ins[..ins.len().min(48)];
    let find = |re: &str| head.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(re, &x.op_str).map(|m| m[1].to_string()));
    let Some(env) = find(r"(r\w+), rsi$") else { return false };
    if find(r"(r\w+), rdi$").is_none() { return false; }
    let asks = head.windows(3).any(|w| w[0].mnemonic == "mov" && w[0].op_str == "rax, qword ptr [rsi]" && w[1].mnemonic == "cmp" && w[1].op_str == "byte ptr [rax], 0" && w[2].mnemonic == "je");
    let Some(next) = head.iter().position(|x| x.mnemonic == "add" && x.op_str == format!("{env}, 8")) else { return false };
    let copy = &head[next..];
    let Some(k) = copy.iter().position(|x| x.mnemonic == "rep movsq") else { return false };
    let to = copy[..k].iter().find_map(|x| x.op_str.strip_prefix("rdi, ").filter(|_| x.mnemonic == "mov"));
    let from = copy[..k].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rsi, {env}"));
    let Some(props) = to.and_then(|t| copy[k..].iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(&format!(r"(r\w+), qword ptr \[{t}\]$"), &x.op_str).map(|m| m[1].to_string()))) else { return false };
    asks && from && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{props} + {id:#x}]")))
}

#[cfg(test)]
mod tests {
    use super::super::message::tests::code;
    use super::*;

    const BEFORE: [&str; 7] = ["mov rax, qword ptr [r13 + 0x1f8]", "mov qword ptr [rsp + 0xe8], rax", "call 0x99", "lea rax, [rsp + 0xe8]",
                               "lea rdx, [rsp + 0x1248]", "mov qword ptr [rdx], rax", "mov qword ptr [rdx + 8], rax"];
    const AFTER: [&str; 17] = ["call 0x98", "call 0x1000", "mov r15, rax", "mov qword ptr [rsp + 0x370], rax", "call 0x97", "test rax, rax",
                               "mov qword ptr [rax], r15", "lea rcx, [rsp + 0x1fe0]", "mov qword ptr [rcx + 8], rax", "mov qword ptr [rcx], 5",
                               "lea rdi, [rsp + 0x370]", "lea rsi, [rsp + 0x120]", "lea rdx, [rsp + 0x140]", "call 0x2000",
                               "lea rsi, [rsp + 0x370]", "mov rdi, rbx", "call 0x3000"];

    #[test]
    fn the_node_api_is_what_the_reaction_bar_calls() {
        assert_eq!(key_id(&code(&BEFORE)).unwrap(), 0x1f8);
        assert_eq!(bar_calls(&code(&AFTER)).unwrap(), (0x1000, 0x2000, 0x3000));
        let other: Vec<&str> = AFTER.iter().enumerate().map(|(i, l)| if i == 14 { "lea rsi, [rsp + 0x380]" } else { l }).collect();
        assert!(bar_calls(&code(&other)).is_err());   // another element is added
        let six: Vec<&str> = AFTER.iter().map(|l| if l.ends_with(", 5") { "mov qword ptr [rcx], 6" } else { l }).collect();
        assert!(bar_calls(&code(&six)).is_err());
        let elsewhere: Vec<&str> = BEFORE.iter().map(|l| if l.contains("r13") { "mov rax, rbx" } else { l }).collect();
        assert!(key_id(&code(&elsewhere)).is_err());
    }

    #[test]
    fn the_text_builder_reads_the_id_behind_its_second_argument() {
        let f = ["mov r14, rsi", "mov rbx, rdi", "mov rax, qword ptr [rsi]", "cmp byte ptr [rax], 0", "je 0x10", "add r14, 8", "lea rax, [rsp + 0xd8]",
                 "mov rdi, rax", "mov rsi, r14", "rep movsq", "mov r13, qword ptr [rax]", "mov rsi, qword ptr [r13 + 0x1f8]"];
        let code = |lines: &[&str]| {
            let mut ins = code(lines);
            for x in ins.iter_mut().filter(|x| x.mnemonic == "rep") { (x.mnemonic, x.op_str) = ("rep movsq".into(), String::new()); }
            ins
        };
        assert!(builds_text(&code(&f), 0x1f8));
        assert!(!builds_text(&code(&f), 0x200));
        let first: Vec<&str> = f.iter().map(|l| if *l == "add r14, 8" { "add r14, 0x10" } else { l }).collect();
        assert!(!builds_text(&code(&first), 0x1f8));
    }
}
