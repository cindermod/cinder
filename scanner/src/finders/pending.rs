//! The counts of friend and message requests on Linux (runtime/plugins/noPendingCount): no Python finder there,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - pending_friends_row(store) -> eax: two store counts added, held to 32 bits, and nothing else. The Friends row
//!     ("dm-friends-link") calls it for its badge.
//!   - pending_home_total(store) -> eax: the same two counts and the low half of:
//!   - message_requests_count(store) -> (requests, spam) in rax and rdx.
//!   - message_requests_badge_ret: where the Message Requests row's ("dm-message-requests-link") call of it returns to.
//!     That row's code uses rax alone, for its badge; whether the row is there at all is asked elsewhere.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

struct Counts { friends: u64, total: u64, requests: u64, row_ret: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let c = find(s)?;
    Ok(match name {
        "pending_friends_row" => c.friends,
        "pending_home_total" => c.total,
        "message_requests_count" => c.requests,
        "message_requests_badge_ret" => c.row_ret,
        _ => return Err(Miss::Error(format!("pending has no {name}"))),
    })
}

fn target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

/// What a sum of two counts calls, in order: `count(out, store)` twice, `[out + 8]` of both added in 64 bits and held
/// to 0xffffffff, then what else it calls. None for any other code.
fn sum(ins: &[Ins]) -> Option<Vec<u64>> {
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").collect();
    if calls.len() < 2 { return None; }
    let text: Vec<String> = ins.iter().map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    let store = text[..calls[0]].iter().find_map(|t| rmatch(r"mov (r\w+), rdi$", t).map(|m| m[1].to_string()))?;
    let mut outs = Vec::new();
    for (n, &c) in calls[..2].iter().enumerate() {
        let from = if n == 0 { 0 } else { calls[0] + 1 };
        let given = &text[from..c];
        if !given.contains(&format!("mov rsi, {store}")) { return None; }
        outs.push(given.iter().find_map(|t| {
            if t == "mov rdi, rsp" { return Some(0); }
            rmatch(r"lea rdi, \[rsp \+ (0x[0-9a-f]+|\d)\]$", t).and_then(|m| parse_int(&m[1]))
        })?);
    }
    let after = &text[calls[1] + 1..];
    let word = |out: i64| { let at = out + 8; if at < 10 { format!("qword ptr [rsp + {at}]") } else { format!("qword ptr [rsp + {at:#x}]") } };
    let reg = after.iter().find_map(|t| rmatch(&format!(r"mov (r\w+), {}$", regex::escape(&word(outs[0]))), t).map(|m| m[1].to_string()))?;
    let max = after.iter().find_map(|t| rmatch(r"mov e(\w+), 0xffffffff$", t).map(|m| format!("r{}", &m[1])))?;
    if !after.contains(&format!("add {reg}, {}", word(outs[1]))) || !after.contains(&format!("cmp {reg}, {max}")) || !after.contains(&format!("cmovae {reg}, {max}")) { return None; }
    calls.iter().map(|&c| target(&ins[c])).collect()
}

/// Whether a sum adds the third call's low half: `call requests; add eax, r; mov r2, -1; cmovb eax, r2`.
fn adds_low_half(ins: &[Ins], requests: u64) -> bool {
    let Some(k) = ins.iter().position(|x| target(x) == Some(requests)) else { return false };
    let rest = &ins[k + 1..];
    rest.first().is_some_and(|x| x.mnemonic == "add" && rmatch(r"eax, (e\w+|r\d+d)$", &x.op_str).is_some())
        && rest.iter().take(4).any(|x| x.mnemonic == "cmovb" && x.op_str.starts_with("eax, "))
}

/// Whether the call at `ins[k]` keeps rax and nothing reads rdx before the next call changes it.
fn keeps_rax_only(ins: &[Ins], k: usize) -> bool {
    let rest = &ins[k + 1..];
    let next = rest.iter().position(|x| x.mnemonic == "call").unwrap_or(rest.len());
    rest.first().is_some_and(|x| x.mnemonic == "mov" && rmatch(r"qword ptr \[rsp \+ 0x[0-9a-f]+\], rax$", &x.op_str).is_some())
        && next < rest.len() && !rest[..next].iter().any(|x| x.mnemonic.starts_with('j') || rmatch(r".*\b(rdx|edx|dx|dl)\b", &x.op_str).is_some())
}

fn find(s: &Scan) -> R<Arc<Counts>> {
    s.memo("_lx_pending_counts", || {
        let small = |f: u64| -> R<Option<Vec<Ins>>> {
            match s.lx_fn(f) { Some((b, e)) if b == f && e - b <= 0x80 => Ok(Some(s.disasm(b, e)?)), _ => Ok(None) }
        };
        let callees = |text: &str| -> R<BTreeSet<u64>> {
            let mut out = BTreeSet::new();
            for f in s.string_funcs(text) { out.extend(s.lx_direct(&s.lx_body(f, None)?)); }
            Ok(out)
        };
        let mut rows = BTreeSet::new();
        for f in callees("dm-friends-link")? {
            let Some(ins) = small(f)? else { continue };
            if let Some([a, b]) = sum(&ins).as_deref() { if a != b { rows.insert((f, *a, *b)); } }
        }
        let (friends, a, b) = one(rows, "pending_friends_row (two counts, called by the Friends row)")?;

        let row = one(s.string_funcs("dm-message-requests-link"), "the Message Requests row")?;
        let row_ins = s.lx_body(row, None)?;
        let asked: BTreeSet<u64> = s.lx_direct(&row_ins).into_iter().collect();
        let mut homes = BTreeSet::new();
        for (f, _) in s.lx_callers(a).into_iter().filter_map(|c| s.lx_fn(c)) {
            let Some(ins) = small(f)? else { continue };
            if let Some([x, y, z]) = sum(&ins).as_deref() {
                if (*x, *y) == (a, b) && asked.contains(z) && adds_low_half(&ins, *z) { homes.insert((f, *z)); }
            }
        }
        let (total, requests) = one(homes, "pending_home_total (the two counts and the message requests)")?;
        let k = one((0..row_ins.len()).filter(|&k| target(&row_ins[k]) == Some(requests)), "message_requests_badge_ret")?;
        if !keeps_rax_only(&row_ins, k) { miss!("message_requests_badge_ret: the row does not take the requests alone"); }
        Ok(Counts { friends, total, requests, row_ret: row_ins[k + 1].address })
    })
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

    const ROW: [&str; 13] = ["mov rbx, rdi", "mov rdi, rsp", "mov rsi, rbx", "call 0x100", "lea rdi, [rsp + 0x40]", "mov rsi, rbx", "call 0x200",
                             "mov rax, qword ptr [rsp + 8]", "add rax, qword ptr [rsp + 0x48]", "mov ecx, 0xffffffff", "cmp rax, rcx", "cmovae rax, rcx", "ret"];

    #[test]
    fn a_sum_of_two_counts() {
        assert_eq!(sum(&code(&ROW)), Some(vec![0x100, 0x200]));
        for (i, other) in [(5, "mov rsi, rax"), (7, "mov rax, qword ptr [rsp + 0x10]"), (8, "add rax, qword ptr [rsp + 0x50]"), (9, "mov ecx, 0xffff"), (11, "cmovb rax, rcx")] {
            let mut f = ROW;
            f[i] = other;
            assert_eq!(sum(&code(&f)), None, "{other}");
        }
    }

    #[test]
    fn the_total_adds_the_requests_low_half() {
        let f = ["call 0x300", "add eax, r14d", "mov ecx, 0xffffffff", "cmovb eax, ecx"];
        assert!(adds_low_half(&code(&f), 0x300));
        assert!(!adds_low_half(&code(&["call 0x300", "add rax, rdx", "mov ecx, 0xffffffff", "cmovb eax, ecx"]), 0x300));
    }

    #[test]
    fn a_row_that_also_reads_the_spam_count_is_refused() {
        let f = ["call 0x300", "mov qword ptr [rsp + 0x50], rax", "lea rdi, [rsp + 0x270]", "call 0x400"];
        assert!(keeps_rax_only(&code(&f), 0));
        for (i, other) in [(1, "mov r12, rax"), (2, "add rax, rdx"), (2, "jne 0x9")] {
            let mut g = f;
            g[i] = other;
            assert!(!keeps_rax_only(&code(&g), 0), "{other}");
        }
    }
}
