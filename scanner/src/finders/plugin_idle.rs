//! CustomIdle: the future that waits for you to go idle (libdiscord's client, ops/presence.rs).
//!
//!   - idle_timer_poll: its poll(self, cx), the plugin's hook.
//!   - field idle_timer_ms: where it holds the idle timeout in milliseconds, which the plugin replaces
//!     before each poll. Phoenix gives it 10 minutes, or 10 seconds under one condition of its own.
//!
//! The spawn boxes the future: it builds it on its stack, copies it, and hands over the box with the
//! future's vtable {drop, size, align, poll}. The field is the one filled from those two constants, there
//! or by every caller, and it has to be the one whose value the poll compares the idle time with.
use super::plugins::kept;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const FILE: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/client/src/ops/presence.rs";
const TEN_MINUTES: &str = "0x927c0";
const TEN_SECONDS: &str = "0x2710";

pub fn poll(s: &Scan) -> R<u64> { Ok(find(s)?.0) }
pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("idle_timer_ms".into(), find(s)?.1)]) }

fn find(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("plugins: idle timer", || {
        let funcs = s.location_funcs_any(FILE);
        let mut hits = BTreeSet::new();
        for &f in &funcs {
            let ins = s.lx_body(f, None)?;
            for table in ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target).filter(|t| t % 8 == 0) {
                let (size, align, poll) = (s.qword(table + 8), s.qword(table + 16), s.qword(table + 24));
                if align != 8 || !(0x40..0x1000).contains(&size) || !funcs.contains(&poll) || poll == f { continue; }
                for (off, reg, at) in stored(&ins, size) {
                    let from_constants = if reg == "rsi" {
                        let sites = s.lx_callers(f);
                        !sites.is_empty() && sites.iter().map(|&c| {
                            let (b, _) = s.func_of(c)?;
                            Ok(is_timeout(&s.disasm(b, c)?, "rsi"))
                        }).collect::<R<Vec<bool>>>()?.into_iter().all(|x| x)
                    } else { is_timeout(&ins[..at], &reg) };
                    if from_constants { hits.insert((f, table, poll, off)); }
                }
            }
        }
        let (f, table, poll, off) = one(hits, "idle_timer_poll: the timer's spawn")?;
        if s.refs(table).into_iter().any(|r| s.lx_fn(r).map(|x| x.0) != Some(f)) { miss!("idle_timer_poll: {table:#x} is used outside its spawn {f:#x}"); }
        if !compares(&s.lx_body(poll, None)?, off) { miss!("idle_timer_ms: {poll:#x} does not compare the idle time with +{off:#x}"); }
        Ok((poll, off))
    })
}

/// What the function stores into the future of that size it builds on its stack: (offset, register, line).
fn stored(ins: &[Ins], size: u64) -> Vec<(i64, String, usize)> {
    let copy = ins.windows(4).find_map(|w| {
        if !w.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("edx, {size:#x}")) || w[3].mnemonic != "call" { return None; }
        w.iter().find_map(|x| rmatch(r"rsi, \[rsp \+ (0x[0-9a-f]+|\d+)\]$", &x.op_str).filter(|_| x.mnemonic == "lea").and_then(|m| parse_int(&m[1])))
    });
    let Some(base) = copy else { return Vec::new() };
    ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "mov").filter_map(|(i, x)| {
        let m = rmatch(r"qword ptr \[rsp \+ (0x[0-9a-f]+|\d+)\], (r\w+)$", &x.op_str)?;
        let off = parse_int(&m[1])? - base;
        (0..size as i64).contains(&off).then(|| (off, m[2].to_string(), i))
    }).collect()
}

/// Whether the register's last value there is 10 seconds or 10 minutes, picked by a cmov.
fn is_timeout(before: &[Ins], reg: &str) -> bool {
    let reg = before.iter().rev().take(3).filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(&format!(r"{reg}, (rbx|rbp|r1[2-5])$"), &x.op_str).map(|m| m[1].to_string())).unwrap_or(reg.to_string());
    let holds = |r: &str, v: &str| { let small = &super::plugins::names(r)[1]; before.iter().rposition(|x| x.mnemonic == "mov" && x.op_str == format!("{small}, {v}")) };
    let Some(first) = holds(&reg, TEN_SECONDS) else { return false };
    let mut picked = false;
    for x in &before[first + 1..] {
        let Some((to, from)) = x.op_str.split_once(", ") else { continue };
        if !super::plugins::names(&reg).iter().any(|n| n == to) || matches!(x.mnemonic.as_str(), "cmp" | "test") { continue; }
        if !x.mnemonic.starts_with("cmov") || holds(from, TEN_MINUTES).is_none() { return false; }
        picked = true;
    }
    picked
}

/// Whether the poll compares something with the field (kept in a register or put on the stack) and turns
/// the carry into a state: `cmp idle, timeout; adc state, 1`.
fn compares(ins: &[Ins], off: i64) -> bool {
    let Some(me) = kept(ins, "rdi") else { return false };
    let limits: BTreeSet<&str> = ins.windows(2).filter(|w| w[0].mnemonic == "cmp" && w[1].mnemonic == "adc" && rmatch(r"(\w+l|r\d+b), 1$", &w[1].op_str).is_some())
        .filter_map(|w| w[0].op_str.split_once(", ").map(|x| x.1)).collect();
    if limits.len() != 1 { return false; }
    let limit = limits.into_iter().next().unwrap();
    let loads = ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "mov")
        .filter_map(|(i, x)| x.op_str.strip_suffix(&format!(", qword ptr [{me} + {off:#x}]")).map(|r| (i, r)));
    loads.into_iter().any(|(i, r)| r == limit || ins[i + 1..ins.len().min(i + 8)].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("{limit}, {r}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    #[test]
    fn what_the_spawn_stores() {
        let ins = code(&["mov qword ptr [rsp + 0x18], 0x7530", "mov qword ptr [rsp + 0x30], rsi", "mov qword ptr [rsp + 0x200], rbx",
                         "lea rsi, [rsp + 0x10]", "mov edx, 0x118", "mov rdi, rax", "call 0x500"]);
        assert_eq!(stored(&ins, 0x118), [(0x20, "rsi".to_string(), 1)]);
        assert_eq!(stored(&ins, 0x128), []);
    }

    const PICK: [&str; 6] = ["mov esi, 0x2710", "mov ecx, 0x927c0", "cmove rsi, rcx", "cmp r14, rbx", "cmovae rsi, rcx", "xor edx, edx"];

    #[test]
    fn ten_seconds_or_ten_minutes() {
        each_change_refused(&PICK, &[
            (0, "mov esi, 0x2711"), (1, "mov ecx, 0x7530"), (2, "mov rsi, rcx"), (4, "cmovae rsi, rdx"), (5, "lea rsi, [rsp + 8]"),
        ], |c| is_timeout(c, "rsi"));
        assert!(!is_timeout(&code(&["mov esi, 0x2710"]), "rsi"));
        // kept in another register until the call
        assert!(is_timeout(&code(&["mov ebp, 0x2710", "mov ecx, 0x927c0", "cmove rbp, rcx", "mov rsi, rbp"]), "rsi"));
    }

    const POLL: [&str; 6] = ["mov rbx, rdi", "mov rdx, qword ptr [rbx + 0x20]", "mov qword ptr [rsp + 0x10], rdx", "call 0x500",
                             "cmp rcx, qword ptr [rsp + 0x10]", "adc r15b, 1"];

    #[test]
    fn the_poll_compares_the_idle_time_with_it() {
        each_change_refused(&POLL, &[
            (0, "mov rbx, rsi"), (1, "mov rdx, qword ptr [rbx + 0x28]"), (2, "mov qword ptr [rsp + 0x18], rdx"),
            (4, "cmp rcx, rax"), (5, "adc r15, 0"),
        ], |c| compares(c, 0x20));
        assert!(compares(&code(&["mov rbx, rdi", "mov r13, qword ptr [rbx + 0x30]", "cmp rdx, r13", "adc al, 1"]), 0x30));
    }
}
