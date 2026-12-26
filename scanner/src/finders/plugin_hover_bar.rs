//! ShowAllMessageButtons: the message hover bar's render(&props, window, bool) and where its props
//! keep the extra buttons.
//!
//! Two functions name their elements "msg-bar-<message>": the render, and the bar with only a delete
//! button, which the render ends in when the props' flag for it is set. The extra buttons are the
//! props' one Vec<u8> the render walks: its end is the pointer plus the length, unscaled (the other
//! Vec it walks holds elements of 0xf0 bytes).
use super::plugins::kept;
use super::util::{one, parse_int, rmatch, Fields, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn render(s: &Scan) -> R<u64> { Ok(find(s)?.0) }

pub fn fields(s: &Scan) -> R<Fields> {
    let f = find(s)?;
    Ok(vec![("hover_bar_extra_kinds".into(), f.1.kinds), ("hover_bar_delete_only".into(), f.1.delete_only)])
}

#[derive(Debug, PartialEq, Clone, Copy)]
struct Layout { kinds: i64, delete_only: i64 }

fn find(s: &Scan) -> R<Arc<(u64, Layout)>> {
    s.memo("plugins: hover bar", || {
        // the text is a piece of a format string: the code refers to its length byte, just before it
        let named: BTreeSet<u64> = s.strings("msg-bar-").into_iter().flat_map(|at| [at, at - 1])
            .flat_map(|at| s.refs(at)).filter_map(|r| s.lx_fn(r)).map(|f| f.0).collect();
        let mut hits = Vec::new();
        for &f in &named {
            let ins = s.lx_body(f, None)?;
            for &other in named.iter().filter(|&&o| o != f) {
                if let Some(l) = layout(&ins, other) { hits.push((f, l)); }
            }
        }
        if hits.len() != 1 { miss!("hover_bar_render: expected 1 render, found {} of {} naming msg-bar-", hits.len(), named.len()); }
        Ok(hits[0])
    })
}

/// The props' fields, when `ins` is a render that ends in `delete_bar` for the delete-only flag.
fn layout(ins: &[Ins], delete_bar: u64) -> Option<Layout> {
    let me = kept(ins, "rdi")?;
    let field = |x: &Ins, p: &str| rmatch(p, &x.op_str).filter(|m| m[2] == me || &m[2] == "rdi").and_then(|m| parse_int(&m[3]));
    let k = ins.iter().take(24).position(|x| x.mnemonic == "cmp" && field(x, r"(byte) ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0$").is_some())?;
    let delete_only = field(&ins[k], r"(byte) ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0$")?;
    // set: straight on, the frame undone and off to the other bar
    let je = ins.get(k + 1).filter(|x| x.mnemonic == "je")?;
    let past = parse_int(&je.op_str)? as u64;
    ins.iter().skip(k + 2).take_while(|x| x.address < past).find(|x| x.mnemonic == "jmp" && parse_int(&x.op_str) == Some(delete_bar as i64))?;
    let load = r"(r\w+), qword ptr \[(r\w+) \+ (0x[0-9a-f]+|\d+)\]$";
    let kinds = ins.windows(3).filter_map(|w| {
        if w[0].mnemonic != "mov" || w[1].mnemonic != "mov" || w[2].mnemonic != "add" { return None; }
        let (a, b) = (field(&w[0], load)?, field(&w[1], load)?);
        let (p, n) = (w[0].op_str.split(',').next()?, w[1].op_str.split(',').next()?);
        (b == a + 8 && w[2].op_str == format!("{n}, {p}")).then_some(a)
    });
    let kinds = one(kinds, "kinds").ok()?;
    (kinds >= 8).then_some(Layout { kinds, delete_only })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::each_change_refused;

    const RENDER: [&str; 11] = [
        "mov r12, rsi", "mov rbx, rdi", "cmp byte ptr [rdi + 0x6c], 0", "je 0x7", "mov rdi, rbx", "pop rbx", "jmp 0x1000",
        "call 0x500", "mov rax, qword ptr [rbx + 0x20]", "mov rcx, qword ptr [rbx + 0x28]", "add rcx, rax",
    ];

    #[test]
    fn the_props_layout() {
        assert_eq!(layout(&super::super::plugins::tests::code(&RENDER), 0x1000), Some(Layout { kinds: 0x20, delete_only: 0x6c }));
        each_change_refused(&RENDER, &[
            (1, "mov rbx, rsi"),                                // not the props
            (2, "cmp byte ptr [rsi + 0x6c], 0"),
            (2, "cmp byte ptr [rdi + 0x6c], 1"),
            (3, "jne 0x7"),                                     // the other way round
            (6, "jmp 0x2000"),                                  // another function
            (9, "mov rcx, qword ptr [rbx + 0x30]"),             // not a Vec's length
            (9, "mov rcx, qword ptr [r14 + 0x28]"),
            (10, "add rcx, rdx"),
        ], |c| layout(c, 0x1000).is_some());
    }

    #[test]
    fn two_byte_lists_are_no_answer() {
        let two = [&RENDER[..], &["mov rax, qword ptr [rbx + 0x40]", "mov rcx, qword ptr [rbx + 0x48]", "add rcx, rax"]].concat();
        assert_eq!(layout(&super::super::plugins::tests::code(&two), 0x1000), None);
    }
}
