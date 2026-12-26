//! AlwaysExpandRoles: the role list of the profile card. The card keeps an "expanded" byte and gives it
//! to two functions, one after the other:
//!
//!   - profile_roles_count: count(&mut out, &roles, total, visible, f32, expanded), which roles to show;
//!   - profile_roles_section: section(&mut out, _, _, _, _, _, f32; on the stack: shown, _, hidden, toggle,
//!     _, _, _), the list and its button. toggle is that byte again, or 2 for no button.
//!
//! The section is the one function that keys rows "pb-roles-last-...". Both, and that the same byte goes to
//! both, are read from the card's code: the plugin turns the byte around for the two calls.
use super::plugins::{names, uses};
use super::util::{one, parse_int, rmatch, Scan, R};
use crate::dis::Ins;
use std::sync::Arc;

pub fn count(s: &Scan) -> R<u64> { Ok(find(s)?.0) }
pub fn section(s: &Scan) -> R<u64> { Ok(find(s)?.1) }

/// The section's stack words, and which of them is the toggle.
const WORDS: usize = 7;
const TOGGLE: usize = 3;

fn find(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("plugins: profile roles", || {
        let section = one(s.string_funcs("pb-roles-last-"), "profile_roles_section")?;
        if !is_section(&s.lx_body(section, None)?) { crate::miss!("profile_roles_section: {section:#x} takes other arguments"); }
        let mut hits = Vec::new();
        for (b, e) in s.lx_callers(section).into_iter().filter_map(|at| s.lx_fn(at)).collect::<std::collections::BTreeSet<_>>() {
            for f in counts_before(&s.disasm(b, e)?, section) {
                if s.lx_ncallers(f) == 1 && is_count(&s.lx_body(f, None)?) { hits.push(f); }
            }
        }
        Ok((one(hits, "profile_roles_count")?, section))
    })
}

/// The frame a function's prologue makes: where its first stack argument is, from rsp.
fn first_stack_word(ins: &[Ins]) -> Option<i64> {
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count();
    let sub = ins.get(pushes).filter(|x| x.mnemonic == "sub")?;
    Some(parse_int(sub.op_str.strip_prefix("rsp, ")?)? + 8 * pushes as i64 + 8)
}

/// Reads its first six arguments' registers and a float in xmm0, and seven stack words, of which the
/// toggle once and as a byte.
fn is_section(ins: &[Ins]) -> bool {
    let Some(base) = first_stack_word(ins) else { return false };
    let mut reads: Vec<Vec<&str>> = vec![Vec::new(); WORDS];
    for x in ins {
        let Some(m) = rmatch(r".*\b(\w+) ptr \[rsp \+ (0x[0-9a-f]+)\]", &x.op_str) else { continue };
        let Some(at) = parse_int(&m[2]).map(|a| a - base).filter(|&a| a >= 0) else { continue };
        if at % 8 != 0 || at / 8 >= WORDS as i64 { return false; }
        reads[(at / 8) as usize].push(if x.op_str.contains(&format!(", {}", &m[1])) { m.get(1).unwrap().as_str() } else { "written" });
    }
    reads[TOGGLE] == ["byte"] && ins.iter().take_while(|x| x.mnemonic != "call").any(|x| x.op_str.ends_with(", xmm0"))
}

/// The count helper: `expanded ? total : visible`, the choice written to out.
fn is_count(ins: &[Ins]) -> bool {
    let head: Vec<&Ins> = ins.iter().take_while(|x| x.mnemonic != "call").collect();
    let Some(k) = head.iter().position(|x| x.mnemonic == "test" && matches!(x.op_str.as_str(), "r8d, r8d" | "r8b, r8b")) else { return false };
    let written = |what: &str| head[..k].iter().any(|x| x.op_str.split(", ").next().is_some_and(|d| names(what).iter().any(|n| n == d)) && !matches!(x.mnemonic.as_str(), "push" | "cmp" | "test"));
    head.get(k + 1).is_some_and(|x| x.mnemonic == "cmovne" && x.op_str == "rcx, rdx")
        && !["r8", "rcx", "rdx"].into_iter().any(written)
        && head.iter().any(|x| x.op_str.ends_with(", xmm0"))
        && !ins.iter().any(|x| first_stack_word(ins).is_some_and(|b| rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])).is_some_and(|a| a >= b)))
}

/// The functions called just before a call to `section` with the byte the section's toggle comes from.
fn counts_before(ins: &[Ins], section: u64) -> Vec<u64> {
    let byte = |x: &Ins, to: &str| (x.mnemonic == "movzx").then(|| rmatch(r"(\w+), byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str)).flatten()
        .filter(|m| &m[1] == to).and_then(|m| parse_int(&m[2]));
    let mut out = Vec::new();
    for j in (0..ins.len()).filter(|&j| ins[j].mnemonic == "call" && parse_int(&ins[j].op_str) == Some(section as i64)) {
        let Some(i) = ins[..j].iter().rposition(|x| x.mnemonic == "call") else { continue };
        let Some(f) = parse_int(&ins[i].op_str) else { continue };
        let between = &ins[i + 1..j];
        if between.len() > 60 || between.iter().any(|x| matches!(x.mnemonic.as_str(), "ret" | "jmp" | "pop")) { continue; }
        let pushed: Vec<&str> = between.iter().filter(|x| x.mnemonic == "push").map(|x| x.op_str.as_str()).collect();
        if pushed.len() != WORDS { continue; }
        // the last push is the first word
        let toggle = pushed[WORDS - 1 - TOGGLE];
        let small = &names(toggle)[1];
        let Some(k) = between.iter().rposition(|x| x.mnemonic != "push" && uses(&x.op_str, toggle)) else { continue };
        let Some(from) = between[k].op_str.strip_prefix(&format!("{small}, ")).filter(|_| between[k].mnemonic == "cmovne") else { continue };
        let no_button = between[..k].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("{small}, 2"));
        let given = ins[i.saturating_sub(8)..i].iter().rev().find_map(|x| byte(x, "r8d"));
        let toggled = between[..k].iter().rev().find_map(|x| byte(x, from));
        if no_button && given.is_some() && given == toggled { out.push(f as u64); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    const COUNT: [&str; 11] = [
        "push rbx", "sub rsp, 0x60", "mov rbx, rdi", "movss dword ptr [rsp + 0x20], xmm0", "test r8d, r8d", "cmovne rcx, rdx",
        "mov qword ptr [rsp + 0x10], rcx", "call 0x500", "mov rax, qword ptr [rsp + 0x10]", "mov qword ptr [rbx + 0x18], rax", "ret ",
    ];

    #[test]
    fn the_count_takes_the_byte_in_r8() {
        each_change_refused(&COUNT, &[
            (2, "mov r8d, 1"), (2, "mov rcx, rdi"), (3, "nop "),
            (4, "test r9d, r9d"), (5, "cmovne rdx, rcx"), (5, "cmove rcx, rdx"),
            (8, "mov rax, qword ptr [rsp + 0x70]"),            // an argument on the stack
        ], is_count);
    }

    const SECTION: [&str; 7] = [
        "push rbx", "sub rsp, 0x40", "movd dword ptr [rsp + 0x18], xmm0", "call 0x500",
        "mov dl, byte ptr [rsp + 0x68]", "mov rdi, qword ptr [rsp + 0x60]", "mov rax, qword ptr [rsp + 0x80]",
    ];

    #[test]
    fn the_sections_fourth_stack_word_is_the_toggle() {
        each_change_refused(&SECTION, &[
            (1, "sub rsp, 0x48"), (2, "nop "),
            (4, "mov rdx, qword ptr [rsp + 0x68]"), (4, "mov dl, byte ptr [rsp + 0x70]"),
            (5, "mov dil, byte ptr [rsp + 0x68]"),             // read twice
            (6, "mov rax, qword ptr [rsp + 0x88]"),            // an eighth
        ], is_section);
    }

    const CARD: [&str; 19] = [
        "movzx r8d, byte ptr [rcx + 0x2c35]", "mov rcx, rax", "call 0x1000", "mov r10, qword ptr [rdi + 0x20]", "test r10, r10",
        "movzx ecx, byte ptr [rsi + 0x2c35]", "mov r11d, 2", "cmovne r11d, ecx", "sub rsp, 8", "mov r8d, 4",
        "push qword ptr [rsp + 0x38]", "push qword ptr [rsp + 0x78]", "push qword ptr [rsp + 0x98]", "push r11", "push r10",
        "push rbx", "push rax", "call 0x2000", "ret ",
    ];

    #[test]
    fn the_card_gives_both_the_same_byte() {
        assert_eq!(counts_before(&code(&CARD), 0x2000), [0x1000]);
        each_change_refused(&CARD, &[
            (0, "movzx r8d, byte ptr [rcx + 0x2c36]"),         // another byte
            (0, "movzx r9d, byte ptr [rcx + 0x2c35]"),         // another argument
            (6, "mov r11d, 1"), (7, "cmovne r11d, edx"),
            (13, "push r9"),                                   // the toggle is not the fourth word
            (15, "nop "),                                      // six words
            (9, "call 0x3000"),                                // another call in between
        ], |c| counts_before(c, 0x2000) == [0x1000]);
    }
}
