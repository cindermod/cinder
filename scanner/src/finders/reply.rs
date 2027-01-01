//! The preview of the message a reply answers, on Linux (runtime/plugins/replyTimestamp): no Python finder
//! there, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - reply_quote(out, message, ...) with five arguments on the stack: the one function with the texts
//!     "Message could not be loaded", "Original message was deleted" and "REPLY_QUOTE_MESSAGE_BLOCKED".
//!   - field reply_author_name_len: the preview's drop releases one Arc<str> (`lock dec [ptr]`), the author's
//!     name; reply_quote writes the pointer once, and the length once in the word after it.
//!   - field reply_ref_id: the message's reference is an Option of {1, message id, ...}; reply_quote copies
//!     its first two words to two stack slots and those, side by side, into out. The second is this field;
//!     the word before it is the 1 that says there is an id, which the runtime asks for.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "reply_quote" { miss!("reply has no {name}"); }
    Ok(find(s)?.0)
}

pub fn fields(s: &Scan) -> R<Fields> {
    let mut f = super::extra(s, "reply_ref_id", |s| Ok(find(s)?.1))?;
    f.extend(super::extra(s, "reply_author_name_len", |s| Ok(find(s)?.2))?);
    Ok(f)
}

const TEXTS: [&str; 3] = ["Message could not be loaded", "Original message was deleted", "REPLY_QUOTE_MESSAGE_BLOCKED"];

fn find(s: &Scan) -> R<Arc<(u64, i64, i64)>> {
    s.memo("_lx_reply_quote", || {
        let mut hits = s.string_funcs(TEXTS[0]);
        for t in &TEXTS[1..] {
            let f = s.string_funcs(t);
            hits.retain(|h| f.contains(h));
        }
        let f = one(hits, "reply_quote (the texts of a reply's preview)")?;
        let ins = s.lx_body(f, None)?;
        let caller = one(s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)), "reply_quote's caller")?;
        let from = s.disasm(caller.0, caller.1)?;
        let Some(words) = stack_words(&from, f) else { miss!("reply_quote {f:#x}: how its caller passes its arguments is not the code this knows") };
        if words != 5 { miss!("reply_quote {f:#x}: takes {words} words on the stack, not 5"); }
        let id = reference(&ins)?;
        // The preview's drop, which its caller also calls.
        let mut names = BTreeSet::new();
        for t in s.lx_direct(&from).into_iter().collect::<BTreeSet<u64>>() {
            if s.lx_fn(t).is_none_or(|(b, e)| b != t || e - b > 0x400) { continue; }
            names.extend(released(&s.lx_body(t, None)?).into_iter().filter(|&n| writes(&ins, n) == 1 && writes(&ins, n + 8) == 1));
        }
        let name = one(names, "reply_author_name_len (the Arc<str> a preview's drop releases)")?;
        Ok((f, id, name + 8))
    })
}

fn mov<'a>(x: &'a Ins, op: &str) -> Option<regex::Captures<'a>> { rmatch(op, &x.op_str).filter(|_| x.mnemonic == "mov") }

/// How many words `ins` pushes for its first call of `f` (a `sub rsp, 8` before them keeps the stack aligned).
fn stack_words(ins: &[Ins], f: u64) -> Option<usize> {
    let at = ins.iter().position(|x| x.mnemonic == "call" && x.op_str == hex(f))?;
    let start = ins[..at].iter().rposition(|x| x.mnemonic == "call" || x.mnemonic == "je" || x.mnemonic == "jne").map_or(0, |k| k + 1);
    let n = ins[start..at].iter().filter(|x| x.mnemonic == "push").count();
    let pad = if ins[start..at].iter().any(|x| x.mnemonic == "sub" && x.op_str == "rsp, 8") { 8 } else { 0 };
    let after = ins.get(at + 1)?;
    (after.mnemonic == "add" && after.op_str == format!("rsp, {:#x}", 8 * n + pad)).then_some(n)
}

/// How often `ins` writes a word at `off` of its out (rbx).
fn writes(ins: &[Ins], off: i64) -> usize {
    ins.iter().filter(|x| mov(x, &format!(r"qword ptr \[rbx \+ {off:#x}\], \w+$")).is_some()).count()
}

/// The offsets at which `ins` releases an Arc that may be missing: `mov rax, [r + N]; test rax, rax; je;
/// lock dec [rax]`.
fn released(ins: &[Ins]) -> BTreeSet<i64> {
    ins.windows(4).filter_map(|w| {
        let m = mov(&w[0], r"rax, qword ptr \[r\w+ \+ (0x[0-9a-f]+)\]$")?;
        let text = |x: &Ins| format!("{} {}", x.mnemonic, x.op_str);
        (text(&w[1]) == "test rax, rax" && w[2].mnemonic == "je" && text(&w[3]) == "lock dec qword ptr [rax]").then(|| parse_int(&m[1])).flatten()
    }).collect()
}

/// reply_ref_id: `mov a, [message + reference]; test a, a; je; mov c, [a]; mov [T], c; mov a, [a + 8]; mov
/// [I], a`, and then where in out the words from T and I go, which must be next to each other.
fn reference(ins: &[Ins]) -> R<i64> {
    let mut hits = BTreeSet::new();
    for (k, w) in ins.windows(7).enumerate() {
        let slot = r"qword ptr \[(rsp \+ 0x[0-9a-f]+)\]";
        let Some(a) = mov(&w[0], r"(r\w+), qword ptr \[r\w+ \+ 0x[0-9a-f]+\]$").map(|m| m[1].to_string()) else { continue };
        if w[1].mnemonic != "test" || w[1].op_str != format!("{a}, {a}") || w[2].mnemonic != "je" { continue; }
        let Some(c) = mov(&w[3], &format!(r"(r\w+), qword ptr \[{a}\]$")).map(|m| m[1].to_string()) else { continue };
        let Some(tag) = mov(&w[4], &format!("{slot}, {c}$")).map(|m| m[1].to_string()) else { continue };
        if mov(&w[5], &format!(r"{a}, qword ptr \[{a} \+ 8\]$")).is_none() { continue; }
        let Some(id) = mov(&w[6], &format!("{slot}, {a}$")).map(|m| m[1].to_string()) else { continue };
        let to = |slot: &str| -> BTreeSet<i64> {
            ins[k + 7..].windows(2).filter_map(|w| {
                let r = mov(&w[0], &format!(r"(r\w+), qword ptr \[{}\]$", regex::escape(slot)))?[1].to_string();
                parse_int(&mov(&w[1], &format!(r"qword ptr \[rbx \+ (0x[0-9a-f]+)\], {r}$"))?[1])
            }).collect()
        };
        let (tag, id) = (to(&tag), to(&id));
        hits.extend(id.into_iter().filter(|i| tag.contains(&(i - 8))));
    }
    let id = one(hits, "reply_ref_id (the reference's message id in the preview)")?;
    if writes(ins, id) != 1 || writes(ins, id - 8) != 1 { miss!("reply_ref_id: {id:#x} is written more than once"); }
    Ok(id)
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

    const QUOTE: [&str; 11] = ["mov rax, qword ptr [rax + 0x218]", "test rax, rax", "je 0x9", "mov rcx, qword ptr [rax]", "mov qword ptr [rsp + 0x78], rcx",
                               "mov rax, qword ptr [rax + 8]", "mov qword ptr [rsp + 0x60], rax",
                               "mov rcx, qword ptr [rsp + 0x78]", "mov qword ptr [rbx + 0x10], rcx",
                               "mov rcx, qword ptr [rsp + 0x60]", "mov qword ptr [rbx + 0x18], rcx"];

    #[test]
    fn the_reference_is_followed_into_the_preview() {
        assert_eq!(reference(&code(&QUOTE)), Ok(0x18));
        for (i, other) in [(1, "test rcx, rcx"), (5, "mov rax, qword ptr [rax + 0x10]"), (8, "mov qword ptr [rbx + 0x20], rcx"),
                           (9, "mov rcx, qword ptr [rsp + 0x68]"), (10, "mov qword ptr [rcx + 0x18], rcx")] {
            let mut f = QUOTE;
            f[i] = other;
            assert!(reference(&code(&f)).is_err(), "{other}");
        }
        let twice = [&QUOTE[..], &["mov qword ptr [rbx + 0x18], rdx"]].concat();
        assert!(reference(&code(&twice)).is_err(), "a second write");
    }

    #[test]
    fn a_released_arc_is_the_name() {
        let f = ["mov rax, qword ptr [rbx + 0x110]", "test rax, rax", "je 0x5", "lock dec qword ptr [rax]", "mov rax, qword ptr [rbx + 0x100]", "dec qword ptr [rax]"];
        let mut ins = code(&f);
        ins[3] = Ins { address: 3, size: 1, mnemonic: "lock dec".into(), op_str: "qword ptr [rax]".into() };   // as capstone splits it
        assert_eq!(released(&ins), BTreeSet::from([0x110]));      // not the plain count at 0x100
    }

    #[test]
    fn the_words_on_the_stack_are_counted() {
        let f = ["je 0x1", "sub rsp, 8", "push rax", "push rcx", "call 0x100", "add rsp, 0x18"];
        assert_eq!(stack_words(&code(&f), 0x100), Some(2));
        let mut other = f;
        other[5] = "add rsp, 0x20";
        assert_eq!(stack_words(&code(&other), 0x100), None);
    }
}
