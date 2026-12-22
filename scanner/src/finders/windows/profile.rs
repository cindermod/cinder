//! `_check_profile_request` (phxpatch.py): user_profile_open counts only where Phoenix's own code shows the
//! request that runtime/ui/nav_menus.cpp (ProfileRequest) makes for a user's profile.
use super::{caller_funcs, has, int0, jumps_through};
use crate::dis::Ins;
use crate::finders::util::{rip_target, rmatch, Scan, R};
use crate::{miss, refuse};
use std::collections::{BTreeMap, BTreeSet};

/// The request's kind 2, `_PROFILE_FIELDS`: (field, offset). It is an enum of 0x68 bytes.
const FIELDS: [(&str, u64); 8] = [("server?", 8), ("server", 0x10), ("channel?", 0x18), ("channel", 0x20), ("from", 0x28), ("from len", 0x30), ("user", 0x38), ("flag", 0x40)];
const FLAG: u64 = 0x40;

/// `_switch_of_kinds`: (index of `sub R, 2`, the jump table) of a function that switches on a request's kind
/// (kinds from 2; anything below is number 10).
fn switch_of_kinds(ins: &[Ins]) -> Option<(usize, u64)> {
    for (i, y) in ins.iter().enumerate() {
        if y.mnemonic != "sub" || rmatch(r"\w+, 2$", &y.op_str).is_none() { continue; }
        let near = &ins[i + 1..ins.len().min(i + 12)];
        if !near.iter().take(4).any(|z| z.mnemonic == "cmovae") || !near.iter().take(2).any(|z| z.op_str.ends_with("0xa")) { continue; }
        for (k, z) in near.iter().enumerate().filter(|(_, z)| z.mnemonic == "movsxd") {
            let Some(m) = rmatch(r"\w+, dword ptr \[(\w+) \+ \w+\*4\]$", &z.op_str) else { continue };
            let table = near[..k].iter().rev().find(|x| x.mnemonic == "lea" && x.op_str.starts_with(&format!("{}, [rip ", &m[1])));
            if let Some(at) = table.and_then(rip_target) { return Some((i, at)); }
        }
    }
    None
}

/// The first instructions of kind 2, the table's first entry.
fn kind_2<'a>(s: &Scan, ins: &'a [Ins], table: u64) -> R<&'a [Ins]> {
    let Some(start) = jumps_through(s, table, 0) else { miss!("user_profile_open: no jump table at {table:#x}") };
    Ok(ins.iter().position(|y| y.address == start).map_or(&[][..], |k| &ins[k..ins.len().min(k + 40)]))
}

/// Whether the function copies a request of 0x68 bytes, by 8 or by 1.
fn copies_0x68(ins: &[Ins]) -> bool {
    let words = has(ins, "mov", |o| o == "ecx, 0xd") && has(ins, "rep movsq", |_| true);
    let octets = (has(ins, "push", |o| o == "0x68") || has(ins, "mov", |o| o == "ecx, 0x68")) && has(ins, "rep movsb", |_| true);
    words != octets
}

/// What the copy of a kind 2 reads of it: (width, offset), up to its jump; and whether it writes a 2 as the kind.
fn copied(kind: &[Ins]) -> (BTreeSet<(String, u64)>, bool) {
    let (mut read, mut two) = (BTreeSet::new(), false);
    for y in kind.iter().take_while(|y| y.mnemonic != "jmp") {
        if y.mnemonic == "mov" || y.mnemonic == "movups" {
            if let Some(m) = rmatch(r"\w+, (\w+) ptr \[(\w+) \+ (\w+)\]$", &y.op_str) {
                if let (false, Some(at)) = (&m[2] == "rbp" || &m[2] == "rsp", int0(&m[3])) { read.insert((m[1].to_string(), at)); }
            }
        }
        two = two || (y.mnemonic == "mov" && rmatch(r"qword ptr \[.*\], 2$", &y.op_str).is_some());
    }
    (read, two)
}

/// What the reader of a kind 2 hands on: the 2nd to 4th argument and the four on the stack; and whether it
/// looked at the flag last. The request is at rbp + `base`.
fn handed_on(kind: &[Ins], base: u64) -> ([Option<&'static str>; 7], bool) {
    let field = |at: u64| FIELDS.iter().find(|f| Some(f.1) == at.checked_sub(base)).map(|f| f.0);
    let mut reg: BTreeMap<String, Option<&'static str>> = BTreeMap::new();
    let mut stack: BTreeMap<u64, Option<&'static str>> = BTreeMap::new();
    let mut flag = false;
    for y in kind.iter().take_while(|y| y.mnemonic != "call") {
        if y.mnemonic == "cmp" { flag = y.op_str == format!("byte ptr [rbp + {:#x}], 0", base + FLAG); }
        if y.mnemonic != "mov" { continue; }
        if let Some(m) = rmatch(r"(\w+), qword ptr \[rbp \+ (\w+)\]$", &y.op_str) {
            reg.insert(m[1].to_string(), int0(&m[2]).and_then(field));
        } else if let Some(m) = rmatch(r"qword ptr \[rsp \+ (\w+)\], (\w+)$", &y.op_str) {
            if let Some(at) = int0(&m[1]) { stack.insert(at, reg.get(&m[2]).copied().flatten()); }
        } else if let Some(m) = rmatch(r"(\w+), (\w+)$", &y.op_str) {
            let from = reg.get(&m[2]).copied().flatten();
            reg.insert(m[1].to_string(), from);
        }
    }
    let r = |n: &str| reg.get(n).copied().flatten();
    let st = |at: u64| stack.get(&at).copied().flatten();
    ([r("rdx"), r("r8"), r("r9"), st(0x20), st(0x28), st(0x30), st(0x38)], flag)
}

/// Refused unless `f` copies 0x68 bytes, the one caller that copies any kind copies kind 2 as FIELDS, and the
/// one function that reads the kinds hands on (app, user, server?, server, channel?, channel, from, from len)
/// from those fields, after a look at the flag.
pub fn check(s: &Scan, f: u64) -> R<()> {
    if !copies_0x68(&s.lx_body(f, None)?) { refuse!("user_profile_open: its request isn't 0x68 bytes"); }
    let want: BTreeSet<(String, u64)> = FIELDS.iter().filter(|x| x.0 != "from len").map(|x| (match x.0 { "from" => "xmmword", "flag" => "byte", _ => "qword" }.to_string(), x.1)).collect();
    let mut copies = BTreeSet::new();
    for c in caller_funcs(s, f)? {
        let ins = s.lx_body(c, None)?;
        let Some((i, table)) = switch_of_kinds(&ins) else { continue };
        let by_address = has(&ins[..i], "mov", |o| rmatch(r"\w+, qword ptr \[\w+\]$", o).is_some());
        let (read, two) = copied(kind_2(s, &ins, table)?);
        if !by_address || !two || read != want { refuse!("user_profile_open: a user's profile request is copied as {read:x?}"); }
        copies.insert(c);
    }
    if copies.len() != 1 { refuse!("user_profile_open: {} callers copy any kind of request, not 1", copies.len()); }

    let mut readers = 0;
    for (at, _) in s.match_code(r"\x48\x83[\xe8-\xef]\x02(?:[\xb8-\xbf]\x0a\x00\x00\x00|\x6a\x0a[\x58-\x5f])[\x48-\x4d]\x0f\x43") {
        let Some((c, _)) = s.lx_fn(at) else { continue };
        if copies.contains(&c) { continue; }
        let ins = s.lx_body(c, None)?;
        let Some((i, table)) = switch_of_kinds(&ins) else { continue };
        // drops and copies take the kind from the request's address, the reader from its own frame
        let Some(base) = ins[..i].iter().rev().find_map(|y| rmatch(r"\w+, qword ptr \[rbp \+ (\w+)\]$", &y.op_str).and_then(|m| int0(&m[1]))) else { continue };
        let (said, flag) = handed_on(kind_2(s, &ins, table)?, base);
        if !flag || said != ["user", "server?", "server", "channel?", "channel", "from", "from len"].map(Some) { refuse!("user_profile_open: a user's profile request is read as {said:?}"); }
        readers += 1;
    }
    if readers != 1 { refuse!("user_profile_open: {readers} functions read the request, not 1"); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let cut = if l.starts_with("rep ") { l.match_indices(' ').nth(1).map(|x| x.0) } else { l.find(' ') };
            let (m, o) = cut.map_or((l, ""), |c| (&l[..c], &l[c + 1..]));
            Ins { address: 0x1000 + 4 * i as u64, size: 4, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    // as test_profile_request.py: the known code, shortened
    const SWITCH: &str = "mov r15, qword ptr [rcx]; mov rax, r15; sub rax, 2; mov ecx, 0xa; cmovae rcx, rax; lea rax, [rip + 0x100]; movsxd rcx, dword ptr [rax + rcx*4]; add rcx, rax; jmp rcx";
    const COPY: &str = "mov rax, qword ptr [r14 + 0x38]; mov rcx, qword ptr [r14 + 8]; mov rdx, qword ptr [r14 + 0x10]; mov r8, qword ptr [r14 + 0x18]; mov r9, qword ptr [r14 + 0x20]; \
movups xmm0, xmmword ptr [r14 + 0x28]; mov r10b, byte ptr [r14 + 0x40]; mov qword ptr [rbp + 0x38], rax; mov qword ptr [rbp], 2; jmp 0x5000; mov rax, qword ptr [r14 + 0x60]";
    const READ: &str = "mov r8, qword ptr [rbp + 0x130]; mov rax, qword ptr [rbp + 0x100]; mov r9, qword ptr [rbp + 0x108]; mov rcx, qword ptr [rbp + 0x110]; mov rdx, qword ptr [rbp + 0x118]; \
mov r10, qword ptr [rbp + 0x120]; mov r11, qword ptr [rbp + 0x128]; cmp byte ptr [rbp + 0x138], 0; je 0x6000; mov qword ptr [rsp + 0x38], r11; mov qword ptr [rsp + 0x30], r10; \
mov qword ptr [rsp + 0x28], rdx; mov qword ptr [rsp + 0x20], rcx; mov rcx, rdi; mov rdx, r8; mov r8, rax; call 0x7000";
    const SAID: [Option<&str>; 7] = [Some("user"), Some("server?"), Some("server"), Some("channel?"), Some("channel"), Some("from"), Some("from len")];

    #[test]
    fn the_request_is_0x68_bytes() {
        assert!(copies_0x68(&code("mov ecx, 0xd; rep movsq qword ptr [rdi], qword ptr [rsi]")));
        assert!(copies_0x68(&code("push 0x68; pop rcx; rep movsb byte ptr [rdi], byte ptr [rsi]")));
        assert!(!copies_0x68(&code("mov ecx, 0xe; rep movsq qword ptr [rdi], qword ptr [rsi]")));
        assert!(!copies_0x68(&code("mov ecx, 0xd; rep movsd dword ptr [rdi], dword ptr [rsi]")));
    }

    #[test]
    fn the_switch_and_its_table() {
        assert_eq!(switch_of_kinds(&code(SWITCH)), Some((2, 0x1000 + 4 * 5 + 4 + 0x100)));
        assert_eq!(switch_of_kinds(&code(&SWITCH.replace("ecx, 0xa", "ecx, 0xb"))), None);
        assert_eq!(switch_of_kinds(&code(&SWITCH.replace("lea rax", "lea rdx"))), None);
    }

    #[test]
    fn the_copy_reads_every_field_up_to_its_jump() {
        let (read, two) = copied(&code(COPY));
        let read: Vec<(&str, u64)> = read.iter().map(|x| (x.0.as_str(), x.1)).collect();
        assert_eq!(read, [("byte", 0x40), ("qword", 8), ("qword", 0x10), ("qword", 0x18), ("qword", 0x20), ("qword", 0x38), ("xmmword", 0x28)]);
        assert!(two);
        assert!(!copied(&code(&COPY.replace("[rbp], 2", "[rbp], 3"))).1);
    }

    #[test]
    fn the_reader_hands_the_fields_on_in_order() {
        assert_eq!(handed_on(&code(READ), 0xf8), (SAID, true));
        assert_ne!(handed_on(&code(READ), 0xf0).0, SAID);
        assert_ne!(handed_on(&code(&READ.replace("mov r8, rax", "mov r8, r9")), 0xf8).0, SAID);
        assert_ne!(handed_on(&code(&READ.replace("rcx, qword ptr [rbp + 0x110]", "rcx, qword ptr [rbp + 0x118]")), 0xf8).0, SAID);
        assert!(!handed_on(&code(&READ.replace("[rbp + 0x138], 0", "[rbp + 0x140], 0")), 0xf8).1);
    }
}
