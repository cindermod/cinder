//! The message context menu on Linux (runtime/core/context_menu.cpp): no Python finder, cinder-scan
//! only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//! Both Linux builds (2.0.101686 and 2.0.101989) build the menu as Windows 2.0.101989 does: a list of
//! 16-byte entries (kind at +0, flag at +1), a builder that takes one by reference,
//! `message_menu_entry_item(out, &ctx, &entry)`, and `message_menu_collect(out Vec, iter)` that
//! gathers one group (Vec::from_iter, inlined loop). Found as:
//!   - the id leaf `id(&entry) -> &str`: the one function referring to "staff-test-message-report",
//!     which also refers to "add-reaction" and starts `movzx eax, byte ptr [rdi]` with a jump table;
//!   - message_menu_entry_item: the one function calling that leaf (of two, the one that switches on
//!     the entry's kind); its head reads the context
//!     through its second argument (`mov r, [rsi]`) and switches on the entry's kind byte
//!     (`movzx eax, byte ptr [rdx]`, a jump table);
//!   - message_menu_collect: Phoenix calls the builder through a GOT slot (`mov r, [rip + slot];
//!     call r`): of the functions loading that slot (or calling it directly), the one that walks
//!     the entries ([iter + 8] up to [iter + 0x18], 0x10 each), passes &ctx (iter + 0x20) and writes
//!     the empty Vec {0, dangling 8, 0}; Vec::extend, the other, has no such store;
//!   - field menu_ctx_message (the context's message pointer, its first field the message id): in
//!     the builder's case for the kind whose leaf id is "copy-id" (Copy Message ID captures the
//!     message id), the `mov r, [ctx + X]` whose value is read right after (`mov r2, [r]`).
//! Every step must give exactly one answer, or the finder misses.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct MessageMenu {
    entry_item: u64,
    collect: u64,
    ctx_message: i64,
    /// Every entry's id and where the builder makes it, and the builder: for `entry_case`.
    cases: Vec<(String, u64)>,
    builder: (u64, u64),
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let m = find(s)?;
    Ok(match name {
        "message_menu_entry_item" => m.entry_item,
        "message_menu_collect" => m.collect,
        _ => return Err(Miss::Error(format!("message menu has no {name}"))),
    })
}

/// The message menu's field: menu_ctx_message.
pub fn fields(s: &Scan) -> R<Fields> {
    Ok(vec![("menu_ctx_message".to_string(), find(s)?.ctx_message)])
}

/// Where message_menu_entry_item makes the entry with this id ("edit"), and its own (start, end).
pub fn entry_case(s: &Scan, id: &str) -> R<(u64, (u64, u64))> {
    let m = find(s)?;
    let at = one(m.cases.iter().filter(|c| c.0 == id).map(|c| c.1), &format!("message menu entry \"{id}\""))?;
    Ok((at, m.builder))
}

fn find(s: &Scan) -> R<Arc<MessageMenu>> { s.memo("_lx_message_menu", || search(s)) }

/// The jump table a `movzx eax, byte ptr [<reg>]; lea rcx, [rip + T]; movsxd ...; add; jmp rax`
/// head switches on, from the head's instructions up to its first `jmp`: (T, the register the
/// kind byte is read through).
fn switch_table(head: &[Ins]) -> Option<(u64, String)> {
    let mut kind_reg = None;
    for x in head {
        if x.mnemonic == "jmp" { break; }
        if x.mnemonic == "movzx" {
            if let Some(m) = rmatch(r"eax, byte ptr \[(r\w+)\]$", &x.op_str) { kind_reg = Some(m[1].to_string()); }
        }
        if x.mnemonic == "lea" && kind_reg.is_some() && x.op_str.contains("[rip") {
            return rip_target(x).map(|t| (t, kind_reg.clone().unwrap()));
        }
    }
    None
}

/// Where kind `k` of the jump table at `table` goes: table + its i32 entry, if inside `func`.
fn case(s: &Scan, table: u64, k: u64, func: (u64, u64)) -> Option<u64> {
    let b = s.img.bytes(table + 4 * k, 4)?;
    let t = (table as i64 + i32::from_le_bytes(b.try_into().ok()?) as i64) as u64;
    (func.0 < t && t < func.1).then_some(t)
}

/// What a case of the id leaf returns: `lea rax, [rip + p]` and `mov edx, n` up to its `ret`,
/// following `jmp`s (the cases share their tails). None for a case that does anything else (the
/// ids that depend on the entry's flag).
fn leaf_case(s: &Scan, at: u64, leaf: (u64, u64)) -> Option<Vec<u8>> {
    let (mut ptr, mut len, mut pc) = (None, None, at);
    for _hop in 0..4 {
        let ins = s.disasm(pc, (pc + 0x20).min(leaf.1)).ok()?;
        let mut next = None;
        for x in &ins {
            match x.mnemonic.as_str() {
                "lea" if x.op_str.starts_with("rax, [rip") => ptr = rip_target(x),
                "mov" if x.op_str.starts_with("edx, ") => len = parse_int(&x.op_str[5..]),
                "ret" => {
                    let (p, n) = (ptr?, len?);
                    return (1..=64).contains(&n).then(|| s.img.read(p, n as u64).into_owned());
                }
                "jmp" => { next = parse_int(&x.op_str).map(|v| v as u64); break; }
                _ => return None,
            }
        }
        pc = next?;
    }
    None
}

fn search(s: &Scan) -> R<MessageMenu> {
    // The id leaf.
    let mut leaves = BTreeSet::new();
    for st in s.strings("staff-test-message-report") {
        for r in s.refs(st) {
            if let Some(f) = s.lx_fn(r) { leaves.insert(f); }
        }
    }
    let leaf = one(leaves, "message menu id leaf (refers to \"staff-test-message-report\")")?;
    if !s.string_funcs("add-reaction").contains(&leaf.0) { miss!("message menu id leaf {:#x}: no \"add-reaction\"", leaf.0); }
    let Some((leaf_table, leaf_reg)) = switch_table(&s.lx_body(leaf.0, Some(0x20))?) else {
        miss!("message menu id leaf {:#x}: no jump table on the entry's kind", leaf.0)
    };
    if leaf_reg != "rdi" { miss!("message menu id leaf {:#x}: reads the kind through {leaf_reg}, not its argument", leaf.0); }
    // The kinds, in table order, until an entry is not an instruction of the leaf (the table has no
    // length; what follows it is other data): the one whose id is "copy-id".
    let starts: BTreeSet<u64> = s.lx_body(leaf.0, None)?.iter().map(|x| x.address).collect();
    let mut copy_id = Vec::new();
    let mut ids = Vec::new();   // (kind, id), without the ids that depend on the entry's flag
    let mut kinds = 0;
    while let Some(t) = case(s, leaf_table, kinds, leaf).filter(|t| starts.contains(t)) {
        if let Some(id) = leaf_case(s, t, leaf) {
            if id == b"copy-id" { copy_id.push(kinds); }
            ids.push((kinds, String::from_utf8_lossy(&id).into_owned()));
        }
        kinds += 1;
        if kinds > 64 { miss!("message menu id leaf {:#x}: more than 64 kinds", leaf.0); }
    }
    let copy_id = one(copy_id, "message menu kind with the id \"copy-id\"")?;

    // The builder: the one function calling the leaf. 2.0.102218 has a second one, a part of the builder it
    // calls for one kind of entry; that one switches on no kind.
    let mut callers: BTreeSet<(u64, u64)> = s.call_sites(leaf.0).into_iter().filter_map(|c| s.lx_fn(c)).collect();
    if callers.len() > 1 {
        let mut builders = BTreeSet::new();
        for &f in &callers {
            if switches_on_kind(&s.lx_body(f.0, Some(0x60))?) { builders.insert(f); }
        }
        callers = builders;
    }
    let builder = one(callers, "message_menu_entry_item (functions calling the id leaf)")?;
    let head = s.lx_body(builder.0, Some(0x60))?;
    let cut = head.iter().position(|x| x.mnemonic == "jmp").unwrap_or(head.len());
    let ctx_regs: BTreeSet<String> = head[..cut].iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"(r\w+), qword ptr \[rsi\]$", &x.op_str).map(|m| m[1].to_string())).collect();
    let ctx = one(ctx_regs, "message_menu_entry_item: the context read through its second argument")?;
    let Some((table, reg)) = switch_table(&head) else { miss!("message_menu_entry_item {:#x}: no jump table on the kind", builder.0) };
    if reg != "rdx" { miss!("message_menu_entry_item {:#x}: switches on [{reg}], not on its third argument", builder.0); }

    let cases = ids.into_iter().filter_map(|(k, id)| Some((id, case(s, table, k, builder)?))).collect();

    // menu_ctx_message: in the copy-id case, before its first call.
    let Some(at) = case(s, table, copy_id, builder) else { miss!("message_menu_entry_item: kind {copy_id} (copy-id) has no case") };
    let ins = s.disasm(at, (at + 0x40).min(builder.1))?;
    let cut = ins.iter().position(|x| x.mnemonic == "call" || x.mnemonic == "jmp").unwrap_or(ins.len());
    let mut offs = BTreeSet::new();
    for w in ins[..cut].windows(2) {
        let Some(m) = rmatch(&format!(r"(r\w+), qword ptr \[{ctx} \+ (0x[0-9a-f]+)\]$"), &w[0].op_str) else { continue };
        if w[0].mnemonic == "mov" && w[1].mnemonic == "mov"
            && rmatch(&format!(r"r\w+, qword ptr \[{}\]$", &m[1]), &w[1].op_str).is_some() {
            offs.insert(parse_int(&m[2]).unwrap());
        }
    }
    let ctx_message = one(offs, "menu_ctx_message (the copy-id case's message read)")?;

    // The collector: a function loading the builder from its GOT slot (or calling it).
    let mut users = BTreeSet::new();
    for slot in s.qword_hits(builder.0) {
        for r in s.refs(slot) {
            if let Some(f) = s.lx_fn(r) { users.insert(f); }
        }
    }
    for c in s.call_sites(builder.0) {
        if let Some(f) = s.lx_fn(c) { users.insert(f); }
    }
    let mut collect = BTreeSet::new();
    for &(b, e) in &users {
        if e - b > 0x200 { continue; }
        let ins = s.disasm(b, e)?;
        let has = |mn: &str, pat: &str| ins.iter().any(|x| x.mnemonic == mn && rmatch(pat, &x.op_str).is_some());
        if has("mov", r"r\w+, qword ptr \[rsi \+ 8\]$") && has("mov", r"r\w+, qword ptr \[rsi \+ 0x18\]$")
            && has("lea", r"rsi, \[r\w+ \+ 0x20\]$") && has("add", r"r\w+, 0x10$")
            && has("mov", r"qword ptr \[r\w+ \+ 8\], 8$") {
            collect.insert(b);
        }
    }
    let collect = one(collect, "message_menu_collect (Vec::from_iter over the entries)")?;
    Ok(MessageMenu { entry_item: builder.0, collect, ctx_message, cases, builder })
}

/// Whether a function begins by switching on the entry's kind, the byte its third argument points to.
fn switches_on_kind(head: &[Ins]) -> bool { switch_table(head).is_some_and(|t| t.1 == "rdx") }

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &str) -> Vec<Ins> {
        lines.lines().enumerate().map(|(k, l)| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: k as u64, size: 1, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }

    #[test]
    fn the_builder_switches_on_the_kind_in_rdx() {
        let head = "push rbx\nmov r14, qword ptr [rsi]\nmovzx eax, byte ptr [rdx]\nlea rcx, [rip + 0x100]\nmovsxd rax, dword ptr [rcx + rax*4]\nadd rax, rcx\njmp rax";
        assert!(switches_on_kind(&code(head)));
        assert!(!switches_on_kind(&code(&head.replace("byte ptr [rdx]", "byte ptr [rdi]"))));   // the id leaf's own switch
        // 2.0.102218's other caller of the id leaf switches on nothing.
        assert!(!switches_on_kind(&code("push rbx\nmov rbx, rdi\nmov rdi, rsi\ncall 0x100\nret")));
    }
}
