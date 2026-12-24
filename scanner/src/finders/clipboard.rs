//! Phoenix's own way to copy text (core/clipboard.cpp), for plugins on a system without wl-copy, xclip or xsel. Only
//! cinder-scan looks for it, on Linux (LINUX_RUST_ONLY).
//!
//! discord-desktop-platform's clipboard.rs copies a file's address with the three calls every "Copy" of Discord makes:
//!   clipboard_item_new(out, &String)    ClipboardItem::new_string: a list of one text, `{1, entry, 1}`; takes the String
//!   clipboard_write(out, app, &item)    App::write_to_clipboard: a jump into the platform's table; takes the item
//!   clipboard_write_done(out, app, at)  lets the write end by itself and logs its error, with the caller's Location
//! clipboard_write_at is the `lea rdx, [rip + Location]` before the last one.
use super::util::{one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::sync::Arc;

struct Copy { item: u64, write: u64, done: u64, at: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let c = find(s)?;
    Ok(match name {
        "clipboard_item_new" => c.item,
        "clipboard_write" => c.write,
        "clipboard_write_done" => c.done,
        "clipboard_write_at" => c.at,
        _ => return Err(Miss::Error(format!("clipboard has no {name}"))),
    })
}

/// (item, write, done, address of the lea) of every `item(a, b); write(out, app, a); done(out, app, Location)` in `ins`.
fn copies(ins: &[Ins]) -> Vec<(u64, u64, u64, u64)> {
    let calls: Vec<(usize, u64)> = ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "call" && x.op_str.starts_with("0x"))
        .filter_map(|(i, x)| parse_int(&x.op_str).map(|t| (i, t as u64))).collect();
    // the register an argument comes from, set between two calls
    let from = |a: usize, b: usize, arg: &str| ins[a + 1..b].iter().filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(&format!(r"{arg}, (r\w+)$"), &x.op_str).map(|m| m[1].to_string()));
    let mut out = Vec::new();
    for w in calls.windows(4) {
        let [(p, _), (i, item), (k, write), (d, done)] = w[..] else { continue };
        let Some(lea) = ins[k + 1..d].iter().find(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdx, [rip")) else { continue };
        let (Some(made), Some(app)) = (from(p, i, "rdi"), from(i, k, "rsi")) else { continue };
        let result = from(i, k, "rdi");
        if from(i, k, "rdx") == Some(made) && from(k, d, "rsi") == Some(app) && result.is_some() && from(k, d, "rdi") == result {
            out.push((item, write, done, lea.address));
        }
    }
    out
}

/// `{1, entry, 1}` written through one register: a Vec with one element.
fn is_item_new(ins: &[Ins]) -> bool {
    ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"qword ptr \[(r\w+)\], 1$", &x.op_str).map(|m| m[1].to_string()))
        .any(|r| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("qword ptr [{r} + 0x10], 1"))
            && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("qword ptr [{r} + 8], rax")))
}

/// The platform's `Rc<dyn Platform>` from the App in rsi, and a tail call through its table; out and the item are untouched.
fn is_write(ins: &[Ins]) -> bool {
    let Some(last) = ins.last() else { return false };
    ins.len() <= 12 && last.mnemonic == "jmp" && rmatch(r"qword ptr \[r\w+ \+ 0x[0-9a-f]+\]$", &last.op_str).is_some()
        && ins.iter().filter(|x| rmatch(r"r\w+, qword ptr \[rsi \+ 0x[0-9a-f]+\]$", &x.op_str).is_some()).count() == 2
        && !ins.iter().any(|x| rmatch(r"r(di|dx),", &x.op_str).is_some())
}

fn find(s: &Scan) -> R<Arc<Copy>> {
    s.memo("clipboard", || {
        let mut hits = Vec::new();
        for f in s.crate_location_funcs("discord-desktop-platform", "clipboard.rs") {
            let (b, e) = s.func_of(f)?;
            for c in copies(&s.disasm(b, e)?) {
                let body = |f: u64| -> R<Vec<Ins>> { let (b, e) = s.func_of(f)?; s.disasm(b, e.min(b + 0x100)).map(|v| v.to_vec()) };
                if is_item_new(&body(c.0)?) && is_write(&body(c.1)?) { hits.push(c); }
            }
        }
        if hits.is_empty() { miss!("clipboard: the code that copies a file's address not found"); }
        let (item, write, done, at) = one(hits, "clipboard: the code that copies a file's address")?;
        Ok(Copy { item, write, done, at })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.102170's copy of a file's address.
    const COPY: &str = "mov rbx, rdx; lea r14, [rsp + 0x18]; mov rdi, r14; call 0x1ab032e0; mov r15, rsp; mov rdi, r15; mov rsi, r14; \
        call 0x1666be90; lea r14, [rsp + 0x18]; mov rdi, r14; mov rsi, rbx; mov rdx, r15; call 0x16698060; \
        lea rdx, [rip + 0x7b2af67]; mov rdi, r14; mov rsi, rbx; call 0x1571e4d0; xor eax, eax; ret";
    const WRITE: &str = "mov rax, qword ptr [rsi + 0x300]; mov rcx, qword ptr [rsi + 0x308]; mov rsi, qword ptr [rcx + 0x10]; dec rsi; \
        and rsi, 0xfffffffffffffff0; add rsi, rax; add rsi, 0x10; jmp qword ptr [rcx + 0x250]";
    const ITEM: &str = "mov r14, rdi; call 0xfde4486; mov qword ptr [r14], 1; mov qword ptr [r14 + 8], rax; \
        mov qword ptr [r14 + 0x10], 1; mov rax, r14; ret";

    #[test]
    fn reads_the_three_calls() {
        assert_eq!(copies(&ins(COPY)), [(0x1666be90, 0x16698060, 0x1571e4d0, 0x100d)]);
        for (from, to) in [("mov rdx, r15", "mov rdx, r12"), ("rbx; call 0x1571e4d0", "r12; call 0x1571e4d0"),
                           ("lea rdx, [rip", "lea rcx, [rip"), ("r14; mov rsi, rbx; call", "r12; mov rsi, rbx; call")] {
            assert!(COPY.contains(from), "{from}");
            assert!(copies(&ins(&COPY.replacen(from, to, 1))).is_empty(), "{from} -> {to}");
        }
    }

    #[test]
    fn knows_the_callees() {
        assert!(is_write(&ins(WRITE)) && is_item_new(&ins(ITEM)));
        assert!(!is_write(&ins(ITEM)) && !is_item_new(&ins(WRITE)));
        for (from, to) in [("jmp qword", "call qword"), ("rsi + 0x308", "rdi + 0x308"), ("dec rsi", "mov rdx, rax")] {
            assert!(!is_write(&ins(&WRITE.replacen(from, to, 1))), "{from} -> {to}");
        }
        assert!(!is_item_new(&ins(&ITEM.replacen("+ 0x10], 1", "+ 0x10], 2", 1))));
    }
}
