//! The count on the app's icon on Linux (runtime/plugins/noSystemBadge): no Python finder there, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). The tray's pictures are in theme_media.rs.
//!
//!   - app_badge_sum(&Vec<(kind, count)>) -> (kind, count) in eax and edx: what all accounts' badges come to. Kind 2 is
//!     a count, 1 only a dot, 0 nothing. Only the function that sends the count to the desktop's launcher
//!     ("count-visible") calls it.
use super::util::*;
use crate::dis::Ins;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "app_badge_sum" { miss!("badge has no {name}"); }
    badge(s)
}

fn badge(s: &Scan) -> R<u64> {
    let from = one(s.string_funcs("count-visible"), "the launcher's badge (\"count-visible\")")?;
    let mut hits = std::collections::BTreeSet::new();
    for f in s.lx_direct(&s.lx_body(from, None)?) {
        let Some((b, e)) = s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x100) else { continue };
        if is_badge_sum(&s.disasm(b, e)?) && s.lx_callers(f).into_iter().all(|c| s.lx_fn(c).is_some_and(|g| g.0 == from)) { hits.insert(f); }
    }
    one(hits, "app_badge_sum (called for the launcher's badge alone)")
}

/// A loop over 8-byte pairs: a kind of 1 is remembered, others' counts are added and held to 32 bits; then the Vec is
/// freed, and the answer is kind 2 with a count, or the remembered kind with none.
fn is_badge_sum(ins: &[Ins]) -> bool {
    let has = |m: &str, op: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(op, &x.op_str).is_some());
    let Some(k) = ins.windows(4).position(|w| {
        w[0].mnemonic == "test" && w[1].mnemonic == "mov" && w[1].op_str == "eax, 2"
            && w[2].mnemonic == "cmove" && w[2].op_str.starts_with("eax, ") && w[3].mnemonic == "mov" && w[3].op_str.starts_with("edx, ")
    }) else { return false };
    let sum = ins[k + 3].op_str[5..].to_string();
    ins[k].op_str == format!("{sum}, {sum}")
        && has("mov", r"r\w+, qword ptr \[rdi \+ 8\]$") && has("mov", r"r\w+, qword ptr \[rdi \+ 0x10\]$")
        && has("add", &format!(r"{sum}, dword ptr \[r\w+ \+ r\w+ \+ 4\]$")) && has("cmovb", &format!(r"{sum}, e\w+$"))
        && ins[..k].iter().filter(|x| x.mnemonic == "call").count() == 1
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

    const SUM: [&str; 10] = ["mov rcx, qword ptr [rdi + 8]", "mov rdx, qword ptr [rdi + 0x10]", "add ebx, dword ptr [rcx + rdi + 4]", "cmovb ebx, esi", "call 0x100",
                             "test ebx, ebx", "mov eax, 2", "cmove eax, ebp", "mov edx, ebx", "ret"];

    #[test]
    fn the_badges_sum_answers_a_kind_and_a_count() {
        assert!(is_badge_sum(&code(&SUM)));
        for (i, other) in [(1, "mov rdx, qword ptr [rdi + 0x18]"), (2, "add ebx, dword ptr [rcx + rdi]"), (3, "nop"), (6, "mov eax, 3"), (7, "cmovne eax, ebp"), (8, "mov edx, ecx")] {
            let mut f = SUM;
            f[i] = other;
            assert!(!is_badge_sum(&code(&f)), "{other}");
        }
    }
}
