//! A server's channel list on Linux (runtime/ui/channel_list.cpp, runtime/ui/channel_click.cpp): no
//! Python finder, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101686,
//! 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - channel_list_label: `label(out, &ElementId, ArcInner<str>*, len)`, the one function that gets both
//!     a channel's and a category's name. Each caller fills the id {u8 5, u64 id at +8, its key as a static
//!     SmolStr at +0x10} and takes a reference on the name for the call. Drawn with it: the rows of
//!     voice and stage channels, and categories.
//!   - channel_list_item: `item(&item, 5 words, 1 word on the stack)`, the row of any other channel; of the two
//!     functions with the row's strings the one that isn't the channel list's own row. Fields
//!     channel_item_name (a SmolStr, which it clones) and channel_item_id (handed to the call after that,
//!     beside the clone).
//!   - channel_list_click: `click(&mut Window, &mut App, &row, &action)`. The channel list's row
//!     hands a closure of 0x30 bytes to a helper that boxes it with a vtable whose call only puts its
//!     arguments in another order and jumps to the click. Field channel_click_id: where the row's captures
//!     have the channel's id, the one its name label gets.
//!   - Fields click_event_kind and click_event_count: gpui's ClickEvent. A click's count is taken as
//!     `mov esi, 1; cmp byte [e + kind], 2; je; mov rsi, [e + count]`: kind 2 isn't the mouse.
//!   - click_dispatch: `f(&props, &ClickEvent, u8, &mut Window, &mut App)`, which runs the action of Discord's
//!     clickable parts, a channel's row too. The action isn't told about the event, so Cinder reads it here.
//!     Of the functions that load the event's kind first, the one that has the app as its fifth argument and
//!     also asks whether the event's count is 2.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::calls::{address, args, put, slot, target};
use super::util::{find_bytes, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "channel_list_label" => Ok(label(s)?.0),
        "channel_list_item" => Ok(item(s)?.0),
        "channel_list_click" => Ok(click(s)?.0),
        "click_dispatch" => dispatch(s),
        _ => Err(Miss::Error(format!("channels has no {name}"))),
    }
}

pub fn item_fields(s: &Scan) -> R<Fields> {
    let it = item(s)?;
    Ok(vec![("channel_item_name".into(), it.1), ("channel_item_id".into(), it.2)])
}

pub fn click_fields(s: &Scan) -> R<Fields> {
    let (kind, count) = click_event(s)?;
    Ok(vec![("channel_click_id".into(), click(s)?.1), ("click_event_kind".into(), kind), ("click_event_count".into(), count)])
}

struct Label { call: u64, id: i64 }

/// The label call whose ElementId's key is loaded at `ins[k]` (`lea r, [rip + key]`): the function, and the
/// stack slot of the id that goes into it.
fn label_call(ins: &[Ins], k: usize, key_len: usize) -> Option<Label> {
    let reg = ins[k].op_str.split(", ").next()?;
    let end = (k + 24).min(ins.len());
    let call = (k + 1..end).find(|&j| ins[j].mnemonic == "call")?;
    let label = target(&ins[call])?;
    // {(base, offset): (width, value)} of what is stored from the key's tag, just before the lea, to the call
    let mut wrote: HashMap<(String, i64), (String, String)> = HashMap::new();
    for x in ins[k.saturating_sub(3)..call].iter().filter(|x| x.mnemonic == "mov") {
        let Some(m) = rmatch(r"(byte|qword) ptr \[(\w+)(?: \+ (0x[0-9a-f]+|\d+))?\], (\w+)$", &x.op_str) else { continue };
        wrote.insert((m[2].to_string(), m.get(3).map_or(Some(0), |o| parse_int(o.as_str()))?), (m[1].to_string(), m[4].to_string()));
    }
    let is = |base: &str, off: i64, width: &str, v: &str| wrote.get(&(base.to_string(), off)).is_some_and(|w| w.0 == width && w.1 == v);
    let len = if key_len > 9 { format!("{key_len:#x}") } else { key_len.to_string() };
    let ids: Vec<&(String, i64)> = wrote.keys().filter(|(b, d)| is(b, *d, "byte", "5") && is(b, d + 0x10, "byte", "0x18")
        && is(b, d + 0x18, "qword", reg) && is(b, d + 0x20, "qword", &len)).collect();
    let [(base, d)] = ids[..] else { return None };
    let (width, id) = wrote.get(&(base.clone(), d + 8))?;
    let id = slot(put(ins, k + 8, id, 24)?)?;
    // the second argument is that id's address, the third the name with a reference taken, the fourth its length
    let at = if base == "rsp" { *d } else { d + address(put(ins, k, base, 200)?)? };
    let rsi = put(ins, call, "rsi", 12)?;
    let rsi = address(rsi).or_else(|| address(put(ins, call, rsi, 16)?))?;
    let name = put(ins, call, "rdx", 20).and_then(slot).is_some() && put(ins, call, "rcx", 12).and_then(slot).is_some();
    let taken = ins[k..call].iter().any(|x| x.mnemonic == "lock inc" && x.op_str == "qword ptr [rdx]");
    (width == "qword" && at == rsi && name && taken).then_some(Label { call: label, id })
}

/// The label calls for a key ("ch-name"), each with the function it is in.
fn label_calls(s: &Scan, key: &str) -> R<Vec<(u64, Label)>> {
    let keys: BTreeSet<u64> = s.strings(key).into_iter().collect();
    let mut out = Vec::new();
    for f in s.string_funcs(key) {
        let ins = s.lx_body(f, None)?;
        for k in 0..ins.len() {
            if ins[k].mnemonic == "lea" && rip_target(&ins[k]).is_some_and(|t| keys.contains(&t)) {
                if let Some(l) = label_call(&ins, k, key.len()) { out.push((f, l)); }
            }
        }
    }
    Ok(out)
}

/// The label, the channel list's own row (which makes a channel's), and the slot it keeps the channel's id in.
fn label(s: &Scan) -> R<Arc<(u64, u64, i64)>> {
    s.memo("_lx_channel_label", || {
        let (ch, cat) = (label_calls(s, "ch-name")?, label_calls(s, "cat-name")?);
        let cats: BTreeSet<u64> = cat.iter().map(|c| c.1.call).collect();
        let hits = ch.iter().filter(|c| cats.contains(&c.1.call)).map(|c| (c.1.call, c.0, c.1.id));
        let (f, row, id) = one(hits, "channel_list_label (gets a channel's and a category's name)")?;
        let a = args(&s.lx_body(f, None)?);
        if a.regs != ["rcx", "rdi", "rdx", "rsi"] || a.stack != 0 {
            miss!("channel_list_label {f:#x}: takes {:?} and {} words on the stack, not 4 arguments", a.regs, a.stack);
        }
        Ok((f, row, id))
    })
}

/// The sidebar item's row, and where its item has the name and the id.
fn item(s: &Scan) -> R<Arc<(u64, i64, i64)>> {
    s.memo("_lx_channel_item", || {
        let own = s.string_funcs("ch-chat-ix");
        let rows = s.string_funcs("sidebar-channel");
        let hits = s.string_funcs("APP_CHANNEL_APP_RUNNING").into_iter().filter(|f| rows.contains(f) && !own.contains(f));
        let f = one(hits, "channel_list_item")?;
        let ins = s.lx_body(f, None)?;
        let a = args(&ins);
        if a.regs != ["r8", "r9", "rcx", "rdi", "rdx", "rsi"] || a.stack != 1 {
            miss!("channel_list_item {f:#x}: takes {:?} and {} words on the stack, not 6 registers and 1", a.regs, a.stack);
        }
        let (name, id) = item_layout(&ins)?;
        Ok((f, name, id))
    })
}

/// Where the item (the first argument) has the channel's name, the one SmolStr cloned from it straight, and its
/// id, which the call after that gets as its first argument, with the clone as its second.
fn item_layout(ins: &[Ins]) -> R<(i64, i64)> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let held = one(head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).map(|m| m[1].to_string())),
                   "channel_list_item: the register of its item")?;
    // id: loaded from the item into a register, then kept in a stack slot
    let mut kept: Vec<(i64, i64)> = Vec::new();   // (offset, slot)
    for w in head.windows(2) {
        let Some(m) = rmatch(&format!(r"(r\w+), qword ptr \[(?:rdi|{held}) \+ (0x[0-9a-f]+)\]$"), &w[0].op_str) else { continue };
        let to = w[1].op_str.split_once(", ").filter(|(_, r)| w[1].mnemonic == "mov" && *r == &m[1]).and_then(|(d, _)| slot(d));
        if let Some(to) = to { kept.push((parse_int(&m[2]).unwrap(), to)); }
    }
    let mut found = BTreeSet::new();
    for (k, w) in ins.windows(2).enumerate() {
        let Some(m) = rmatch(&format!(r"(r\w+), \[{held} \+ (0x[0-9a-f]+)\]$"), &w[0].op_str) else { continue };
        if w[0].mnemonic != "lea" || w[1].mnemonic != "cmp" || w[1].op_str != format!("byte ptr [{held} + {}], 0x19", &m[2]) { continue; }
        let Some(call) = (k..(k + 40).min(ins.len())).find(|&j| ins[j].mnemonic == "call") else { continue };
        let Some(first) = put(ins, call, "rdi", 12).and_then(slot) else { continue };
        // the second argument: the clone's address, a register last set to one of the stack's
        let Some(second) = put(ins, call, "rsi", 12) else { continue };
        if address(second).or_else(|| address(put(ins, call, second, 30)?)).is_none() { continue; }
        for &(off, to) in &kept { if to == first { found.insert((parse_int(&m[2]).unwrap(), off)); } }
    }
    one(found, "channel_list_item: the item's name and id")
}

/// Whether the code at `f` only gives its arguments (closure, event, window, app) on as (window, app,
/// closure, event) and jumps: to what.
fn handed_on(ins: &[Ins]) -> Option<u64> {
    let mut holds: HashMap<String, String> = HashMap::new();
    let get = |h: &HashMap<String, String>, r: &str| h.get(r).cloned().unwrap_or_else(|| r.to_string());
    for x in ins.iter().take(8) {
        if x.mnemonic == "jmp" {
            let right = [("rdi", "rdx"), ("rsi", "rcx"), ("rdx", "rdi"), ("rcx", "rsi")].iter().all(|(r, v)| get(&holds, r) == *v);
            return if right { x.op_str.strip_prefix("0x").and_then(|_| parse_int(&x.op_str)).map(|v| v as u64) } else { None };
        }
        let m = rmatch(r"(r\w+), (r\w+)$", &x.op_str)?;
        if x.mnemonic != "mov" { return None; }
        let v = get(&holds, &m[2]);
        holds.insert(m[1].to_string(), v);
    }
    None
}

/// The clicks a function boxes a closure of 0x30 bytes for: what `handed_on` says of its vtable's call.
fn boxed_click(s: &Scan, helper: u64) -> R<BTreeSet<u64>> {
    let mut out = BTreeSet::new();
    for v in s.lx_body(helper, None)?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
        if v % 8 != 0 || s.qword(v + 8) != 0x30 || s.qword(v + 16) != 8 || s.qword(v + 32) != s.qword(v + 40) { continue; }
        let Some((b, e)) = s.lx_fn(s.qword(v + 32)).filter(|&(b, e)| b == s.qword(v + 32) && e - b <= 0x20) else { continue };
        out.extend(handed_on(&s.disasm(b, e)?).filter(|&f| s.lx_fn(f).is_some_and(|x| x.0 == f)));
    }
    Ok(out)
}

/// The click and where the row it gets has the channel's id.
fn click(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_channel_click", || {
        let (_, builder, id) = *label(s)?;
        if !s.string_funcs("ch-chat-ix").contains(&builder) || !s.string_funcs("ch-inv-ix").contains(&builder) {
            miss!("channel_list_click: {builder:#x} makes a channel's name but not its row's buttons");
        }
        let ins = s.lx_body(builder, None)?;
        let mut hits = BTreeSet::new();
        for (k, x) in ins.iter().enumerate() {
            let Some(helper) = target(x) else { continue };
            let Some(at) = captured(&ins, k, id) else { continue };
            if !s.lx_fn(helper).is_some_and(|(b, e)| b == helper && e - b <= 0x200) { continue; }
            for f in boxed_click(s, helper)? { hits.insert((f, at)); }
        }
        let (f, at) = one(hits, "channel_list_click: the row's click")?;
        // it opens the channel in the workspace: with the row it was given, one of its calls names that view
        const VIEW: &str = "discord_desktop_workspace::workspace::Workspace";
        let views = s.string_funcs(VIEW);
        if !s.lx_direct(&s.lx_body(f, Some(0x200))?).iter().any(|c| views.contains(c)) {
            miss!("channel_list_click: {f:#x} does not reach the workspace");
        }
        Ok((f, at))
    })
}

/// Where a closure's captures, the third argument of the call at `ins[k]`, have the value of stack slot `id`:
/// `mov [rdx + N], R` since the call before, with R last loaded from that slot.
fn captured(ins: &[Ins], k: usize, id: i64) -> Option<i64> {
    let from = ins[..k].iter().rposition(|x| x.mnemonic == "call").map_or(0, |i| i + 1);
    let mut at = BTreeSet::new();
    for j in from..k {
        let Some(m) = rmatch(r"qword ptr \[rdx \+ (0x[0-9a-f]+)\], (r\w+)$", &ins[j].op_str) else { continue };
        if ins[j].mnemonic == "mov" && put(ins, j, &m[2], 24).and_then(slot) == Some(id) { at.insert(parse_int(&m[1])?); }
    }
    one(at, "").ok()
}

/// ClickEvent's (kind, count) offsets: a component's handler that takes only a click's count,
/// `mov rax, rsi; mov rdi, [rdi + 8]; mov esi, 1; cmp byte [rdi + kind], 2; je; mov rsi, [rdi + count]; mov rdi, rax`.
/// Every copy must agree.
fn click_event(s: &Scan) -> R<(i64, i64)> {
    let d = s.img.text_bytes();
    let hits = [(r"\x48\x89\xf0\x48\x8b\x7f\x08\xbe\x01\x00\x00\x00\x80\x7f.\x02\x74\x04\x48\x8b\x77.\x48\x89\xc7", 14),
                (r"\x48\x89\xf0\x48\x8b\x7f\x08\x80\x7f.\x02\xbe\x01\x00\x00\x00\x74\x04\x48\x8b\x77.\x48\x89\xc7", 9)].iter()
        .flat_map(|&(p, kind)| find_bytes(s.img.pool(), p, d).into_iter().map(move |(at, _)| (d[at + kind] as i64, d[at + 21] as i64)))
        .collect::<Vec<_>>();
    one(hits, "the click event's kind and count")
}

/// The function that is given every click on Discord's clickable parts and picks what it does.
fn dispatch(s: &Scan) -> R<u64> {
    let (kind, count) = click_event(s)?;
    let pattern = format!(r"\x0f\xb6[\x46\x4e\x56\x5e\x66\x6e\x76\x7e]\x{kind:02x}");
    let mut hits = BTreeSet::new();
    for (at, _) in find_bytes(s.img.pool(), &pattern, s.img.text_bytes()) {
        let at = s.img.text.0 + at as u64;
        let Some((b, e)) = s.lx_fn(at).filter(|&(b, _)| at - b <= 0x40) else { continue };
        if dispatches(&s.disasm(b, e)?, kind, count) { hits.insert(b); }
    }
    one(hits, "click_dispatch")
}

/// Whether the code clears a flag of its fifth argument, loads the kind of the event in its second and later compares
/// that event's count with 2.
fn dispatches(ins: &[Ins], kind: i64, count: i64) -> bool {
    let Some(k) = ins.iter().take(24).position(|x| x.mnemonic == "movzx" && x.op_str.ends_with(&format!(", byte ptr [rsi + {kind:#x}]"))) else { return false };
    let app = ins[..k].iter().any(|x| x.mnemonic == "mov" && rmatch(r"byte ptr \[r8 \+ 0x[0-9a-f]+\], 0$", &x.op_str).is_some());
    let kept = ins[..k].iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(r"(r\w+), rsi$", &x.op_str).map(|m| m[1].to_string()));
    let at = if count > 9 { format!("{count:#x}") } else { count.to_string() };
    app && kept.is_some_and(|r| ins[k..].iter().any(|x| x.mnemonic == "cmp" && x.op_str == format!("qword ptr [{r} + {at}], 2")))
}

#[cfg(test)]
mod tests {
    use super::super::calls::code;
    use super::*;

    /// A channel's label call as the row makes it: the id in rbx's struct at rsp + 0xb10, from slot 0x28.
    const CALL: [&str; 18] = ["lea rbx, [rsp + 0xb10]", "mov rax, qword ptr [rsp + 0x28]", "mov byte ptr [rbx + 0x10], 0x18", "lea rcx, [rip - 0x10]",
        "mov qword ptr [rbx + 0x18], rcx", "mov qword ptr [rbx + 0x20], 7", "mov qword ptr [rbx + 8], rax", "mov byte ptr [rbx], 5",
        "mov rdx, qword ptr [rsp + 0x348]", "lock inc qword ptr [rdx]", "jle 0x99", "mov rcx, qword ptr [rsp + 0x350]",
        "lea rbx, [rsp + 0x3f0]", "lea r15, [rsp + 0xb10]", "mov rdi, rbx", "mov rsi, r15", "call 0x1000", "ret "];

    fn with(at: usize, line: &str) -> Vec<Ins> { let mut l = CALL.to_vec(); l[at] = line; code(&l) }

    #[test]
    fn the_label_call_is_read_from_its_arguments() {
        let l = label_call(&code(&CALL), 3, 7).unwrap();
        assert_eq!((l.call, l.id), (0x1000, 0x28));
        for (at, line) in [(2, "mov byte ptr [rbx + 0x10], 0x19"),      // the key is no static string
                           (5, "mov qword ptr [rbx + 0x20], 8"),        // another key's length
                           (7, "mov byte ptr [rbx], 4"),                // another kind of id
                           (8, "lea rdx, [rsp + 0x348]"),               // the name's address instead of its Arc
                           (9, "nop "),                                 // no reference is taken for the call
                           (13, "lea r15, [rsp + 0xb20]"),              // another id is passed
                           (1, "mov rax, qword ptr [r14 + 0x28]")] {    // the id isn't kept in the frame
            assert!(label_call(&with(at, line), 3, 7).is_none(), "{line}");
        }
    }

    /// The start of the item's row: the id kept in the frame, the name cloned, both handed on.
    const ITEM: [&str; 13] = ["mov r14, rdi", "mov rax, qword ptr [rdi + 0xd8]", "mov qword ptr [rsp + 0x38], rax", "call 0x1000",
        "lea rsi, [r14 + 0x78]", "cmp byte ptr [r14 + 0x78], 0x19", "je 0x99", "movups xmm0, xmmword ptr [rsi]", "lea r12, [rsp + 0x3f0]",
        "movaps xmmword ptr [r12], xmm0", "mov rdi, qword ptr [rsp + 0x38]", "mov rsi, r12", "call 0x2000"];

    #[test]
    fn the_items_name_and_id_belong_together() {
        assert_eq!(item_layout(&code(&ITEM)).unwrap(), (0x78, 0xd8));
        let mut other = ITEM.to_vec();
        other[10] = "mov rdi, qword ptr [rsp + 0x40]";   // the call gets something else than the id
        assert!(item_layout(&code(&other)).is_err());
        // two names, each with the id: no guess
        let mut two = ITEM.to_vec();
        two.extend(["lea rsi, [r14 + 0x90]", "cmp byte ptr [r14 + 0x90], 0x19", "lea r12, [rsp + 0x3f0]", "mov rdi, qword ptr [rsp + 0x38]", "mov rsi, r12", "call 0x2000"]);
        assert!(item_layout(&code(&two)).is_err());
    }

    #[test]
    fn the_click_closure_only_reorders_its_arguments() {
        let good = ["mov rax, rsi", "mov r8, rdi", "mov rdi, rdx", "mov rsi, rcx", "mov rdx, r8", "mov rcx, rax", "jmp 0x5000"];
        assert_eq!(handed_on(&code(&good)), Some(0x5000));
        let mut swapped = good;
        swapped[4] = "mov rdx, rax";
        assert_eq!(handed_on(&code(&swapped)), None);
        assert_eq!(handed_on(&code(&["add rdi, 8", "jmp 0x5000"])), None);
    }

    #[test]
    fn the_dispatch_reads_the_event_it_is_given() {
        let good = ["mov rbx, r8", "mov r12, rsi", "mov r15, rdi", "mov byte ptr [r8 + 0x5f0], 0", "movzx r13d, byte ptr [rsi + 0x2e]",
                    "cmp r13b, 2", "call 0x1000", "cmp qword ptr [r12 + 8], 2", "ret "];
        assert!(dispatches(&code(&good), 0x2e, 8));
        for (at, line) in [(3, "mov byte ptr [rcx + 0x5f0], 0"),            // the app is the fourth argument: another function
                           (4, "movzx r13d, byte ptr [rdi + 0x2e]"),        // not the event's
                           (1, "mov r12, rdx"),                             // the event isn't kept
                           (7, "cmp qword ptr [r15 + 8], 2")] {             // something else's count
            let mut other = good;
            other[at] = line;
            assert!(!dispatches(&code(&other), 0x2e, 8), "{line}");
        }
        assert!(!dispatches(&code(&good), 0x36, 8));
    }

    #[test]
    fn a_rows_captures_hold_the_labels_id() {
        let f = ["mov r14, qword ptr [rsp + 0x28]", "call 0x1000", "lea rdx, [rsp + 0xb10]", "mov qword ptr [rdx + 0x20], r14",
                 "mov qword ptr [rdx + 0x18], rax", "call 0x2000"];
        assert_eq!(captured(&code(&f), 5, 0x28), Some(0x20));
        assert_eq!(captured(&code(&f), 5, 0x30), None);
    }
}
