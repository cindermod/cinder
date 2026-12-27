//! TypingTweaks: the typing bar's text (runtime/plugins/typingTweaks/native.cpp). cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - typing_segments(out: *mut Vec<{String, bool bold}>, u8 kind, &[Arc<str>] names, len) -> out: the bar's text in its
//!     plain and bold parts. kind 0 to 2: one, two or three people, with their names; 3 "Several people", 4 "Multiple
//!     people" (when the names don't fit). Found from the typing row (ui_site_typing): a function it calls calls this
//!     one, which picks the message and its English text from two tables of five.
//!
//! On Windows the bar's text goes through SmolStr::new, which the plugin's Windows side filters. Linux builds it from
//! Strings, so there is no such place, and one function is less to hook than every short string Phoenix makes.
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

const KEYS: [&str; 5] = ["ONE_USER_TYPING", "TWO_USERS_TYPING", "THREE_USERS_TYPING", "SEVERAL_USERS_TYPING_STRONG", "MULTIPLE_USERS_TYPING_STRONG"];
const TEXTS: [&str; 5] = ["**{a}** is typing...", "**{a}** and **{b}** are typing...", "**{a}**, **{b}**, and **{c}** are typing...",
                          "**Several people** are typing...", "**Multiple people** are typing..."];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "typing_segments" => typing_segments(s),
        _ => Err(Miss::Error(format!("typing has no {name}"))),
    }
}

fn typing_segments(s: &Scan) -> R<u64> {
    let row = super::sites::symbol(s, "ui_site_typing")?;
    let small = |f: &u64, max: u64| s.lx_fn(*f).is_some_and(|(b, e)| b == *f && e - b <= max);
    let mut seen = BTreeSet::new();
    let mut hits = Vec::new();
    let lines: BTreeSet<u64> = s.lx_direct(&s.lx_body(row, None)?).into_iter().filter(|f| small(f, 0x500)).collect();
    for line in lines {
        for f in s.lx_direct(&s.lx_body(line, None)?).into_iter().filter(|f| small(f, 0x300)) {
            if !seen.insert(f) { continue; }
            let ins = s.lx_body(f, None)?;
            if !picks_message(s, &ins) || !takes_names(&ins) { continue; }
            if s.lx_direct(&ins).into_iter().any(|g| small(&g, 0x500) && s.lx_body(g, None).is_ok_and(|b| stores_segments(&b))) { hits.push(f); }
        }
    }
    one(hits, "typing_segments")
}

/// Whether the function has both tables of five: the offsets from the table to each key and each text.
fn picks_message(s: &Scan, ins: &[Ins]) -> bool {
    let tables: Vec<u64> = ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target).collect();
    let is = |t: u64, want: &[&str; 5]| {
        let raw = s.img.read(t, 20);
        raw.len() == 20 && want.iter().enumerate().all(|(k, w)| {
            let d = i32::from_le_bytes(raw[4 * k..4 * k + 4].try_into().unwrap());
            t.checked_add_signed(d as i64).is_some_and(|at| s.img.read(at, w.len() as u64).as_ref() == w.as_bytes())
        })
    };
    tables.iter().any(|&t| is(t, &KEYS)) && tables.iter().any(|&t| is(t, &TEXTS))
}

/// (rdi out, sil kind, rdx names, rcx how many): the first name's {ptr, len} at [rdx], the second's at +0x10, the
/// third's at +0x20, the text of each 0x10 behind its ptr.
fn takes_names(ins: &[Ins]) -> bool {
    let head: Vec<String> = ins.iter().take(60).map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    let Some(names) = head.iter().find_map(|x| rmatch(r"mov (r\w+), rdx$", x).map(|m| m[1].to_string())) else { return false };
    let reads = |at: &str| head.iter().any(|x| rmatch(&format!(r"mov r\w+, qword ptr \[{names}{at}\]$"), x).is_some());
    head.iter().any(|x| rmatch(r"movzx e\w+, sil$", x).is_some())
        && head.iter().any(|x| rmatch(r"mov (rbx|rbp|r1[2-5]), rdi$", x).is_some())
        && ["", r" \+ 8", r" \+ 0x10", r" \+ 0x18", r" \+ 0x20", r" \+ 0x28"].iter().all(|a| reads(a))
        && head.iter().filter(|x| rmatch(r"add r\w+, 0x10$", x).is_some()).count() >= 3
}

/// The loop that makes the parts: a String of 24 bytes, then the bold byte, 0x20 bytes each.
fn stores_segments(ins: &[Ins]) -> bool {
    (0..ins.len()).any(|k| {
        let Some(m) = (ins[k].mnemonic == "mov").then(|| rmatch(r"byte ptr \[(r\w+) \+ (0x18)\], \w+$", &ins[k].op_str)).flatten() else { return false };
        let at = m[1].to_string();
        let near = &ins[k.saturating_sub(5)..(k + 3).min(ins.len())];
        near.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with(&format!("qword ptr [{at} + 0x10], ")))
            && near.iter().any(|x| x.mnemonic == "movups" && x.op_str.starts_with(&format!("xmmword ptr [{at}], xmm")))
            && near.iter().any(|x| x.mnemonic == "add" && x.op_str.strip_prefix(&format!("{at}, ")).and_then(parse_int) == Some(0x20))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(k, t)| {
            let (m, o) = t.split_once(' ').unwrap_or((t, ""));
            Ins { address: k as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    const NAMES: &str = "mov r9, rcx; mov rax, rdx; mov rbx, rdi; movzx ecx, sil; mov r14, qword ptr [rax]; mov r11, qword ptr [rax + 8]; \
        add r14, 0x10; mov r15, qword ptr [rax + 0x10]; mov r10, qword ptr [rax + 0x18]; add r15, 0x10; mov r12, qword ptr [rax + 0x20]; \
        mov rax, qword ptr [rax + 0x28]; add r12, 0x10";

    #[test]
    fn the_names_are_shared_strings() {
        assert!(takes_names(&ins(NAMES)));
        for (from, to) in [("movzx ecx, sil", "movzx ecx, dl"), ("[rax + 0x18]", "[rax + 0x28]"), ("add r12, 0x10", "add r12, 0x18"), ("mov rbx, rdi", "mov rbx, rsi")] {
            assert!(!takes_names(&ins(&NAMES.replacen(from, to, 1))), "{to}");
        }
    }

    #[test]
    fn a_part_is_a_string_and_whether_it_is_bold() {
        let ok = "mov qword ptr [r15 + 0x10], rax; movaps xmm0, xmmword ptr [rsp + 0x80]; movups xmmword ptr [r15], xmm0; mov byte ptr [r15 + 0x18], r12b; add r15, 0x20";
        assert!(stores_segments(&ins(ok)));
        for (from, to) in [("add r15, 0x20", "add r15, 0x28"), ("[r15], xmm0", "[r14], xmm0"), ("byte ptr [r15 + 0x18]", "byte ptr [r15 + 0x10]")] {
            assert!(!stores_segments(&ins(&ok.replacen(from, to, 1))), "{to}");
        }
    }
}
