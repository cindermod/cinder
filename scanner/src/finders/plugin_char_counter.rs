//! CharacterCounter: Phoenix's own counter in the message box, which it shows near the limit only.
//!
//!   - char_counter_props: props(&mut out, text, len, max) counts the text's UTF-16 units and fills what
//!     the counter shows, or writes kind 2 (none). Its fields are read from its stores and checked
//!     against what the render reads.
//!   - char_counter_render: render(&props, ...), which writes the number left.
//!   - char_counter_number: number(&mut String, &i64), the text of that number, the render's first call.
//!     Phoenix inlines SmolStr::new on Linux, so the plugin changes this String ({capacity, pointer,
//!     length}, 19 bytes or 20 of room) instead.
//!
//! The message box's counter is the one whose host names "char-count-host" and is given props by the
//! function above (the other text boxes have a smaller one, without the Nitro offer).
use super::plugins::kept;
use super::util::{one, parse_int, rmatch, Fields, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

struct Counter { props: u64, render: u64, number: u64, at: Offsets }

#[derive(Debug, PartialEq, Clone, Copy)]
struct Offsets { remaining: i64, upsell: i64, max: i64, count: i64, flair: i64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let c = find(s)?;
    Ok(match name { "char_counter_props" => c.props, "char_counter_render" => c.render, _ => c.number })
}

pub fn fields(s: &Scan) -> R<Fields> {
    let at = find(s)?.at;
    Ok(vec![
        ("char_counter_remaining".into(), at.remaining), ("char_counter_max".into(), at.max), ("char_counter_count".into(), at.count),
        ("char_counter_flair".into(), at.flair), ("char_counter_upsell".into(), at.upsell),
    ])
}

fn find(s: &Scan) -> R<Arc<Counter>> {
    s.memo("plugins: character counter", || {
        let mut pairs = Vec::new();   // (host, props, offsets)
        for host in s.string_funcs("char-count-host") {
            for (b, e) in s.lx_callers(host).into_iter().filter_map(|at| s.lx_fn(at)).collect::<BTreeSet<_>>() {
                for f in s.lx_direct(&s.disasm(b, e)?).into_iter().collect::<BTreeSet<_>>() {
                    if !s.lx_fn(f).is_some_and(|(b, e)| b == f && e - b <= 0x200) { continue; }
                    if let Some(at) = props_stores(&s.lx_body(f, None)?) { pairs.push((host, f, at)); }
                }
            }
        }
        if pairs.len() != 1 { miss!("char_counter_props: expected 1 message box counter, found {}", pairs.len()); }
        let (host, props, at) = pairs[0];
        let named = s.string_funcs("length-count-value");
        let mut near = BTreeSet::from([host]);
        for _ in 0..3 {
            for f in near.clone() { near.extend(s.lx_direct(&s.lx_body(f, None)?).into_iter().filter(|&f| s.lx_fn(f).is_some_and(|r| r.0 == f))); }
            if near.iter().any(|f| named.contains(f)) { break; }
        }
        let render = one(near.intersection(&named).copied(), "char_counter_render")?;
        let Some(number) = number_call(&s.lx_body(render, None)?, at) else {
            miss!("char_counter_render: {render:#x} does not read the props the way {props:#x} fills them");
        };
        if !is_number(&s.lx_body(number, None)?) { miss!("char_counter_number: {number:#x} is another function"); }
        Ok(Counter { props, render, number, at })
    })
}

/// Where props(out, text, len, max) stores what it counted.
fn props_stores(ins: &[Ins]) -> Option<Offsets> {
    let (out, max) = (kept(ins, "rdi")?, kept(ins, "rcx")?);
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    // the arguments moved up by one for the unit counter
    for want in ["rdi, rsi", "rsi, rdx"] { ins[..call].iter().find(|x| x.mnemonic == "mov" && x.op_str == want)?; }
    let count = ins[call + 1..].iter().take(3).find_map(|x| x.op_str.strip_suffix(", rax").filter(|_| x.mnemonic == "mov"))?.to_string();
    let left = ins[call + 1..].windows(2).take(4).find_map(|w| {
        let to = w[0].op_str.strip_suffix(&format!(", {max}")).filter(|_| w[0].mnemonic == "mov")?;
        (w[1].mnemonic == "sub" && w[1].op_str == format!("{to}, rax")).then(|| to.to_string())
    })?;
    let has = |m: &str, o: &str| ins.iter().any(|x| x.mnemonic == m && x.op_str == o);
    if !has("mov", &format!("qword ptr [{out}], 2")) || !has("mov", "al, 0xff") || !has("cmp", &format!("{count}, 0x7d1")) || !has("cmp", &format!("{max}, 0x7d1")) { return None; }
    let store = |size: &str, value: &dyn Fn(&str) -> bool| one(ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| {
        let m = rmatch(r"(\w+) ptr \[(\w+) \+ (0x[0-9a-f]+|\d+)\], (\w+)$", &x.op_str)?;
        (m[1] == *size && m[2] == out && value(&m[4])).then(|| parse_int(&m[3])).flatten()
    }), "a store").ok();
    Some(Offsets {
        remaining: store("qword", &|v| v == left)?, max: store("qword", &|v| v == max)?, count: store("qword", &|v| v == count)?,
        upsell: store("byte", &|v| v == "al")?, flair: store("byte", &|v| v != "al")?,
    })
}

/// The render's first call, when it is handed what is left, and the render reads the other fields where
/// the props have them.
fn number_call(ins: &[Ins], at: Offsets) -> Option<u64> {
    let me = kept(ins, "rdi")?;
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    let is_me = |r: &str| r == me || r == "rdi";
    let left = ins[..call].iter().filter(|x| x.mnemonic == "mov").find_map(|x| {
        let m = rmatch(r"(r\w+), qword ptr \[(r\w+) \+ (0x[0-9a-f]+|\d+)\]$", &x.op_str)?;
        (is_me(&m[2]) && parse_int(&m[3]) == Some(at.remaining)).then(|| m[1].to_string())
    })?;
    // number(out, &left): out is where the String's pointer and length are taken from right after
    if !ins[..call].iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("qword ptr [rsi], {left}")) { return None; }
    let kind = ins[..call].iter().any(|x| x.mnemonic == "cmp" && rmatch(r"dword ptr \[(\w+)\], 1$", &x.op_str).is_some_and(|m| is_me(&m[1])))
        || ins[..call].windows(12).chain([&ins[..call]]).any(|w| w.iter().find_map(|x| rmatch(r"(e\w+), dword ptr \[(\w+)\]$", &x.op_str).filter(|m| is_me(&m[2])).map(|m| format!("{}, 1", &m[1])))
            .is_some_and(|c| w.iter().any(|x| x.mnemonic == "cmp" && x.op_str == c)));
    let field = |o: i64| format!("[{me} + {o:#x}]");
    let flair = ins.iter().any(|x| x.mnemonic == "cmp" && x.op_str == format!("byte ptr {}, 0", field(at.flair)));
    let used = ins.iter().filter(|x| x.mnemonic == "sub").filter_map(|x| x.op_str.split_once(", ")).any(|(max, from)| {
        from == format!("qword ptr {}", field(at.count))
            && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("{max}, qword ptr {}", field(at.max)))
    });
    let to = ins[..call].iter().rev().find(|x| x.op_str.starts_with("rdi, "))?;
    let (base, off) = match to.mnemonic.as_str() {
        "mov" => (to.op_str.strip_prefix("rdi, ")?.to_string(), 0),
        "lea" => { let m = rmatch(r"rdi, \[(rsp) \+ (0x[0-9a-f]+|\d+)\]$", &to.op_str)?; (m[1].to_string(), parse_int(&m[2])?) }
        _ => return None,
    };
    let part = |to: &str, o: i64| {
        ins[call + 1..].iter().take(3).any(|x| x.mnemonic == "mov" && rmatch(&format!(r"{to}, qword ptr \[{base} \+ (0x[0-9a-f]+|\d+)\]$"), &x.op_str)
            .and_then(|m| parse_int(&m[1])) == Some(off + o))
    };
    let string = part("rsi", 8) && part("rdx", 0x10);
    (kind && flair && used && string).then(|| parse_int(&ins[call].op_str)).flatten().map(|v| v as u64)
}

/// number(&mut String, &i64): 19 bytes of room, 20 and a '-' for a negative one.
fn is_number(ins: &[Ins]) -> bool {
    let Some(out) = kept(ins, "rdi") else { return false };
    let has = |m: &str, p: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(p, &x.op_str).is_some());
    has("mov", r"r\w+, qword ptr \[rsi\]$") && has("mov", "esi, 0x13$") && has("mov", "esi, 0x14$") && has("mov", r"byte ptr \[r\w+\], 0x2d$") && has("neg", r"r\w+$")
        && has("mov", &format!(r"qword ptr \[{out} \+ 0x10\], r\w+$")) && has("movups", &format!(r"xmmword ptr \[{out}\], xmm\d$"))
        && has("mov", &format!("rax, {out}$"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    const PROPS: [&str; 20] = [
        "mov r14, rcx", "mov rbx, rdi", "mov rdi, rsi", "mov rsi, rdx", "call 0x500", "mov r15, rax", "mov r12, r14", "sub r12, rax",
        "cmp r15, 0x7d1", "cmp r14, 0x7d1", "mov al, 0xff", "mov qword ptr [rbx], r13", "mov qword ptr [rbx + 8], r12",
        "mov byte ptr [rbx + 0x28], al", "mov qword ptr [rbx + 0x30], r14", "mov qword ptr [rbx + 0x38], r15", "mov byte ptr [rbx + 0x40], bpl",
        "jmp 0x13", "mov qword ptr [rbx], 2", "ret ",
    ];
    const AT: Offsets = Offsets { remaining: 8, upsell: 0x28, max: 0x30, count: 0x38, flair: 0x40 };

    #[test]
    fn the_props_fields_come_from_their_stores() {
        assert_eq!(props_stores(&code(&PROPS)), Some(AT));
        each_change_refused(&PROPS, &[
            (0, "mov r14, r8"), (2, "mov rdi, rdx"), (5, "nop "), (7, "sub r12, rcx"), (8, "cmp r15, 0x7d2"), (10, "mov al, 2"),
            (12, "mov qword ptr [rbx + 8], r13"), (13, "mov byte ptr [rbx + 0x28], 0xff"), (14, "mov qword ptr [r12 + 0x30], r14"),
            (18, "mov qword ptr [rbx], 1"),
        ], |c| props_stores(c).is_some());
    }

    const RENDER: [&str; 12] = [
        "mov rbx, rdi", "cmp dword ptr [rdi], 1", "mov r12, qword ptr [rbx + 8]", "mov qword ptr [rsi], r12", "mov rdi, r15", "call 0x1000",
        "mov rsi, qword ptr [r15 + 8]", "mov rdx, qword ptr [r15 + 0x10]", "call 0x500", "cmp byte ptr [rbx + 0x40], 0",
        "mov r13, qword ptr [rbx + 0x30]", "sub r13, qword ptr [rbx + 0x38]",
    ];

    #[test]
    fn the_render_reads_the_same_fields() {
        assert_eq!(number_call(&code(&RENDER), AT), Some(0x1000));
        let mut other = RENDER;   // the kind through a register, as 2.0.101989 has it
        other[1] = "mov ecx, dword ptr [rdi]";
        other[4] = "cmp ecx, 1";
        assert_eq!(number_call(&code(&other), AT), None);   // no String to write to
        let mut other: Vec<&str> = other.to_vec();
        other.insert(5, "lea rdi, [rsp + 0x90]");
        (other[7], other[8]) = ("mov rsi, qword ptr [rsp + 0x98]", "mov rdx, qword ptr [rsp + 0xa0]");
        assert_eq!(number_call(&code(&other), AT), Some(0x1000));
        each_change_refused(&RENDER, &[
            (0, "mov rbx, rsi"), (1, "cmp dword ptr [rdi], 2"), (2, "mov r12, qword ptr [rbx + 0x10]"), (3, "mov qword ptr [rsi], r13"),
            (6, "mov rsi, qword ptr [r15]"), (7, "mov rdx, qword ptr [r15 + 0x18]"), (9, "cmp byte ptr [rbx + 0x41], 0"),
            (10, "mov r13, qword ptr [rbx + 0x20]"), (11, "sub r13, qword ptr [rbx + 0x48]"),
        ], |c| number_call(c, AT).is_some());
    }

    const NUMBER: [&str; 9] = [
        "mov rbx, rdi", "mov r14, qword ptr [rsi]", "mov esi, 0x13", "mov esi, 0x14", "mov byte ptr [rax], 0x2d", "neg r14",
        "mov qword ptr [rbx + 0x10], rdi", "movups xmmword ptr [rbx], xmm0", "mov rax, rbx",
    ];

    #[test]
    fn the_number_text() {
        let gone: Vec<(usize, &str)> = (0..NUMBER.len()).map(|i| (i, "nop ")).collect();
        each_change_refused(&NUMBER, &gone, is_number);
    }
}
