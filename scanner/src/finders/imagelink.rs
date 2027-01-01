//! Whether a message's text is only the link to its picture, on Linux (runtime/plugins/imageLink): no
//! Python finder there, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - msg_image_link_hide(content, len, embeds, len, ...) -> al: true for exactly one embed of type "image"
//!     or "gifv" that is drawn inline, with a text of a single node of a link's kind (a bit mask). A message
//!     then keeps no text: its caller stores None (-2).
//!   - msg_image_link_reply(message) -> al: the reply quote's copy of that test, which takes the content and the
//!     embeds from the message itself.
//!
//! Both compare the type with the same two words, ask the same function whether the embed is inline, and
//! test the same mask, which nothing else does.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let c = checks(s)?;
    Ok(match name {
        "msg_image_link_hide" => c.0,
        "msg_image_link_reply" => c.1,
        _ => return Err(Miss::Error(format!("imagelink has no {name}"))),
    })
}

#[derive(Debug, PartialEq)]
enum Kind { Hide, Reply }

fn has(ins: &[Ins], mnemonic: &str, op: &str) -> bool {
    ins.iter().any(|x| x.mnemonic == mnemonic && rmatch(op, &x.op_str).is_some())
}

/// Which of the two `ins` is, and its mask of link kinds.
fn kind(ins: &[Ins]) -> Option<(Kind, i64)> {
    let types = has(ins, "mov", r"e\w+, 0x67616d69$") && has(ins, "xor", r"e\w+, 0x65$")   // "imag", "e"
        && has(ins, "cmp", r"dword ptr \[r\w+\], 0x76666967$");                             // "gifv"
    let k = ins.iter().position(|x| x.mnemonic == "bt")?;
    let bits = ins[k].op_str.split(',').next()?.to_string();
    let mask = ins[..k].iter().rev().take(4).find_map(|x| {
        rmatch(&format!(r"{bits}, (0x[0-9a-f]+)$"), &x.op_str).filter(|_| x.mnemonic == "mov").and_then(|m| parse_int(&m[1]))
    })?;
    if !types { return None; }
    let first = ins.iter().find(|x| x.mnemonic == "cmp")?;
    let answers = |reg: &str| has(&ins[k..], "sete", &format!("{reg}$"));
    if first.op_str == "rcx, 1" && answers("al") {
        return Some((Kind::Hide, mask));      // embeds' length first, before anything is called
    }
    let takes = ins.iter().take(12).any(|x| x.mnemonic == "mov" && rmatch(r"r\w+, rdi$", &x.op_str).is_some());
    if takes && answers("bl") && has(ins, "mov", r"eax, ebx$") { return Some((Kind::Reply, mask)); }
    None
}

fn checks(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_image_link", || {
        let (mut hide, mut reply) = (BTreeSet::new(), BTreeSet::new());
        for f in s.lx_scan(r"\x69\x6d\x61\x67", Some(0x300), None).into_keys() {
            let ins = s.lx_body(f, None)?;
            let Some((k, mask)) = kind(&ins) else { continue };
            // the test for an inline embed: it names the types "gifv" and "rich"
            let mut inline = BTreeSet::new();
            for t in s.lx_direct(&ins).into_iter().collect::<BTreeSet<u64>>() {
                if s.lx_fn(t).is_none_or(|(b, e)| b != t || e - b > 0x800) { continue; }
                let body = s.lx_body(t, None)?;
                if body.iter().any(|x| x.op_str.ends_with(", 0x76666967")) && body.iter().any(|x| x.op_str.ends_with(", 0x68636972")) { inline.insert(t); }
            }
            let inline = one(inline, "the test for an inline embed")?;
            match k { Kind::Hide => hide.insert((f, mask, inline)), Kind::Reply => reply.insert((f, mask, inline)) };
        }
        let hide = one(hide, "msg_image_link_hide")?;
        let reply = one(reply, "msg_image_link_reply")?;
        if (hide.1, hide.2) != (reply.1, reply.2) { miss!("msg_image_link_hide {:#x} and msg_image_link_reply {:#x} differ in what they test", hide.0, reply.0); }
        // What a yes does: the text becomes None.
        let mut dropped = false;
        for c in s.lx_callers(hide.0) {
            let end = s.lx_fn(c).map_or(c, |f| f.1);
            dropped |= drops_text(&s.disasm(c, end.min(c + 0x60))?);
        }
        if !dropped { miss!("msg_image_link_hide {:#x}: no caller drops the text after a yes", hide.0); }
        Ok((hide.0, reply.0))
    })
}

/// `call hide; test al, al; je; ...; mov qword ptr [out], -2`.
fn drops_text(ins: &[Ins]) -> bool {
    ins.len() > 3 && ins[1].mnemonic == "test" && ins[1].op_str == "al, al" && ins[2].mnemonic == "je"
        && has(&ins[3..], "mov", r"qword ptr \[r\w+\], 0xfffffffffffffffe$")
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

    const HIDE: [&str; 11] = ["push rbx", "cmp rcx, 1", "jne 0x9", "mov ecx, 0x67616d69", "xor eax, 0x65", "call 0x100", "mov esi, 0x1600000",
                              "bt esi, ecx", "cmp r14, 1", "sete al", "cmp dword ptr [rax], 0x76666967"];
    const REPLY: [&str; 12] = ["mov r14, rdi", "cmp byte ptr [r15 + 0x60], 1", "mov ecx, 0x67616d69", "xor eax, 0x65", "call 0x100", "mov ecx, 0x1600000",
                               "bt ecx, eax", "cmp r14, 1", "sete bl", "cmp dword ptr [rax], 0x76666967", "mov eax, ebx", "ret"];

    #[test]
    fn the_two_checks_are_told_apart() {
        assert_eq!(kind(&code(&HIDE)), Some((Kind::Hide, 0x1600000)));
        assert_eq!(kind(&code(&REPLY)), Some((Kind::Reply, 0x1600000)));
    }

    #[test]
    fn a_check_of_other_types_is_refused() {
        for (i, other) in [(1, "cmp rcx, 2"), (3, "mov ecx, 0x65646976"), (7, "test esi, ecx"), (9, "setne al"), (10, "cmp dword ptr [rax], 0x68636972")] {
            let mut f = HIDE;
            f[i] = other;
            assert_eq!(kind(&code(&f)), None, "{other}");
        }
    }

    #[test]
    fn a_yes_drops_the_text() {
        assert!(drops_text(&code(&["call 0x1", "test al, al", "je 0x9", "mov qword ptr [rbx], 0xfffffffffffffffe"])));
        assert!(!drops_text(&code(&["call 0x1", "test al, al", "jne 0x9", "mov qword ptr [rbx], 0xfffffffffffffffe"])));
        assert!(!drops_text(&code(&["call 0x1", "test al, al", "je 0x9", "mov qword ptr [rbx], 0xffffffffffffffff"])));
    }
}
