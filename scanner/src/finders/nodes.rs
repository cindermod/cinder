//! Phoenix's node API and the builder of a message's text on Linux (runtime/ui/message_top.cpp): no Python
//! finder, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101686, 2.0.101989,
//! 2.0.102170 and 2.0.102204.
//!
//!   - The bar of a message's reactions adds a keyed element ("reaction-bar-" and the message's id) to a
//!     node, which is what Cinder does too: it makes the placeholder {5, Box(ui_node_new_node())}, hands
//!     (out, &key, env, &placeholder) to a small function that puts the env into an Rc and calls
//!     ui_node_keyed_element(out, &key, rc, vtable, &placeholder), and gives the element to
//!     ui_node_add_cached(node, &element) -> node. The id it writes into the key is the field
//!     content_props_message_id of the message's props.
//!   - msg_text_build(&env, parent node) -> node: the builder of a message's content (the one function with
//!     "compact-avatar") calls it from two places with the same env, and nothing else calls it. Its props
//!     are the env's first word (on Windows the second, with the arguments the other way round), and it
//!     reads the message's id from them at the same place as the reactions' bar.
use super::calls::{address, args, put, target};
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeSet, HashSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "msg_text_build" => text(s),
        "ui_node_new_node" => Ok(api(s)?.new_node),
        "ui_node_add_cached" => Ok(api(s)?.add_cached),
        "ui_node_keyed_element" => Ok(api(s)?.keyed),
        _ => Err(Miss::Error(format!("nodes has no {name}"))),
    }
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("content_props_message_id".into(), api(s)?.id)]) }

/// The room message_top.cpp has for a placeholder and for an element.
const PLACEHOLDER: i64 = 0x200;
const ELEMENT: i64 = 0x400;

struct Api { new_node: u64, keyed: u64, add_cached: u64, id: i64 }

/// What the end of the reactions' bar calls, and where its props have the id in the key.
#[derive(Debug, PartialEq)]
struct Bar { new_node: u64, keyed_with_env: u64, add_cached: u64, id: i64 }

/// `ins[k]` loads the key's text for its formatting.
fn bar(ins: &[Ins], k: usize) -> Option<Bar> {
    // the text's one argument, {&id, how to write it} at the third argument's address: where the id lies
    let list = put(ins, k, "rdx", 20)?;
    address(list)?;
    let arg = ins[k.saturating_sub(12)..k].iter().find_map(|x| rmatch(r"qword ptr \[rdx\], (r\w+)$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| (x.address, m[1].to_string())))?;
    let at = address(put(ins, ins.iter().position(|x| x.address == arg.0)?, &arg.1, 12)?)?;
    let store = (k.saturating_sub(60)..k).rev().find(|&j| ins[j].mnemonic == "mov" && rmatch(&format!(r"qword ptr \[rsp \+ {at:#x}\], (r\w+)$"), &ins[j].op_str).is_some())?;
    let from = put(ins, store, ins[store].op_str.split(", ").nth(1)?, 8)?;
    let id = rmatch(r"qword ptr \[(?:rbx|rbp|r1[2-5]) \+ (0x[0-9a-f]+)\]$", from).and_then(|m| parse_int(&m[1]))?;
    // the placeholder: tag 5 and a box with a new node
    let tag = (k..(k + 60).min(ins.len())).find(|&j| ins[j].mnemonic == "mov" && ins[j].op_str == "qword ptr [rcx], 5")?;
    let calls: Vec<usize> = (tag..(tag + 24).min(ins.len())).filter(|&j| ins[j].mnemonic == "call").take(2).collect();
    let [with_env, add] = calls[..] else { return None };
    let place = address(put(ins, with_env, "rcx", 12)?)?;
    let (out, key, env) = (address(put(ins, with_env, "rdi", 12)?)?, address(put(ins, with_env, "rsi", 12)?)?, address(put(ins, with_env, "rdx", 12)?)?);
    if HashSet::from([place, out, key, env]).len() != 4 { return None; }
    let node = ins[tag.saturating_sub(8)..tag].iter().find_map(|x| rmatch(r"qword ptr \[rax\], (rbx|rbp|r1[2-5])$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()))?;
    let made = (k..tag).rev().find(|&j| ins[j].mnemonic == "mov" && ins[j].op_str == format!("{node}, rax"))?;
    let new_node = target(&ins[made - 1])?;
    // the element goes to a node that was kept over the calls
    if address(put(ins, add, "rsi", 6)?)? != out || !matches!(put(ins, add, "rdi", 6)?, "rbx" | "rbp" | "r12" | "r13" | "r14" | "r15") { return None; }
    Some(Bar { new_node, keyed_with_env: target(&ins[with_env])?, add_cached: target(&ins[add])?, id })
}

/// The sizes that a function hands to its calls as a third argument (memcpy's).
fn sizes(ins: &[Ins]) -> BTreeSet<i64> {
    (0..ins.len()).filter(|&k| ins[k].mnemonic == "call")
        .filter_map(|k| ins[k.saturating_sub(6)..k].iter().rev().find_map(|x| x.op_str.strip_prefix("edx, ").filter(|_| x.mnemonic == "mov")).and_then(|v| if v.starts_with("0x") { parse_int(v) } else { None }))
        .collect()
}

fn api(s: &Scan) -> R<Arc<Api>> {
    s.memo("_lx_node_api", || {
        // (a text for formatting: its length stands in the byte before it)
        let texts: BTreeSet<u64> = s.strings("reaction-bar-").iter().filter(|&&a| s.img.byte(a - 1) == Some(13)).map(|a| a - 1).collect();
        let f = one(texts.iter().flat_map(|&a| s.refs(a)).filter_map(|r| s.lx_fn(r)).map(|f| f.0), "the bar of a message's reactions")?;
        let ins = s.lx_body(f, None)?;
        let ks: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "lea" && rip_target(&ins[k]).is_some_and(|t| texts.contains(&t))).collect();
        let [k] = ks[..] else { miss!("the reactions' bar {f:#x}: {} places write its key", ks.len()) };
        let Some(b) = bar(&ins, k) else { miss!("the reactions' bar {f:#x}: its keyed element is not made as known") };
        if ins.iter().filter(|x| target(x) == Some(b.new_node)).count() < 2 { miss!("ui_node_new_node: {:#x} is called only once in {f:#x}", b.new_node); }
        // the closure's Rc: its size is the env's and two counters, its vtable that env's; the call after the vtable
        let with_env = s.lx_body(b.keyed_with_env, None)?;
        let mut keyed = BTreeSet::new();
        for (k, x) in with_env.iter().enumerate() {
            let Some(v) = rip_target(x).filter(|v| x.mnemonic == "lea" && x.op_str.starts_with("rcx, ") && v % 8 == 0) else { continue };
            let (size, align) = (s.qword(v + 8), s.qword(v + 16));
            if align != 8 || size == 0 || s.qword(v + 32) != s.qword(v + 40) || !with_env.iter().any(|y| y.op_str == format!("edi, {:#x}", size + 16)) { continue; }
            keyed.extend(with_env[k..].iter().find(|y| y.mnemonic == "call").and_then(target));
        }
        let keyed = one(keyed, "ui_node_keyed_element")?;
        let place = sizes(&s.lx_body(keyed, None)?).into_iter().max().unwrap_or(0);
        let element = sizes(&s.lx_body(b.add_cached, None)?).into_iter().max().unwrap_or(0);
        if !(0x10..=PLACEHOLDER).contains(&place) || !(place..=ELEMENT).contains(&element) {
            miss!("the keyed element: a placeholder of {place:#x} bytes and an element of {element:#x} are not what message_top.cpp has room for");
        }
        Ok(Api { new_node: b.new_node, keyed, add_cached: b.add_cached, id: b.id })
    })
}

/// Whether a function reads `[props + id]`, with the props the first word of its first argument.
fn reads_id(ins: &[Ins], id: i64) -> bool {
    let (mut env, mut props): (HashSet<String>, HashSet<String>) = (HashSet::from(["rdi".into()]), HashSet::new());
    for x in ins {
        let Some((dst, src)) = x.op_str.split_once(", ") else { continue };
        if x.mnemonic == "mov" && props.iter().any(|p| src == format!("qword ptr [{p} + {id:#x}]")) { return true; }
        if matches!(x.mnemonic.as_str(), "cmp" | "test") { continue; }
        let word = |set: &HashSet<String>| x.mnemonic == "mov" && set.contains(src);
        let first = x.mnemonic == "mov" && env.iter().any(|e| src == format!("qword ptr [{e}]"));
        let (is_env, is_props) = (word(&env), word(&props) || first);
        // (a slot of the frame counts by its operand, which is the same where it is read again)
        if !dst.contains('[') || dst.starts_with("qword ptr [rsp") {
            for (set, is) in [(&mut env, is_env), (&mut props, is_props)] {
                if is { set.insert(dst.to_string()); } else { set.remove(dst); }
            }
        }
    }
    false
}

fn text(s: &Scan) -> R<u64> {
    let id = api(s)?.id;
    let builder = one(s.string_funcs("compact-avatar"), "the builder of a message's content")?;
    let ins = s.lx_body(builder, None)?;
    let mut seen: BTreeSet<u64> = BTreeSet::new();
    let mut hits = BTreeSet::new();
    for f in ins.iter().filter_map(target) {
        if !seen.insert(f) || s.lx_callers(f).len() != 2 { continue; }
        // two calls with the same env in the builder's frame, and a node from a register or a call
        let at: Vec<usize> = (0..ins.len()).filter(|&k| target(&ins[k]) == Some(f)).collect();
        let envs: BTreeSet<Option<i64>> = at.iter().map(|&k| put(&ins, k, "rdi", 60).and_then(address)).collect();
        if at.len() != 2 || envs.len() != 1 || envs.contains(&None) { continue; }
        if !at.iter().all(|&k| put(&ins, k, "rsi", 6).is_some_and(|v| rmatch(r"r\w+$", v).is_some())) { continue; }
        if !s.lx_fn(f).is_some_and(|(b, _)| b == f) { continue; }
        let body = s.lx_body(f, None)?;
        let a = args(&body);
        if a.regs == ["rdi", "rsi"] && a.stack == 0 && reads_id(&body, id) { hits.insert(f); }
    }
    one(hits, "msg_text_build")
}

#[cfg(test)]
mod tests {
    use super::super::calls::code;
    use super::*;

    /// The end of the reactions' bar; the key's text is loaded at 9.
    const BAR: [&str; 32] = ["mov rax, qword ptr [r13 + 0x1f8]", "mov qword ptr [rsp + 0xe8], rax", "call 0x1000", "mov rbx, rax",
        "lea rax, [rsp + 0xe8]", "lea rdx, [rsp + 0x1248]", "mov qword ptr [rdx], rax", "mov rax, qword ptr [rip + 0x10]",
        "mov qword ptr [rdx + 8], rax", "lea rsi, [rip - 0x10]", "lea rdi, [rsp + 0x370]", "call 0x2000", "call 0x1000", "mov r15, rax",
        "mov edi, 8", "mov esi, 8", "call 0x3000", "test rax, rax", "je 0x99", "mov qword ptr [rax], r15", "lea rcx, [rsp + 0x1fe0]",
        "mov qword ptr [rcx + 8], rax", "mov qword ptr [rcx], 5", "lea rdi, [rsp + 0x370]", "lea rsi, [rsp + 0x120]", "lea rdx, [rsp + 0x140]",
        "call 0x4000", "lea rsi, [rsp + 0x370]", "mov rdi, rbx", "call 0x5000", "mov rsi, rax", "jmp 0x10"];

    #[test]
    fn the_reactions_bar_shows_how_a_keyed_element_is_added() {
        assert_eq!(bar(&code(&BAR), 9), Some(Bar { new_node: 0x1000, keyed_with_env: 0x4000, add_cached: 0x5000, id: 0x1f8 }));
        for (at, line) in [(0, "mov rax, qword ptr [rsp + 0x1f8]"),          // no field of the props
                           (22, "mov qword ptr [rcx], 4"),                    // another kind of placeholder
                           (27, "lea rsi, [rsp + 0x378]"),                    // something else is added
                           (24, "lea rsi, [rsp + 0x370]"),                    // the key and the element in one place
                           (28, "mov rdi, qword ptr [rsp + 0x20]"),           // not to the kept node
                           (12, "xor eax, eax")] {                            // no new node in the box
            let mut other = BAR.to_vec();
            other[at] = line;
            assert_eq!(bar(&code(&other), 9), None, "{line}");
        }
    }

    #[test]
    fn the_id_is_read_from_the_envs_first_word() {
        let f = ["mov rbx, rdi", "mov r12, qword ptr [rbx]", "mov qword ptr [rsp + 0x20], r12", "mov r12, qword ptr [rbx + 8]", "call 0x1000",
                 "mov r12, qword ptr [rsp + 0x20]", "cmp qword ptr [r12 + 0xc8], -1", "mov rax, qword ptr [r12 + 0x1f8]"];
        assert!(reads_id(&code(&f), 0x1f8));
        assert!(!reads_id(&code(&f), 0x1f0));
        let mut second = f;
        second[1] = "mov r12, qword ptr [rbx + 8]";   // Windows' env: the props are its second word
        assert!(!reads_id(&code(&second), 0x1f8));
        let mut other = f;
        other[5] = "mov r12, qword ptr [rsp + 0x28]";
        assert!(!reads_id(&code(&other), 0x1f8));
    }

    #[test]
    fn the_sizes_a_function_copies() {
        assert_eq!(sizes(&code(&["mov edx, 0x168", "mov rdi, rbx", "call 0x1000", "mov edx, ebp", "call 0x1000"])), BTreeSet::from([0x168]));
    }
}
