//! The order of the DM list on Linux (runtime/plugins/pinDms): no Python finder there, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - dm_sort_key(out, state, channel) -> out {+0 last activity, +8, a flag byte, the channel's id}: the key
//!     the helper in state-core's dm_order.rs makes for a channel (it writes 2 as the flag for one that is
//!     not there). Fields dm_key_flag and dm_key_channel: where the flag and the id go.
//!   - dm_event_handler(out, state, change, ...): the only function that calls that helper. Windows has a
//!     function of its own that brings the order up to date (dm_order_update); here that is part of this one.
//!   - fields dm_order_at, dm_order_seen, dm_state_version: the order lies in the state at the first, and the
//!     version of the state it was made for lies in the order at the second, with a byte after it that is 1
//!     once there is an order. The handler moves a part of the state to its stack, compares that word with
//!     the state's own version (the third) and, when they differ, rebuilds the order and reports the change.
//!     The rebuild must write exactly those two, and make its keys with dm_sort_key.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

struct Order { key: u64, flag: i64, channel: i64, handler: u64, at: i64, seen: i64, version: i64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let o = find(s)?;
    Ok(match name {
        "dm_sort_key" => o.key,
        "dm_event_handler" => o.handler,
        _ => return Err(Miss::Error(format!("dms has no {name}"))),
    })
}

pub fn fields(s: &Scan) -> R<Fields> {
    let mut f = super::extra(s, "dm_key_flag", |s| Ok(find(s)?.flag))?;
    f.extend(super::extra(s, "dm_key_channel", |s| Ok(find(s)?.channel))?);
    f.extend(super::extra(s, "dm_order_at", |s| Ok(find(s)?.at))?);
    f.extend(super::extra(s, "dm_order_seen", |s| Ok(find(s)?.seen))?);
    f.extend(super::extra(s, "dm_state_version", |s| Ok(find(s)?.version))?);
    Ok(f)
}

fn target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

fn mov<'a>(x: &'a Ins, op: &str) -> Option<regex::Captures<'a>> { rmatch(op, &x.op_str).filter(|_| x.mnemonic == "mov") }

/// `[r]`, `[r + 8]`, `[r + 0x10]`: the offset, from a match's group of what follows the register.
fn offset(m: Option<regex::Match>) -> i64 { m.map_or(0, |m| parse_int(m.as_str().trim_start_matches(" + ")).unwrap_or(-1)) }

const OFF: &str = r"( \+ (?:0x[0-9a-f]+|\d))?";

fn find(s: &Scan) -> R<Arc<Order>> {
    s.memo("_lx_dm_order", || {
        let path = format!("{}crates/state-core/src\\dm_order.rs", DESKTOP_SRC.strip_suffix("desktop/").unwrap_or(DESKTOP_SRC));
        let helper = one(s.location_funcs_any(&path), "the DM order's helper (state-core/src/dm_order.rs)")?;
        let handler = one(s.lx_callers(helper).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0), "dm_event_handler (calls the DM order's helper)")?;
        let mut keys = BTreeSet::new();
        for k in keys_made(&s.lx_body(helper, None)?) {
            if let Some((flag, channel)) = key_fields(&s.lx_body(k, None)?) { keys.insert((k, flag, channel)); }
        }
        let (key, flag, channel) = one(keys, "dm_sort_key (makes the helper's keys)")?;

        let ins = s.lx_body(handler, None)?;
        let mut hits = BTreeSet::new();
        for (kept, version, rebuild) in stale(&ins) {
            let Some(seen) = marks(&s.lx_body(rebuild, None)?, version) else { continue };
            hits.insert((kept - seen, seen, version, rebuild));
        }
        let (place, seen, version, rebuild) = one(hits, "the DM order's version check in dm_event_handler")?;
        // The rebuild's keys: the collecting function and the one it maps over the channels.
        let mut maps = false;
        for f in s.lx_direct(&s.lx_body(rebuild, None)?) {
            if s.lx_fn(f).is_none_or(|(b, e)| b != f || e - b > 0x400) { continue; }
            for g in s.lx_direct(&s.lx_body(f, None)?) {
                if s.lx_fn(g).is_none_or(|(b, e)| b != g || e - b > 0x400) { continue; }
                maps |= s.lx_direct(&s.lx_body(g, None)?).contains(&key);
            }
        }
        if !maps { miss!("dm_sort_key {key:#x}: the DM order's rebuild {rebuild:#x} makes its keys another way"); }
        let at = moved_from(&ins, place)?;
        Ok(Order { key, flag, channel, handler, at, seen, version })
    })
}

/// The functions `ins` (the helper) makes a channel's key with: `lea rdi, [rsp + K]; ...; call key`, and 2 written
/// to that key's flag for a channel that is not there.
fn keys_made(ins: &[Ins]) -> BTreeSet<u64> {
    let mut out = BTreeSet::new();
    for (k, x) in ins.iter().enumerate() {
        let Some(t) = target(x) else { continue };
        // What rdi was set to last, in the few instructions that make the arguments.
        let Some(set) = ins[k.saturating_sub(4)..k].iter().rev().find(|x| x.op_str.starts_with("rdi, ") || x.mnemonic == "call") else { continue };
        let Some(m) = rmatch(r"rdi, \[rsp \+ (0x[0-9a-f]+)\]$", &set.op_str).filter(|_| set.mnemonic == "lea") else { continue };
        let at = parse_int(&m[1]).unwrap_or(0);
        let missing = |x: &Ins| mov(x, r"byte ptr \[rsp \+ (0x[0-9a-f]+)\], 2$").is_some_and(|m| (at + 0x10..at + 0x20).contains(&parse_int(&m[1]).unwrap_or(0)));
        if ins.iter().any(missing) { out.insert(t); }
    }
    out
}

/// Where dm_sort_key(out, state, channel) writes the flag byte and the channel's id: its last block stores three
/// words and a byte into out and returns it, the word past the byte being the id, which it reads from the channel
/// (`lea r, [rdx + C]; ...; mov id, [r]`).
fn key_fields(ins: &[Ins]) -> Option<(i64, i64)> {
    let end = ins.iter().rposition(|x| x.mnemonic == "ret")?;
    let back = ins[..end].iter().rposition(|x| mov(x, r"rax, r\w+$").is_some())?;
    let out = ins[back].op_str[5..].to_string();
    let block = &ins[back.saturating_sub(8)..back];
    let (mut words, mut bytes) = (Vec::new(), Vec::new());
    for x in block {
        if let Some(m) = mov(x, &format!(r"qword ptr \[{out}{OFF}\], (r\w+)$")) { words.push((offset(m.get(1)), m[2].to_string())); }
        if let Some(m) = mov(x, &format!(r"byte ptr \[{out}{OFF}\], \w+$")) { bytes.push(offset(m.get(1))); }
    }
    words.sort();
    let ([a, b, (id, reg)], [flag]) = (&words[..], &bytes[..]) else { return None };
    if a.0 != 0 || b.0 != 8 || !(*flag > 8 && flag < id) { return None; }
    let channel = ins.iter().take(24).find_map(|x| rmatch(r"(r\w+), \[rdx \+ 0x[0-9a-f]+\]$", &x.op_str).filter(|_| x.mnemonic == "lea").map(|m| m[1].to_string()))?;
    ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("{reg}, qword ptr [{channel}]")).then_some((*flag, *id))
}

/// `mov rax, [rsp + kept]; ...; cmp rax, [state + version]; jne rebuild`, with the call at that place, `rebuild(order,
/// state)`: (kept, version, the function called).
fn stale(ins: &[Ins]) -> Vec<(i64, i64, u64)> {
    let mut out = Vec::new();
    for k in 0..ins.len().saturating_sub(3) {
        let Some(kept) = mov(&ins[k], r"(r\w+), qword ptr \[rsp \+ (0x[0-9a-f]+)\]$") else { continue };
        let Some(c) = (k + 1..k + 3).find(|&c| ins[c].mnemonic == "cmp" && ins[c + 1].mnemonic == "jne") else { continue };
        let Some(m) = rmatch(&format!(r"{}, qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &kept[1]), &ins[c].op_str) else { continue };
        let to = parse_int(&ins[c + 1].op_str).map(|v| v as u64);
        let Some(p) = ins.iter().position(|x| Some(x.address) == to) else { continue };
        let Some(call) = ins[p..ins.len().min(p + 3)].iter().find_map(target) else { continue };
        out.push((parse_int(&kept[2]).unwrap_or(0), parse_int(&m[2]).unwrap_or(0), call));
    }
    out
}

/// Where `ins` (the rebuild) keeps the state's version: `mov byte ptr [r + N + 8], 1; ...; mov rax, [r2 + version];
/// mov [r + N], rax`.
fn marks(ins: &[Ins], version: i64) -> Option<i64> {
    ins.windows(4).find_map(|w| {
        let there = mov(&w[0], r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 1$")?;
        mov(&w[2], &format!(r"rax, qword ptr \[r\w+ \+ {version:#x}\]$"))?;
        let kept = mov(&w[3], &format!(r"qword ptr \[{} \+ (0x[0-9a-f]+)\], rax$", &there[1]))?;
        let at = parse_int(&kept[1])?;
        (parse_int(&there[2])? == at + 8).then_some(at)
    })
}

/// Where in the state the stack word at `place` was moved from: `lea rdi, [rsp + block]; mov edx, size; mov rsi,
/// from; call memcpy`, `from` being the state's slot read again, or a `lea` from it.
fn moved_from(ins: &[Ins], place: i64) -> R<i64> {
    // The slot(s) that keep the second argument, the state.
    let state: BTreeSet<String> = ins.iter().take_while(|x| x.mnemonic != "call").filter_map(|x| mov(x, r"qword ptr \[(rsp(?: \+ (?:0x[0-9a-f]+|\d))?)\], rsi$").map(|m| m[1].to_string())).collect();
    let mut hits = BTreeSet::new();
    for k in 0..ins.len() {
        let Some(block) = rmatch(r"rdi, \[rsp \+ (0x[0-9a-f]+)\]$", &ins[k].op_str).filter(|_| ins[k].mnemonic == "lea").and_then(|m| parse_int(&m[1])) else { continue };
        let next = &ins[k + 1..ins.len().min(k + 6)];
        let next = &next[..next.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
        let size = next.iter().find_map(|x| mov(x, r"edx, (0x[0-9a-f]+)$").and_then(|m| parse_int(&m[1])));
        let from = next.iter().find_map(|x| mov(x, r"rsi, (r\w+)$").map(|m| m[1].to_string()));
        let (Some(size), Some(from)) = (size, from) else { continue };
        if !(block..block + size - 8).contains(&place) { continue; }
        // What `from` last was: the state, or a place in it.
        let Some(set) = ins[..k].iter().rposition(|x| x.op_str.split(',').next() == Some(from.as_str()) && (x.mnemonic == "mov" || x.mnemonic == "lea")) else { continue };
        let is_state = |x: &Ins, reg: &str| mov(x, &format!(r"{reg}, qword ptr \[(rsp(?: \+ (?:0x[0-9a-f]+|\d))?)\]$")).is_some_and(|m| state.contains(&m[1]));
        if is_state(&ins[set], &from) { hits.insert(place - block); continue; }
        let Some(m) = rmatch(&format!(r"{from}, \[(r\w+) \+ (0x[0-9a-f]+)\]$"), &ins[set].op_str).filter(|_| ins[set].mnemonic == "lea") else { continue };
        if set > 0 && is_state(&ins[set - 1], &m[1]) { hits.insert(parse_int(&m[2]).unwrap_or(0) + place - block); }
    }
    one(hits, "dm_order_at (the part of the state dm_event_handler moves to its stack)")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn the_helpers_key_is_the_one_it_marks_missing() {
        let f = ["lea rdi, [rsp + 0x60]", "call 0x100", "jmp 0x4", "mov byte ptr [rsp + 0x70], 2", "lea rdi, [rsp + 0x200]", "call 0x300"];
        assert_eq!(keys_made(&code(&f)), BTreeSet::from([0x100]));
        let args = ["lea rdi, [rsp + 0x60]", "mov rsi, qword ptr [rsp + 0x18]", "mov rdx, rax", "call 0x100", "mov byte ptr [rsp + 0x70], 2"];
        assert_eq!(keys_made(&code(&args)), BTreeSet::from([0x100]), "the other arguments come after it");
        let mut other = args;
        other[1] = "mov rdi, rbx";
        assert_eq!(keys_made(&code(&other)), BTreeSet::new(), "another place");
    }

    const KEY: [&str; 9] = ["mov rbx, rdi", "lea r15, [rdx + 0x58]", "mov r15, qword ptr [r15]", "mov byte ptr [rbx + 0x10], r12b", "mov qword ptr [rbx], rbp",
                            "mov qword ptr [rbx + 8], rdx", "mov qword ptr [rbx + 0x18], r15", "mov rax, rbx", "ret"];

    #[test]
    fn a_key_holds_a_flag_and_the_channels_id() {
        assert_eq!(key_fields(&code(&KEY)), Some((0x10, 0x18)));
        for (i, other) in [(1, "lea r15, [rsi + 0x58]"), (2, "mov r14, qword ptr [r15]"), (3, "mov byte ptr [rcx + 0x10], r12b"), (6, "mov qword ptr [rbx + 0x18], r14"),
                           (5, "mov qword ptr [rbx + 0x20], rdx")] {
            let mut f = KEY;
            f[i] = other;
            assert_eq!(key_fields(&code(&f)), None, "{other}");
        }
    }

    #[test]
    fn a_stale_order_is_rebuilt() {
        let f = ["mov rax, qword ptr [rsp + 0x6a8]", "mov rsi, qword ptr [rsp]", "cmp rax, qword ptr [rsi + 0x5420]", "jne 0x5", "ret", "mov rdi, r15", "call 0x100"];
        assert_eq!(stale(&code(&f)), [(0x6a8, 0x5420, 0x100)]);
        let mut other = f;
        other[3] = "je 0x5";
        assert_eq!(stale(&code(&other)), []);
        let r = ["mov byte ptr [rcx + 0x98], 1", "mov rax, qword ptr [rsp + 0xc0]", "mov rax, qword ptr [rax + 0x5420]", "mov qword ptr [rcx + 0x90], rax"];
        assert_eq!(marks(&code(&r), 0x5420), Some(0x90));
        assert_eq!(marks(&code(&r), 0x5428), None, "another version");
        let mut apart = r;
        apart[0] = "mov byte ptr [rcx + 0xa0], 1";
        assert_eq!(marks(&code(&apart), 0x5420), None);
    }

    /// Both builds' ways of moving the state's part: from its start, and from a place in it.
    #[test]
    fn the_orders_place_counts_where_the_block_came_from() {
        let whole = ["mov qword ptr [rsp], rsi", "mov r14, qword ptr [rsp]", "lea rdi, [rsp + 0x538]", "mov edx, 0x300", "mov rsi, r14", "call rbx"];
        assert_eq!(moved_from(&code(&whole), 0x618), Ok(0xe0));
        assert!(moved_from(&code(&whole), 0x838).is_err(), "not in the block");
        let part = ["mov qword ptr [rsp + 8], rsi", "mov rax, qword ptr [rsp + 8]", "lea r14, [rax + 0x5ea8]", "lea rdi, [rsp + 0x510]", "mov edx, 0x2e8", "mov rsi, r14", "call rbx"];
        assert_eq!(moved_from(&code(&part), 0x538), Ok(0x5ed0));
        let mut other = part;
        other[1] = "mov rax, qword ptr [rsp + 0x18]";     // not the state
        assert!(moved_from(&code(&other), 0x538).is_err());
    }
}
