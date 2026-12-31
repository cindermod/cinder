//! The unread badge outside Discord's window on Linux (runtime/plugins/noSystemBadge): no Python finder there,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - tray_icon_load(out, state, ...): the one function that names the tray's pictures. It puts them in a table on
//!     its stack, tray.png first and tray-unread.png second, and picks one by its second argument, a byte it uses
//!     for nothing else.
//!   - app_badge_sum(&Vec<(kind, count)>) -> (kind, count) in eax and edx: what all accounts' badges come to. Kind 2 is
//!     a count, 1 only a dot, 0 nothing. Only the function that sends the count to the desktop's launcher
//!     ("count-visible") calls it.
use super::util::*;
use crate::dis::Ins;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "tray_icon_load" => tray(s),
        "app_badge_sum" => badge(s),
        _ => Err(Miss::Error(format!("tray has no {name}"))),
    }
}

fn tray(s: &Scan) -> R<u64> {
    let f = one(s.string_funcs("tray-unread.png"), "tray_icon_load (names tray-unread.png)")?;
    let ins = s.lx_body(f, None)?;
    let table = picks(&ins)?;
    let named = |at: i64, name: &str| ins.windows(3).any(|w| {
        w[0].mnemonic == "lea" && rip_target(&w[0]).is_some_and(|v| *s.img.read(v, name.len() as u64) == *name.as_bytes())
            && w[1].mnemonic == "mov" && w[1].op_str.starts_with(&format!("qword ptr [rsp + {at:#x}], r"))
            && w[2].op_str == format!("qword ptr [rsp + {:#x}], {}", at + 8, count(name.len()))
    });
    if !named(table, "tray.png") || !named(table + 0x10, "tray-unread.png") {
        miss!("tray_icon_load {f:#x}: its table does not start with tray.png and tray-unread.png");
    }
    Ok(f)
}

/// A length as capstone writes it.
fn count(n: usize) -> String { if n < 10 { n.to_string() } else { format!("{n:#x}") } }

/// Where in its frame the loader's table starts: `movzx eax, sil; shl eax, 4; movups xmm0, [rsp + rax + table]`. The
/// state may be read there and nowhere else, up to where its register gets another value.
fn picks(ins: &[Ins]) -> R<i64> {
    let named = |x: &Ins| rmatch(r".*\b(rsi|esi|si|sil)\b", &x.op_str).is_some();
    let Some(k) = ins.iter().position(named) else { miss!("tray_icon_load: does not read its state") };
    let table = match &ins[k..] {
        [a, b, c, ..] if a.mnemonic == "movzx" && a.op_str == "eax, sil" && b.mnemonic == "shl" && b.op_str == "eax, 4" && c.mnemonic == "movups" =>
            rmatch(r"xmm\d+, xmmword ptr \[rsp \+ rax \+ (0x[0-9a-f]+)\]$", &c.op_str).and_then(|m| parse_int(&m[1])),
        _ => None,
    };
    let Some(table) = table else { miss!("tray_icon_load: does not pick its picture by the state byte") };
    if ins[..k].iter().any(|x| x.mnemonic == "call" || x.mnemonic.starts_with('j')) { miss!("tray_icon_load: something runs before the pick"); }
    let next = ins[k + 1..].iter().find(|x| named(x) || x.mnemonic == "call" || x.mnemonic.starts_with('j'));
    if !next.is_some_and(|x| matches!(x.mnemonic.as_str(), "lea" | "mov") && rmatch(r"[re]si, ", &x.op_str).is_some() && x.op_str.matches("si").count() == 1) {
        miss!("tray_icon_load: the state is used for more than the pick");
    }
    Ok(table)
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

    const LOAD: [&str; 7] = ["mov rbx, rdi", "movzx eax, sil", "shl eax, 4", "movups xmm0, xmmword ptr [rsp + rax + 0x50]", "lea rax, [rsp + 0x138]",
                             "lea rsi, [rip + 0x10]", "call 0x100"];

    #[test]
    fn the_state_only_picks_the_picture() {
        assert_eq!(picks(&code(&LOAD)), Ok(0x50));
        for (i, other) in [(0, "mov ebx, esi"), (0, "call 0x50"), (2, "shl eax, 3"), (4, "mov byte ptr [rsp + 8], sil"), (4, "jne 0x9"), (5, "nop"), (5, "lea rsi, [rsi + 8]")] {
            let mut f = LOAD;
            f[i] = other;
            assert!(picks(&code(&f)).is_err(), "{other}");
        }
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
