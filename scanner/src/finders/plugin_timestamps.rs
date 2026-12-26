//! DontRoundMyTimestamps: libdiscord's port of moment's relativeTime (crates/intl/src/relative.rs), the
//! function that picks a unit and a count: bucket(&mut out, seconds: f64, short: bool) -> &mut out.
//!
//! The plugin does the same with floor for round, so everything it writes and compares has to be the same:
//! the thresholds and divisors (all of them constants the code reads), and out as {unit, has a count, count}.
use super::plugins::kept;
use super::util::{one, rip_target, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

const FILE: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/intl/src/relative.rs";

/// What seconds, minutes, hours, days, months and years are made with, in that order.
const STEPS: [(&str, f64); 6] = [("divsd", 60.0), ("divsd", 3600.0), ("divsd", 86400.0), ("mulsd", 4800.0), ("divsd", 146097.0), ("divsd", 12.0)];
/// moment's thresholds: 45 s, 45 min, 22 h, 26 d, 11 months; 44 s for "a few seconds", or -1 and 60 s for the short form.
const LIMITS: [f64; 8] = [-1.0, 1.0, 11.0, 22.0, 26.0, 44.0, 45.0, 60.0];

pub fn bucket(s: &Scan) -> R<u64> {
    let callees: BTreeSet<u64> = s.location_funcs_any(FILE).into_iter()
        .map(|f| s.lx_body(f, None).map(|ins| s.lx_direct(&ins))).collect::<R<Vec<_>>>()?.concat().into_iter().collect();
    let mut hits = Vec::new();
    for f in callees {
        let Some((b, e)) = s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x600) else { continue };
        if is_bucket(&s.disasm(b, e)?, |at| f64::from_bits(s.qword(at))) { hits.push(f); }
    }
    one(hits, "relative_time_bucket")
}

fn is_bucket(ins: &[Ins], constant: impl Fn(u64) -> f64) -> bool {
    let read = |x: &Ins| x.op_str.contains("[rip ").then(|| rip_target(x)).flatten().map(&constant);
    let steps: Vec<(&str, f64)> = ins.iter().filter(|x| x.mnemonic != "movsd").filter_map(|x| Some((x.mnemonic.as_str(), read(x)?)))
        .filter(|x| matches!(x.0, "divsd" | "mulsd")).collect();
    let mut limits: Vec<f64> = ins.iter().filter(|x| x.mnemonic == "movsd").filter_map(read).collect();
    limits.sort_by(f64::total_cmp);
    limits.dedup();
    let Some(out) = kept(ins, "rdi") else { return false };
    let (unit, has, count) = (format!("qword ptr [{out}], "), format!("qword ptr [{out} + 8], "), format!("qword ptr [{out} + 0x10], xmm"));
    let stores = |to: &str, m: &str| ins.iter().filter(|x| x.mnemonic == m && x.op_str.starts_with(to)).count();
    let units = (0..=5).all(|u| u == 1 || ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("{unit}{u}")));
    steps == STEPS && limits == LIMITS
        && units && stores(&has, "mov") >= 2 && stores(&count, "movsd") >= 2
        && ins.iter().any(|x| x.mnemonic == "test" && matches!(x.op_str.as_str(), "esi, esi" | "sil, sil"))
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rax, {out}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    /// The constants at 0, 8, 16, ... for `[rip + n]` operands (the instructions are 1 byte each).
    const AT: [f64; 13] = [60.0, 45.0, -1.0, 44.0, 3600.0, 86400.0, 4800.0, 146097.0, 12.0, 1.0, 22.0, 26.0, 11.0];

    fn text() -> Vec<String> {
        let mut out: Vec<String> = vec!["mov rbx, rdi".into(), "test esi, esi".into()];
        let mut add = |m: &str, k: usize| { let at = out.len() as u64; out.push(format!("{m} xmm0, qword ptr [rip + {:#x}]", 0x1000 + 8 * k as u64 - at - 1)); };
        for k in [0, 1, 2, 3] { add("movsd", k); }
        for (m, k) in [("divsd", 0), ("divsd", 4), ("divsd", 5), ("mulsd", 6), ("divsd", 7), ("divsd", 8)] { add(m, k); }
        for k in [9, 10, 11, 12] { add("movsd", k); }
        for u in [0, 1, 2, 3, 4, 5] { out.push(format!("mov qword ptr [rbx], {u}")); }
        for l in ["mov qword ptr [rbx + 8], 0", "mov qword ptr [rbx + 8], 1", "movsd qword ptr [rbx + 0x10], xmm3", "movsd qword ptr [rbx + 0x10], xmm1", "mov rax, rbx"] { out.push(l.into()); }
        out
    }

    #[test]
    fn moments_thresholds_and_the_out_struct() {
        let t = text();
        let lines: Vec<&str> = t.iter().map(String::as_str).collect();
        let ok = |c: &[Ins]| is_bucket(c, |at| AT[((at - 0x1000) / 8) as usize]);
        each_change_refused(&lines, &[
            (0, "mov rbx, rsi"), (1, "test edx, edx"),
            (6, "mulsd xmm0, qword ptr [rip + 0xff9]"),    // times 60
            (20, "mov qword ptr [rbx], 6"),
            (22, "mov qword ptr [rbx + 0x18], 0"), (24, "movsd qword ptr [rbx + 0x20], xmm3"),
            (26, "mov rax, r14"),
        ], ok);
        for k in 0..AT.len() {
            let mut at = AT;
            at[k] += 1.0;
            assert!(!is_bucket(&code(&lines), |a| at[((a - 0x1000) / 8) as usize]), "constant {k} changed");
        }
    }
}
