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
//!   - message_menu_collect_direct: the same function since 2.0.102221, which gives the builder the context itself
//!     instead of a pointer to it (`mov r, rsi`) and calls it directly; the collector then loads the context from
//!     [iter + 0x20] and passes it on. Everything else is as before. A name of its own, as on Windows: an older
//!     Cinder would read every message id from the wrong place. A build has one of the two;
//!   - field menu_ctx_message (the context's message pointer, its first field the message id): in
//!     the builder's case for the kind whose leaf id is "copy-id" (Copy Message ID captures the
//!     message id), the `mov r, [ctx + X]` whose value is read right after (`mov r2, [r]`).
//! Every step must give exactly one answer, or the finder misses.
use super::layout::{self, ItemLayout, Part, TEMPLATE};
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct MessageMenu {
    entry_item: u64,
    collect: u64,
    ctx_message: i64,
    /// The builder's second argument is the context, not a pointer to it.
    direct: bool,
    /// The id leaf, and the register the builder keeps the entry in.
    leaf: u64,
    entry_reg: String,
    /// Every entry's id and where the builder makes it, and the builder: for `entry_case`.
    cases: Vec<(String, u64)>,
    builder: (u64, u64),
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let m = find(s)?;
    Ok(match name {
        "message_menu_entry_item" => m.entry_item,
        "message_menu_collect" if m.direct =>
            return Err(Miss::Absent("message_menu_collect: the builder gets the context itself: see message_menu_collect_direct".into())),
        "message_menu_collect_direct" if !m.direct =>
            return Err(Miss::Absent("message_menu_collect_direct: the builder gets a pointer to the context: see message_menu_collect".into())),
        "message_menu_collect" | "message_menu_collect_direct" => m.collect,
        _ => return Err(Miss::Error(format!("message menu has no {name}"))),
    })
}

/// The message menu's field: menu_ctx_message.
pub fn fields(s: &Scan) -> R<Fields> {
    Ok(vec![("menu_ctx_message".to_string(), find(s)?.ctx_message)])
}

/// Where an item of `size` bytes keeps its parts: `template` is the function that fills a new item's
/// template (navmenus.rs has it from the item constructor), the rest is in the functions the message menu
/// calls for every entry: `set_id(out, item, id(&entry))`, `set_icon(out, item, icon(&entry))`,
/// `set_enabled(out, item, bool)`, `set_variant(out, item, 2)` for the red ones, and since 2.0.102221
/// a second `set_icon` for an icon that some entries lack.
pub fn item_layout(s: &Scan, size: u64, template: u64) -> R<ItemLayout> {
    let m = find(s)?;
    let made = s.lx_body(template, None)?;
    let label = layout::template_label(&made)?;
    let made = layout::stores(&made, "rax");
    let ins = s.disasm(m.builder.0, m.builder.1)?;
    let calls: Vec<(usize, u64)> = ins.iter().enumerate().filter_map(|(k, x)| {
        (x.mnemonic == "call" && x.op_str.starts_with("0x")).then(|| Some((k, parse_int(&x.op_str)? as u64)))?
    }).collect();
    // The calls whose argument is the entry alone, and the call after each: (f, what gets f's answer).
    let entry = format!("rdi, {}", m.entry_reg);
    let handed: Vec<(u64, usize, u64)> = calls.windows(2)
        .filter(|w| ins[w[0].0 - 1].mnemonic == "mov" && ins[w[0].0 - 1].op_str == entry)
        .filter(|w| ins[w[0].0 + 1..w[1].0].iter().all(|x| x.mnemonic == "mov" || x.mnemonic == "lea"))
        .map(|w| (w[0].1, w[1].0, w[1].1)).collect();
    // The id: what the id leaf's text goes to, or the function that one calls.
    let mut ids = BTreeSet::new();
    for f in handed.iter().filter(|h| h.0 == m.leaf).map(|h| h.2).collect::<BTreeSet<_>>() {
        let body = s.lx_body(f, None)?;
        let mut all = vec![body.clone()];
        all.extend(s.lx_direct(&body).into_iter().filter_map(|t| s.lx_body(t, Some(0x100)).ok()));
        ids.insert(one(all.iter().filter_map(|b| layout::id_setter(b, size)), "where a menu item's id goes")?);
    }
    let id = one(ids, "the menu item's id")?;
    // The other parts.
    let mut set: BTreeSet<(Part, i64, u64)> = BTreeSet::new();
    for f in calls.iter().map(|c| c.1).collect::<BTreeSet<_>>() {
        let Some((b, e)) = s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x80) else { continue };
        if let Some((part, at)) = layout::setter(&s.disasm(b, e)?, size) { set.insert((part, at, f)); }
    }
    let of = |p: Part| set.iter().filter(move |x| x.0 == p);
    // The icon every entry has is set right after it was asked for; the second one only if it isn't none.
    let first: BTreeSet<u64> = handed.iter().filter(|h| h.0 != m.leaf && ins[h.1 - 1].op_str == "edx, eax").map(|h| h.2).collect();
    let icon = one(of(Part::Icon).filter(|x| first.contains(&x.2)).map(|x| x.1), "the menu item's icon")?;
    let others: BTreeSet<i64> = of(Part::Icon).filter(|x| !first.contains(&x.2)).map(|x| x.1).collect();
    let icon_2 = if others.is_empty() { None } else { Some(one(others, "the menu item's second icon")?) };
    let disabled = one(of(Part::Enabled).map(|x| x.1), "the menu item's disabled flag")?;
    let red = |f: u64| calls.iter().filter(|c| c.1 == f).all(|c| ins[c.0.saturating_sub(4)..c.0].iter().any(|x| x.mnemonic == "mov" && x.op_str == "edx, 2"));
    let danger = one(of(Part::Byte).filter(|x| red(x.2)).map(|x| x.1), "the menu item's danger variant")?;
    // What a new item has there: no id, no icon, not disabled, plain. The label is in front of the id.
    if id != label + 0x18 || !layout::writes(&made, id, &[0xff]) || !layout::writes(&made, disabled, &[0]) || !layout::writes(&made, danger, &[0])
        || ![Some(icon), icon_2].into_iter().flatten().all(|k| layout::writes(&made, k, &[0xff, 0xff])) {
        miss!("a new menu item has other values where its label ({label:#x}), id ({id:#x}), icons ({icon:#x}, {icon_2:x?}), \
               disabled flag ({disabled:#x}) and variant ({danger:#x}) should be");
    }
    Ok(ItemLayout { label: TEMPLATE + label, id: TEMPLATE + id, icon: TEMPLATE + icon, icon_2: icon_2.map(|k| TEMPLATE + k),
                    disabled: TEMPLATE + disabled, danger: TEMPLATE + danger })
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
    // 2.0.102221: the second argument is the context itself.
    let direct = ctx_regs.is_empty();
    let kept = |arg: &str| -> BTreeSet<String> {
        head[..cut].iter().filter(|x| x.mnemonic == "mov")
            .filter_map(|x| rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).map(|m| m[1].to_string())).collect()
    };
    let ctx = if direct { one(kept("rsi"), "message_menu_entry_item: the context, its second argument or read through it")? }
              else { one(ctx_regs, "message_menu_entry_item: the context read through its second argument")? };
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
        if collects(&s.disasm(b, e)?, direct.then_some(builder.0)) { collect.insert(b); }
    }
    let collect = one(collect, "message_menu_collect (Vec::from_iter over the entries)")?;
    let entry_reg = kept("rdx").into_iter().next().unwrap_or_default();   // only item_layout needs it
    Ok(MessageMenu { entry_item: builder.0, collect, ctx_message, direct, leaf: leaf.0, entry_reg, cases, builder })
}

/// Whether a function gathers one group: it walks the entries from [iter + 8] to [iter + 0x18], 0x10
/// each, gives the builder iter + 0x20 and writes the empty Vec {0, dangling 8, 0}. `direct`: the builder,
/// where it gets the context itself: what is at [iter + 0x20], in the call.
fn collects(ins: &[Ins], direct: Option<u64>) -> bool {
    let has = |mn: &str, pat: &str| ins.iter().any(|x| x.mnemonic == mn && rmatch(pat, &x.op_str).is_some());
    let ctx = match direct {
        None => has("lea", r"rsi, \[r\w+ \+ 0x20\]$"),
        Some(builder) => ins.iter().enumerate().any(|(k, x)| {
            x.mnemonic == "call" && parse_int(&x.op_str) == Some(builder as i64)
                && ins[k.saturating_sub(4)..k].iter().filter(|y| y.mnemonic == "mov").filter_map(|y| y.op_str.strip_prefix("rsi, "))
                    .any(|r| has("mov", &format!(r"{}, qword ptr \[r\w+ \+ 0x20\]$", regex::escape(r))))
        }),
    };
    ctx && has("mov", r"r\w+, qword ptr \[rsi \+ 8\]$") && has("mov", r"r\w+, qword ptr \[rsi \+ 0x18\]$")
        && has("add", r"r\w+, 0x10$") && has("mov", r"qword ptr \[r\w+ \+ 8\], 8$")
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

    #[test]
    fn the_collector_passes_the_context_or_a_pointer_to_it() {
        let by_ref = "mov rbx, rsi\nmov rbp, qword ptr [rsi + 8]\nmov r14, qword ptr [rsi + 0x18]\nmov r15, qword ptr [rip + 0x100]\n\
            add rbp, 0x10\nlea rdi, [rsp + 0x30]\nlea rsi, [rbx + 0x20]\nmov rdx, r13\ncall r15\nmov qword ptr [r14 + 8], 8\nret";
        // 2.0.102221
        let direct = "mov rbp, qword ptr [rsi + 8]\nmov qword ptr [rsp + 8], rsi\nmov r14, qword ptr [rsi + 0x18]\nmov rax, qword ptr [rsp + 8]\n\
            mov r15, qword ptr [rax + 0x20]\nadd rbp, 0x10\nmov rdi, r12\nmov rsi, r15\nmov rdx, r13\ncall 0x900\nmov qword ptr [rbx + 8], 8\nret";
        assert!(collects(&code(by_ref), None) && collects(&code(direct), Some(0x900)));
        assert!(!collects(&code(by_ref), Some(0x900)) && !collects(&code(direct), None) && !collects(&code(direct), Some(0x800)));
        // Vec::extend, the other caller, writes no empty list.
        assert!(!collects(&code(&direct.replace("mov qword ptr [rbx + 8], 8", "imul rdi, r14, 0x270")), Some(0x900)));
        assert!(!collects(&code(&direct.replace("mov rsi, r15", "mov rsi, rbx")), Some(0x900)));
    }
}
