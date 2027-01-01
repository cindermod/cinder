//! Above a message's text: what runtime/ui/message_top.cpp and node_slots.cpp add an element with. Only cinder-scan looks
//! for them on Linux (LINUX_RUST_ONLY). Each is what the Windows symbol of the same name is (phxpatch.py, `_message_text`
//! and `_node_api`).
//!
//!   msg_text_build            (parent node (rdi), &env (rsi)) -> node: adds a message's text to the column under its author
//!   content_props_message_id  a field: the message's id in the props, which env has at +8
//!   ui_node_new_node          () -> node
//!   ui_node_add_cached        (node (rdi), &element (rsi)) -> node
//!   ui_node_keyed_element     (out (rdi), &key (rsi), Rc of the closure's data (rdx), its vtable (rcx), &placeholder (r8))
//!
//! Chains. Text: the function with the font sizes 16 and 22 as one immediate and 14 as another that begins by asking whether
//! there is anything to show. Nodes: the function with the key "reaction-bar-" makes a node, puts it into a placeholder of
//! kind 5, and has a wrapper make a keyed element of it, which it then adds.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "msg_text_build" => Ok(text(s)?.0),
        "ui_node_new_node" => Ok(nodes(s)?.new_node),
        "ui_node_add_cached" => Ok(nodes(s)?.add_cached),
        "ui_node_keyed_element" => Ok(nodes(s)?.keyed),
        _ => Err(Miss::Error(format!("message_top has no {name}"))),
    }
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("content_props_message_id".into(), text(s)?.1)]) }

fn op(x: &Ins, mnemonic: &str, ops: &str) -> bool { x.mnemonic == mnemonic && x.op_str == ops }
fn target(x: &Ins) -> Option<u64> { (x.mnemonic == "call").then(|| parse_int(&x.op_str)).flatten().map(|v| v as u64) }
/// What an instruction writes, when its first operand is a register.
fn dst(x: &Ins) -> &str {
    if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "call") || x.mnemonic.starts_with('j') { return ""; }
    x.op_str.split(", ").next().unwrap_or("")
}

// ---- the message's text

fn text(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_message_text", || {
        let mut hits = BTreeSet::new();
        for &f in s.lx_scan(r"\x00\x00\x80\x41\x00\x00\xb0\x41", Some(0x2000), None).keys() {
            let ins = s.lx_body(f, None)?;
            if !builds_text(&ins) { continue; }
            hits.insert((f, one(ids(&ins), "content_props_message_id (the id that the message's text is made with)")?));
        }
        one(hits, "msg_text_build")
    })
}

/// It begins with `mov rax, [env]; cmp byte ptr [rax], 0; je`, sets the font size 14 as well, and has no argument on the stack.
fn builds_text(ins: &[Ins]) -> bool {
    let asks = ins.iter().take(20).position(|x| op(x, "mov", "rax, qword ptr [rsi]"))
        .is_some_and(|k| ins.len() > k + 2 && op(&ins[k + 1], "cmp", "byte ptr [rax], 0") && ins[k + 2].mnemonic == "je");
    asks && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with("dword ptr [") && x.op_str.ends_with(", 0x41600000"))
        && no_stack_args(ins)
}

fn no_stack_args(ins: &[Ins]) -> bool {
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count();
    let Some(frame) = ins.get(pushes).filter(|x| x.mnemonic == "sub").and_then(|x| x.op_str.strip_prefix("rsp, ")).and_then(parse_int) else { return false };
    let first = frame + 8 * pushes as i64 + 8;
    ins.iter().all(|x| rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])).is_none_or(|at| at < first))
}

/// Where the props have the id: they are the first qword of the copy of env + 8 that it makes in its frame, and
/// `mov rsi, qword ptr [props + ID]` is the second argument of the next call.
fn ids(ins: &[Ins]) -> BTreeSet<i64> {
    let mut out = BTreeSet::new();
    let Some(k) = ins.iter().take(40).position(|x| x.mnemonic == "rep movsq") else { return out };
    // `mov ENV, rsi` ... `add ENV, 8` ... `lea rax, [rsp + N]; mov ecx, n; mov rdi, rax; mov rsi, ENV`
    let before = &ins[..k];
    let Some(env) = before.last().filter(|x| x.mnemonic == "mov").and_then(|x| x.op_str.strip_prefix("rsi, ")) else { return out };
    let copies = before.iter().any(|x| op(x, "mov", &format!("{env}, rsi"))) && before.iter().any(|x| op(x, "add", &format!("{env}, 8")))
        && before.iter().any(|x| op(x, "mov", "rdi, rax"));
    let Some((at, props)) = ins[k + 1..].iter().take(4).enumerate().find_map(|(j, x)| {
        (x.mnemonic == "mov").then(|| x.op_str.strip_suffix(", qword ptr [rax]")).flatten().map(|r| (k + 2 + j, r))
    }) else { return out };
    if !copies { return out; }
    // Ways through the function that take other registers for the props lie before or after this stretch: a register that is
    // loaded from the frame again (`mov r13, [rsp + 0x18]`) has them still, so only another source ends it.
    let kept: BTreeSet<&str> = ins[at..].iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(&format!(", {props}")))
        .filter(|d| d.starts_with("qword ptr [rsp")).collect();
    let mut holds = true;
    for (j, x) in ins.iter().enumerate().skip(at) {
        if dst(x) == props {
            holds = x.mnemonic == "mov" && x.op_str.split(", ").nth(1).is_some_and(|src| kept.contains(src));
            continue;
        }
        let Some(id) = rmatch(r"rsi, qword ptr \[(r\w+) \+ (0x[0-9a-f]{3})\]$", &x.op_str).filter(|m| x.mnemonic == "mov" && holds && &m[1] == props) else { continue };
        let next = ins[j + 1..].iter().take(40).find(|y| y.mnemonic == "call" || y.mnemonic == "ret" || matches!(dst(y), "rsi" | "esi" | "sil"));
        if next.is_some_and(|y| y.mnemonic == "call") { out.extend(parse_int(&id[2])); }
    }
    out
}

// ---- nodes

#[derive(Clone, Copy, PartialEq, Debug)]
struct Nodes { new_node: u64, add_cached: u64, keyed: u64 }

fn nodes(s: &Scan) -> R<Arc<Nodes>> {
    s.memo("_lx_nodes", || {
        const KEY: &str = "reaction-bar-";
        // the key is a SmolStr that is written in place: its length, then its bytes
        let keys: BTreeSet<u64> = s.strings(KEY).into_iter().filter_map(|k| k.checked_sub(1)).filter(|&k| s.img.byte(k) == Some(KEY.len() as u8)).collect();
        let bars: BTreeSet<u64> = keys.iter().flat_map(|&k| s.refs(k)).filter_map(|r| s.lx_fn(r)).map(|(b, _)| b).collect();
        let ins = s.lx_body(one(bars, "node api: the reaction bar's function")?, None)?;
        let Some(key) = ins.iter().position(|x| x.mnemonic == "lea" && rip_target(x).is_some_and(|t| keys.contains(&t))) else { miss!("node api: the reaction bar's key is not in its function") };
        let Some((new_node, wrapper, add_cached)) = bar(&ins[key..]) else { miss!("node api: the reaction bar's element is made in another way") };
        let Some((keyed, block)) = keyed(&s.lx_body(wrapper, Some(0x200))?) else { miss!("node api: {wrapper:#x} does not make a keyed element") };
        let element = moved(&s.lx_body(add_cached, Some(0x100))?);
        // node_slots.cpp makes both in buffers of its own, of 0x200 and 0x400 bytes
        if !(0x10..=0x200).contains(&block) || !element.is_some_and(|n| (0x10..=0x400).contains(&n)) {
            miss!("node api: the placeholder has {block:#x} bytes and the element {element:x?}, more than node_slots.cpp has room for");
        }
        if s.lx_ncallers(keyed) < 10 || s.lx_ncallers(add_cached) < 50 || s.lx_ncallers(new_node) < 500 {
            miss!("node api: a function is not as widely used as the node API is");
        }
        Ok(Nodes { new_node, add_cached, keyed })
    })
}

/// (new_node, wrapper, add_cached) after the key: the call whose result goes into the box, which `mov [r], 5` makes a
/// placeholder of; the next call, which gets that as its fourth argument; and the one after it, which gets what that one wrote.
fn bar(ins: &[Ins]) -> Option<(u64, u64, u64)> {
    let ins = &ins[..ins.len().min(60)];
    let boxed = ins.iter().position(|x| x.mnemonic == "mov" && x.op_str.starts_with("qword ptr [rax], r"))?;
    let node = ins[boxed].op_str.strip_prefix("qword ptr [rax], ")?;
    let from = ins[..boxed].iter().position(|x| op(x, "mov", &format!("{node}, rax")))?;
    let new_node = target(ins.get(from.checked_sub(1)?)?)?;
    let five = boxed + ins[boxed..].iter().position(|x| x.mnemonic == "mov" && x.op_str.ends_with("], 5") && x.op_str.starts_with("qword ptr [rcx"))?;
    let next = |k: usize| ins[k..].iter().position(|x| x.mnemonic == "call").map(|j| k + j);
    let (wraps, adds) = (next(five)?, next(next(five)? + 1)?);
    let out = ins[five..wraps].iter().find_map(|x| (x.mnemonic == "lea").then(|| x.op_str.strip_prefix("rdi, ")).flatten())?;
    let handed = ins[wraps + 1..adds].iter().any(|x| op(x, "lea", &format!("rsi, {out}")));
    if !handed || ins[boxed..adds].iter().any(|x| x.mnemonic.starts_with('j')) { return None; }
    Some((new_node, target(&ins[wraps])?, target(&ins[adds])?))
}

/// (keyed_element, the bytes of the placeholder) in the wrapper: the call that gets a vtable in rcx and, in r8, the copy of
/// the wrapper's own fourth argument.
fn keyed(ins: &[Ins]) -> Option<(u64, i64)> {
    let fourth = ins.iter().take(12).find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_suffix(", rcx")).flatten())?;
    let vtable = ins.iter().position(|x| x.mnemonic == "lea" && x.op_str.starts_with("rcx, [rip"))?;
    let call = vtable + ins[vtable..].iter().position(|x| x.mnemonic == "call")?;
    let copy = ins[vtable..call].iter().find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_prefix("r8, ")).flatten())?;
    let from = ins[..vtable].iter().position(|x| op(x, "mov", &format!("rsi, {fourth}")))?;
    let near = &ins[from.saturating_sub(4)..from + 1];
    if !near.iter().any(|x| op(x, "mov", &format!("rdi, {copy}"))) { return None; }
    let size = near.iter().find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_prefix("edx, ")).flatten()).and_then(parse_int)?;
    Some((target(&ins[call])?, size))
}

/// How many bytes a function copies out of its second argument before anything else: `mov edx, N` before its first call,
/// with rsi as it came.
fn moved(ins: &[Ins]) -> Option<i64> {
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    if ins[..call].iter().any(|x| dst(x) == "rsi") { return None; }
    ins[..call].iter().find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_prefix("edx, ")).flatten()).and_then(parse_int)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = match l.strip_prefix("rep movsq") { Some(o) => ("rep movsq", o.trim()), None => l.split_once(' ').unwrap_or((l, "")) };
            Ins { address: 0x1000 + 4 * i as u64, size: 4, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    fn with(lines: &[&str], k: usize, line: &str) -> Vec<Ins> {
        let mut l = lines.to_vec();
        l[k] = line;
        code(&l)
    }

    const TEXT: [&str; 23] = ["push rbx", "sub rsp, 0x138", "mov r14, rsi", "mov rax, qword ptr [rsi]", "cmp byte ptr [rax], 0", "je 0x1100", "add r14, 8",
        "lea rax, [rsp + 0xd8]", "mov ecx, 0xa", "mov rdi, rax", "mov rsi, r14", "rep movsq qword ptr [rdi], qword ptr [rsi]",
        "mov r13, qword ptr [rax]", "mov dword ptr [rsp + 0x78], 0x41600000", "mov qword ptr [rsp + 0x18], r13", "mov r13b, 1",
        "mov r13, qword ptr [rsp + 0x18]", "mov rsi, qword ptr [r13 + 0x1f8]", "movss xmm0, dword ptr [r12]", "mov rdi, r15", "call 0x2000",
        "mov rsi, qword ptr [rsp + 0x50]", "ret"];

    #[test]
    fn the_texts_function_hands_the_messages_id_on() {
        assert!(builds_text(&code(&TEXT)));
        assert_eq!(ids(&code(&TEXT)), BTreeSet::from([0x1f8]));
        for (k, line) in [(4, "cmp byte ptr [rax], 1"), (5, "jne 0x1100"), (13, "nop"), (18, "mov r9, qword ptr [rsp + 0x148]")] {
            assert!(!builds_text(&with(&TEXT, k, line)), "{line}");                      // the last one is an argument on the stack
        }
        for (k, line) in [(6, "add r14, 0x10"), (10, "mov rsi, r15"), (16, "mov r13, qword ptr [rsp + 0x20]"), (19, "mov rsi, r15"), (20, "ret"), (12, "mov r13, qword ptr [rax + 8]")] {
            assert!(ids(&with(&TEXT, k, line)).is_empty(), "{line}");
        }
    }

    const BAR: [&str; 20] = ["lea rsi, [rip - 0x10]", "call 0x2000", "call 0x3000", "mov r15, rax", "mov qword ptr [rsp + 0x370], rax", "call 0x2100", "mov edi, 8",
        "call 0x2200", "test rax, rax", "je 0x1200", "mov qword ptr [rax], r15", "lea rcx, [rsp + 0x1fe0]", "mov qword ptr [rcx + 8], rax", "mov qword ptr [rcx], 5",
        "lea rdi, [rsp + 0x370]", "lea rdx, [rsp + 0x140]", "call 0x4000", "lea rsi, [rsp + 0x370]", "mov rdi, rbx", "call 0x5000"];

    #[test]
    fn the_reaction_bars_calls_are_told_by_what_they_get() {
        assert_eq!(bar(&code(&BAR)), Some((0x3000, 0x4000, 0x5000)));
        for (k, line) in [(3, "nop"), (13, "mov qword ptr [rcx], 4"), (17, "lea rsi, [rsp + 0x140]"), (15, "je 0x1200"), (16, "nop")] {
            assert_eq!(bar(&with(&BAR, k, line)), None, "{line}");
        }
    }

    const WRAP: [&str; 14] = ["push rbx", "mov rbx, rcx", "mov rax, rdx", "call 0x2000", "mov edx, 0x100", "mov rdi, r15", "mov rsi, rbx", "call r13",
        "lea rcx, [rip + 0x100]", "mov rsi, rsp", "mov rdi, r14", "mov rdx, r12", "mov r8, r15", "call 0x6000"];

    #[test]
    fn a_keyed_element_gets_a_vtable_and_the_placeholder() {
        assert_eq!(keyed(&code(&WRAP)), Some((0x6000, 0x100)));
        for (k, line) in [(1, "nop"), (8, "nop"), (12, "mov r8, r14"), (4, "nop"), (13, "call r13")] { assert_eq!(keyed(&with(&WRAP, k, line)), None, "{line}"); }
    }

    #[test]
    fn what_is_moved_out_of_an_element() {
        let add = ["push r14", "sub rsp, 0x198", "mov r14, rdi", "lea rbx, [rsp + 0x30]", "mov edx, 0x168", "mov rdi, rbx", "call 0x2000"];
        assert_eq!(moved(&code(&add)), Some(0x168));
        assert_eq!(moved(&with(&add, 3, "lea rsi, [rsp + 0x30]")), None);
        assert_eq!(moved(&with(&add, 4, "nop")), None);
    }
}
