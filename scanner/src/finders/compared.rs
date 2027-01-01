//! Functions of parts that stay off on a build nobody compared (runtime/core/compared_builds.h): opened spoilers,
//! clicks on channels, the badges' counts and a forum's defaults. Only cinder-scan looks for them on Linux (LINUX_RUST_ONLY). Each is the
//! Windows function of the same name (phxpatch.py), in the SysV ABI.
//!
//!   spoiler_is_open             is_open(set (rdi), &key (rsi)) -> bool, key = {u64 message, u16 index}
//!   channel_list_click          click(window, app, &row, &event): the row has the channel's id at +0x20
//!   pending_friends_row         count(store) -> u32, the incoming friend requests
//!   pending_home_total          count(store) -> u32, those and the message requests
//!   message_requests_count      count(store) -> (requests, spam) in rax:rdx
//!   message_requests_badge_ret  where that returns to for the badge of the Message Requests row
//!   forum_default_layout        layout(store, channel) -> u8, 1 list or 2 gallery
//!   forum_default_sort          sort(store, channel) -> bool, by date posted
//!
//! Chains. Spoilers: a hash set's lookup that compares a u64 and then a u16 -> the one whose callers build such a key
//! -> one of them is the question that the message text (chat-timeline-view's text.rs) asks.
//! Clicks: the channel row ("ch-chat-ix" and "ch-inv-ix") -> what boxes its 0x30 bytes of captures with the id at
//! +0x20 -> the closure's vtable -> its call, which only puts the arguments in order -> the click.
//! Counts: "dm-friends-link" -> the sum of two counts, capped, that it calls -> the function adding the same two and a
//! third, which "dm-message-requests-link" calls as well.
//! Forums: `cmp word ptr [channel + T], 0x10` (a media channel) -> the layout's getter -> its one caller that makes
//! three calls, one of them of the sort order's getter.
use super::util::{hex, one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "spoiler_is_open" => spoiler_is_open(s),
        "channel_list_click" => channel_list_click(s),
        "forum_default_layout" => Ok(forum_defaults(s)?.0),
        "forum_default_sort" => Ok(forum_defaults(s)?.1),
        _ => {
            let c = counts(s)?;
            Ok(match name {
                "pending_friends_row" => c.row,
                "pending_home_total" => c.total,
                "message_requests_count" => c.requests,
                "message_requests_badge_ret" => c.badge_ret,
                _ => return Err(Miss::Error(format!("compared has no {name}"))),
            })
        }
    }
}

// ---- opened spoilers

/// `cmp rdi, [entry - 0x10]; jne +9; mov cl, 1; cmp r8w, [entry - 8]`, which ui/spoilers.cpp checks at +0x7c too.
const LOOKUP: &str = r"\x49\x3b\x7b\xf0\x75\x09\xb1\x01\x66\x45\x3b\x43\xf8";
const LOOKUP_AT: u64 = 0x7c;

fn spoiler_is_open(s: &Scan) -> R<u64> {
    let found = s.lx_scan(LOOKUP, Some(0x100), None).into_iter().filter(|(f, at)| at.as_slice() == [f + LOOKUP_AT]).map(|e| e.0);
    let f = one(found, "spoiler_is_open (a set's lookup of a message's id and a number)")?;
    let (mut keys, mut asked) = (0, BTreeSet::new());
    for site in s.lx_callers(f) {
        let Some((b, _)) = s.lx_fn(site) else { continue };
        let ins = s.lx_body(b, None)?;
        let Some(k) = ins.iter().position(|x| x.address == site) else { continue };
        if !builds_key(&ins[..k]) { miss!("spoiler_is_open {f:#x}: the call at {site:#x} builds another key") }
        keys += 1;
        if asks_all_first(&ins) { asked.insert(b); }
    }
    if keys != 5 { miss!("spoiler_is_open {f:#x}: {keys} callers, not the 5 that ask for spoilers") }
    let ask = one(asked, "spoiler_is_open: the message text's question")?;
    let text = s.crate_location_funcs("discord-desktop-chat-timeline-view", "text.rs");
    if !s.lx_callers(ask).into_iter().filter_map(|c| s.lx_fn(c)).any(|g| text.contains(&g.0)) {
        miss!("spoiler_is_open: the message text does not ask {ask:#x}");
    }
    Ok(f)
}

/// Right before the call: `mov qword ptr [K], id; mov word ptr [K + 8], index`, with K as the second argument.
fn builds_key(before: &[Ins]) -> bool {
    let run = &before[before.len().saturating_sub(7)..];
    run.windows(2).enumerate().any(|(i, w)| {
        let Some(k) = rmatch(r"qword ptr \[(r\w+)\], r\w+$", &w[0].op_str).filter(|_| w[0].mnemonic == "mov").map(|m| m[1].to_string()) else { return false };
        w[1].mnemonic == "mov" && rmatch(r"word ptr \[(r\w+) \+ 8\], \w+$", &w[1].op_str).is_some_and(|m| m[1] == k)
            && (k == "rsi" || run[i + 2..].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rsi, {k}")))
    })
}

/// The question starts with "all spoilers are open": `mov al, 1; cmp byte ptr [view + N], 0; jne`, the view in rdi.
fn asks_all_first(ins: &[Ins]) -> bool {
    ins.len() > 3 && ins[0].mnemonic == "mov" && ins[0].op_str == "al, 1" && ins[1].mnemonic == "cmp"
        && rmatch(r"byte ptr \[rdi \+ 0x[0-9a-f]+\], 0$", &ins[1].op_str).is_some() && ins[2].mnemonic == "jne"
}

// ---- clicks on a channel

/// The event's kind at +0x2e, 2 for a click that isn't the mouse's, else its count at +8: read so by a listener.
const EVENT: &str = r"\x80[\x78-\x7f]\x2e\x02\x74\x04\x48\x8b[\x40-\x7f]\x08";
const ROW: u64 = 0x30;

fn channel_list_click(s: &Scan) -> R<u64> {
    let invite = s.string_funcs("ch-inv-ix");
    let row = one(s.string_funcs("ch-chat-ix").into_iter().filter(|f| invite.contains(f)), "channel_list_click: the channel's row")?;
    let ins = s.lx_body(row, None)?;
    let mut boxes = BTreeSet::new();
    for (k, x) in ins.iter().enumerate() {
        let Some(to) = (x.mnemonic == "call").then(|| parse_int(&x.op_str)).flatten() else { continue };
        if ins[k.saturating_sub(14)..k].iter().any(|y| y.mnemonic == "mov" && rmatch(r"qword ptr \[rdx \+ 0x20\], r\w+$", &y.op_str).is_some()) { boxes.insert(to as u64); }
    }
    let mut clicks = BTreeSet::new();
    for f in boxes {
        let Ok(body) = s.lx_body(f, Some(0x200)) else { continue };
        for vt in body.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
            let [size, align, call_mut, call] = [1, 2, 4, 5].map(|n| s.qword(vt + 8 * n));
            if size != ROW || align != 8 || call_mut != call || !s.lx_fn(call).is_some_and(|g| g.0 == call) { continue; }
            clicks.extend(reorders(&s.lx_body(call, None)?));
        }
    }
    let click = one(clicks, "channel_list_click: the click of the channel's row")?;
    if s.lx_fn(click).is_none_or(|f| f.0 != click) { miss!("channel_list_click: {click:#x} is no function") }
    if s.lx_scan(EVENT, None, None).is_empty() { miss!("channel_list_click: no click event is read as Cinder reads it") }
    Ok(click)
}

/// Where a closure's call (row, event, window, app) goes as (window, app, row, event).
fn reorders(ins: &[Ins]) -> Option<u64> {
    const ORDER: [&str; 6] = ["rax, rsi", "r8, rdi", "rdi, rdx", "rsi, rcx", "rdx, r8", "rcx, rax"];
    let same = ins.len() == 7 && ins[6].mnemonic == "jmp" && ins.iter().zip(ORDER).all(|(x, o)| x.mnemonic == "mov" && x.op_str == o);
    same.then(|| parse_int(&ins[6].op_str)).flatten().map(|t| t as u64)
}

// ---- the badges' counts

struct Counts { row: u64, total: u64, requests: u64, badge_ret: u64 }

fn counts(s: &Scan) -> R<Arc<Counts>> {
    s.memo("_lx_pending_counts", || {
        let small = |f: u64| s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x80).and_then(|(b, e)| s.disasm(b, e).ok());
        let mut rows = BTreeSet::new();
        for f in s.string_funcs("dm-friends-link") {
            for g in s.lx_direct(&s.lx_body(f, None)?) {
                if let Some([a, b]) = small(g).filter(|i| sums(i)).map(|i| s.lx_direct(&i)).as_deref() { rows.insert((g, *a, *b)); }
            }
        }
        let (row, a, b) = one(rows, "pending_friends_row (the sum of two counts that the Friends row calls)")?;
        let mut pages = Vec::new();
        for f in s.string_funcs("dm-message-requests-link") { pages.push(s.lx_body(f, None)?); }
        let asked: BTreeSet<u64> = pages.iter().flat_map(|i| s.lx_direct(i)).collect();
        let mut totals = BTreeSet::new();
        for f in s.lx_callers(a).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0) {
            let Some(ins) = small(f).filter(|i| sums(i)) else { continue };
            let [x, y, requests] = s.lx_direct(&ins)[..] else { continue };
            if (x, y) == (a, b) && asked.contains(&requests) && adds_low_half(&ins, requests) { totals.insert((f, requests)); }
        }
        let (total, requests) = one(totals, "pending_home_total (the same sum and the message requests)")?;
        let rets: BTreeSet<u64> = pages.iter().flat_map(|i| i.iter().enumerate().filter(|(k, x)| {
            x.mnemonic == "call" && x.op_str == hex(requests) && keeps_only_rax(&i[k + 1..])
        }).map(|(_, x)| x.address + x.size as u64)).collect();
        let badge_ret = one(rets, "message_requests_badge_ret (the row's call for its badge)")?;
        Ok(Counts { row, total, requests, badge_ret })
    })
}

/// Two counts off the stack added and capped to u32: `add r, qword ptr [rsp + N]; mov r, 0xffffffff; .. cmovae`.
fn sums(ins: &[Ins]) -> bool {
    let at = |from: usize, f: &dyn Fn(&Ins) -> bool| ins[from..].iter().position(f).map(|k| from + k + 1);
    at(0, &|x| x.mnemonic == "add" && rmatch(r"r\w+, qword ptr \[rsp \+ 0x[0-9a-f]+\]$", &x.op_str).is_some())
        .and_then(|k| at(k, &|x| x.mnemonic == "mov" && x.op_str.ends_with(", 0xffffffff")))
        .and_then(|k| at(k, &|x| x.mnemonic == "cmovae")).is_some()
}

/// After the call of `requests`: its low half is added, and capped.
fn adds_low_half(ins: &[Ins], requests: u64) -> bool {
    let Some(k) = ins.iter().position(|x| x.mnemonic == "call" && x.op_str == hex(requests)) else { return false };
    let after = &ins[k + 1..];
    after.first().is_some_and(|x| x.mnemonic == "add" && rmatch(r"eax, (e\w+|r\d+d)$", &x.op_str).is_some())
        && after.iter().any(|x| x.mnemonic.starts_with("cmov") && x.op_str.starts_with("eax, "))
}

/// Whether the code after a call stores rax and never looks at rdx, up to the next call.
fn keeps_only_rax(after: &[Ins]) -> bool {
    let mut kept = false;
    for x in after.iter().take(12) {
        if x.mnemonic == "call" { return kept; }
        if super::util::tre(r"\b(rdx|edx|dx|dl|dh)\b").is_match(&x.op_str) { return false; }
        kept |= x.mnemonic == "mov" && x.op_str.ends_with(", rax");
    }
    false
}

// ---- a forum's defaults

fn forum_defaults(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_forum_defaults", || {
        let small = |f: u64| s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x140).and_then(|(b, e)| s.disasm(b, e).ok()).unwrap_or_default();
        let mut pairs = BTreeSet::new();
        for layout in s.lx_scan(r"\x66\x41?\x83[\xb8-\xbf].{4}\x10", Some(0x140), None).into_keys().filter(|&f| is_layout(&small(f))) {
            for view in s.lx_callers(layout).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0) {
                let ins = small(view);
                let to = ins.iter().position(|x| x.mnemonic == "ret").unwrap_or(0);   // what cleans up comes after it
                let calls = s.lx_direct(&ins[..to]);
                if calls.len() != 3 { continue; }
                let sorts: BTreeSet<u64> = calls.into_iter().filter(|&c| c != layout && is_sort(&small(c))).collect();
                if sorts.len() == 1 { pairs.extend(sorts.into_iter().map(|c| (layout, c))); }
            }
        }
        one(pairs, "forum_default_layout and forum_default_sort (asked one after the other)")
    })
}

/// 2 for a media channel, and for one with the flag 0x400000.
fn is_layout(ins: &[Ins]) -> bool {
    has(ins, "cmp", r"word ptr \[.*\], 0x10$") && has(ins, "test", r"(dword ptr \[.*\], 0x400000|byte ptr \[.*\], 0x40)$") && has(ins, "mov", "al, 2$")
}

/// 1 with the same flag, else an Option<bool>'s value.
fn is_sort(ins: &[Ins]) -> bool {
    has(ins, "test", r"byte ptr \[.*\], 0x40$") && has(ins, "cmp", r"byte ptr \[.*\], 1$") && has(ins, "and", r"al, byte ptr \[.*\]$")
}

fn has(ins: &[Ins], mnemonic: &str, ops: &str) -> bool { ins.iter().any(|x| x.mnemonic == mnemonic && rmatch(ops, &x.op_str).is_some()) }

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: 0x1000 + 7 * i as u64, size: 7, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    fn with(lines: &[&str], at: usize, line: &str) -> Vec<Ins> {
        let mut l = lines.to_vec();
        l[at] = line;
        code(&l)
    }

    // All of these are 2.0.102204's.
    const KEY: &[&str] = &["lea rcx, [rsp + 8]", "mov qword ptr [rcx], rdx", "mov word ptr [rcx + 8], si", "mov rdi, rax", "mov rsi, rcx"];
    const ASK: &[&str] = &["mov al, 1", "cmp byte ptr [rdi + 0xe2c], 0", "jne 0x1100", "sub rsp, 0x18"];
    const CALL: &[&str] = &["mov rax, rsi", "mov r8, rdi", "mov rdi, rdx", "mov rsi, rcx", "mov rdx, r8", "mov rcx, rax", "jmp 0x5000"];
    const TOTAL: &[&str] = &["call 0x2000", "lea rdi, [rsp + 0x48]", "mov rsi, rbx", "call 0x3000", "mov r14, qword ptr [rsp + 0x10]",
        "add r14, qword ptr [rsp + 0x50]", "mov eax, 0xffffffff", "cmp r14, rax", "cmovae r14, rax", "mov rdi, rbx", "call 0x4000",
        "add eax, r14d", "mov ecx, 0xffffffff", "cmovb eax, ecx", "ret"];

    #[test]
    fn a_spoilers_key_is_a_message_and_a_number() {
        assert!(builds_key(&code(KEY)));
        assert!(builds_key(&code(&["lea rsi, [rsp + 8]", "mov qword ptr [rsi], r14", "mov word ptr [rsi + 8], bx"])));
        assert!(!builds_key(&with(KEY, 2, "mov dword ptr [rcx + 8], esi")));   // a wider number
        assert!(!builds_key(&with(KEY, 2, "mov word ptr [rdx + 8], si")));     // of another key
        assert!(!builds_key(&with(KEY, 4, "mov rsi, rax")));                   // another one is asked for
        assert!(asks_all_first(&code(ASK)));
        assert!(!asks_all_first(&with(ASK, 0, "xor eax, eax")));
    }

    #[test]
    fn a_click_gets_the_window_first() {
        assert_eq!(reorders(&code(CALL)), Some(0x5000));
        assert_eq!(reorders(&with(CALL, 2, "mov rdi, rcx")), None);
        assert_eq!(reorders(&with(CALL, 6, "ret")), None);
        assert_eq!(reorders(&code(&CALL[1..])), None);
    }

    #[test]
    fn the_total_is_the_sum_and_the_low_half_of_the_requests() {
        assert!(sums(&code(TOTAL)) && adds_low_half(&code(TOTAL), 0x4000));
        assert!(!sums(&with(TOTAL, 8, "cmovb r14, rax")));                      // not capped
        assert!(!sums(&with(TOTAL, 5, "add r14, rax")));                        // not the two counts
        assert!(!adds_low_half(&code(TOTAL), 0x3000));
        assert!(!adds_low_half(&with(TOTAL, 11, "add rax, rdx"), 0x4000));      // the spam as well
        assert!(!adds_low_half(&with(TOTAL, 13, "nop"), 0x4000));
    }

    #[test]
    fn a_forums_getters_are_told_apart() {
        let layout = ["cmp word ptr [rax + 0xbc], 0x10", "jne 0x1100", "mov al, 2", "ret", "test dword ptr [rax + 0x88], 0x400000"];
        let sort = ["mov al, 1", "test byte ptr [rcx + 0x8a], 0x40", "jne 0x1100", "cmp byte ptr [rcx + 0x69], 1", "sete al", "and al, byte ptr [rcx + 0x68]"];
        assert!(is_layout(&code(&layout)) && !is_sort(&code(&layout)));
        assert!(is_sort(&code(&sort)) && !is_layout(&code(&sort)));
        assert!(!is_layout(&with(&layout, 0, "cmp word ptr [rax + 0xbc], 0xf")));    // another kind of channel
        assert!(!is_sort(&with(&sort, 5, "mov al, byte ptr [rcx + 0x68]")));         // not an option's value
    }

    #[test]
    fn the_badge_keeps_the_requests_alone() {
        let badge = ["mov qword ptr [rsp + 0x50], rax", "lea rdi, [rsp + 0x270]", "call 0x6000"];
        assert!(keeps_only_rax(&code(&badge)));
        assert!(!keeps_only_rax(&with(&badge, 1, "add rax, rdx")));             // whether the row shows
        assert!(!keeps_only_rax(&with(&badge, 0, "nop")));
    }
}
