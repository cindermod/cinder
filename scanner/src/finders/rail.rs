//! The server list's own list, whose items have remembered heights. For platform/linux/rail_heights.cpp. cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). The same code on 2.0.101686 and 2.0.101989.
//!
//!   - rail_render: RailView's render, `(out: rdi, RailView: rsi, window: rdx, cx: rcx)`: the one function that names both
//!     "rail-list" and "rail-scroll". 2.0.102305 has no use for the window there and leaves it out, so cx is in rdx.
//!   - rail_render_cx: which argument cx is, counted from 0; only in the map where it isn't the usual 3. The runtime then
//!     takes the window from the list's items (ui_site_rail_item), so they have to get both on the stack.
//!   - rail_remeasure: gpui's `ListState::remeasure(&self)`, which forgets every item's height. The server list calls it
//!     when Discord's density setting changed, which the function naming "rail-measured-density" sees to:
//!     `lea rdi, [RailView + a]; call`, there `add rdi, b; jmp`.
//!   - rail_list: a + b, the ListState in the RailView: a pointer to {counts, RefCell flag +0x10, state}. rail_render
//!     has to use the same one.
use super::layout::family;
use super::sites;
use super::util::{one, parse_int, rmatch, Fields, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::sync::Arc;

pub struct Rail { render: u64, remeasure: u64, list: u64, cx: i64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let r = find(s)?;
    Ok(if name == "rail_render" { r.render } else { r.remeasure })
}

pub fn fields(s: &Scan) -> R<Fields> {
    let r = find(s)?;
    let mut out: Fields = vec![("rail_list".into(), r.list as i64)];
    if r.cx != 3 { out.push(("rail_render_cx".into(), r.cx)); }
    Ok(out)
}

fn find(s: &Scan) -> R<Arc<Rail>> { s.memo("rail", || search(s)) }

fn search(s: &Scan) -> R<Rail> {
    let density = one(s.string_funcs("rail-measured-density"), "the server list's density check")?;
    let (b, e) = s.func_of(density)?;
    let ins = s.disasm(b, e)?;
    let mut hits = Vec::new();
    for w in ins.windows(2) {
        let (Some(at), true) = ((w[0].mnemonic == "lea").then(|| rmatch(r"^rdi, \[r\w+ \+ (0x[0-9a-f]+)\]$", &w[0].op_str)
            .and_then(|m| parse_int(&m[1]))).flatten(), w[1].mnemonic == "call") else { continue };
        if let Some((f, inner)) = parse_int(&w[1].op_str).and_then(|f| remeasure(s, f as u64)) { hits.push((f, at as u64 + inner)); }
    }
    let (remeasure, list) = one(hits, "ListState::remeasure")?;
    let mut funcs = s.string_funcs("rail-list");
    let scroll = s.string_funcs("rail-scroll");
    funcs.retain(|f| scroll.contains(f));
    let render = one(funcs, "the server list's render")?;
    let (b, e) = s.func_of(render)?;
    let field = format!(" + {list:#x}]");
    let ins = s.disasm(b, e)?;
    if b != render || !ins.iter().any(|x| x.op_str.ends_with(&field)) {
        miss!("the server list's render doesn't use the list at {list:#x}");
    }
    let Some(cx) = cx_arg(&ins) else { miss!("the server list's render {render:#x} doesn't start by reading the App from its Context") };
    if cx != 3 {
        // Without the items nobody asks them for a window.
        if let Ok(item) = sites::symbol(s, "ui_site_rail_item") {
            if !gets_window(&s.lx_body(item, None)?) { miss!("the server list's item {item:#x} doesn't get the window and the Context as its last arguments"); }
        }
    }
    Ok(Rail { render, remeasure, list, cx })
}

/// Which argument is the Context: the render's first call gets the App, the Context's first field, straight from it
/// (`mov rdi, qword ptr [rcx]`, or rdx where there is no window).
fn cx_arg(ins: &[Ins]) -> Option<i64> {
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    let set = |reg: &str| ins[..call].iter().rposition(|x| x.op_str.split(", ").next().and_then(family).is_some_and(|f| f.0 == reg)
        && !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push"));
    let at = set("rdi")?;
    let (reg, n) = match ins[at].op_str.as_str() {
        "rdi, qword ptr [rcx]" => ("rcx", 3),
        "rdi, qword ptr [rdx]" => ("rdx", 2),
        _ => return None,
    };
    (ins[at].mnemonic == "mov" && set(reg).is_none_or(|k| k > at)).then_some(n)
}

/// Whether a function gets the window and the Context as its first two arguments on the stack: its first call gets the App
/// from the second (`mov rdx, [rsp + frame + 0x10]; mov rdi, [rdx]`), and it reads the first one too.
fn gets_window(ins: &[Ins]) -> bool {
    let mut frame = 0;
    let mut first = 0;
    for (k, x) in ins.iter().enumerate() {
        match x.mnemonic.as_str() {
            "push" => frame += 8,
            "sub" if x.op_str.starts_with("rsp, ") => { frame += parse_int(&x.op_str[5..]).unwrap_or(0); first = k + 1; break; }
            _ => return false,
        }
    }
    let Some(call) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let arg = |n: i64| format!("qword ptr [rsp + {:#x}]", frame + 8 + 8 * n);
    let Some(app) = ins[first..call].iter().rev().find(|x| x.op_str.starts_with("rdi, ") && x.mnemonic == "mov") else { return false };
    let Some(cx) = rmatch(r"rdi, qword ptr \[(r\w+)\]$", &app.op_str).map(|m| m[1].to_string()) else { return false };
    ins[first..call].iter().rev().skip_while(|x| x.address != app.address).skip(1)
        .find(|x| x.op_str.split(", ").next().and_then(family).is_some_and(|f| f.0 == cx) && !matches!(x.mnemonic.as_str(), "cmp" | "test"))
        .is_some_and(|x| x.mnemonic == "mov" && x.op_str.ends_with(&arg(1)))
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&arg(0)) && !x.op_str.starts_with("qword"))
}

/// `add rdi, n; jmp f`, f (through more jumps) starting with the check that the RefCell isn't borrowed: (f, n).
fn remeasure(s: &Scan, f: u64) -> Option<(u64, u64)> {
    let ins = s.disasm(f, f + 0x10).ok()?;
    let n = (ins.first()?.mnemonic == "add").then(|| ins[0].op_str.strip_prefix("rdi, ").and_then(parse_int)).flatten()?;
    let jump = |x: &crate::dis::Ins| (x.mnemonic == "jmp").then(|| parse_int(&x.op_str)).flatten().map(|t| t as u64);
    let mut to = jump(ins.get(1)?)?;
    for _ in 0..3 {
        match s.disasm(to, to + 8).ok()?.first().and_then(jump) { Some(next) => to = next, None => break }
    }
    let head = s.disasm(to, to + 0x20).ok()?;
    let rc = head.iter().take(6).find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_suffix(", qword ptr [rdi]")).flatten())?;
    let check = head.iter().position(|x| x.mnemonic == "cmp" && x.op_str == format!("qword ptr [{rc} + 0x10], 0"))?;
    (head.get(check + 1)?.mnemonic == "jne").then_some((to, n as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &str) -> Vec<Ins> {
        lines.lines().enumerate().map(|(k, l)| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: k as u64, size: 1, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }
    fn cx(lines: &str) -> Option<i64> { cx_arg(&code(lines)) }

    #[test]
    fn the_context_is_what_the_first_call_gets_the_app_from() {
        // 2.0.102253, and 2.0.102305 without the window.
        let old = "push rbx\nsub rsp, 0x788\nmov qword ptr [rsp + 0x28], rdx\nmov qword ptr [rsp + 0x120], rdi\n\
            mov qword ptr [rsp + 0x18], rcx\nmov rdi, qword ptr [rcx]\ncall 0x100\nmov rdi, qword ptr [rdx]\ncall 0x200";
        assert_eq!(cx(old), Some(3));
        let new = "push rbx\nmov qword ptr [rsp + 0x10], rdi\nmov qword ptr [rsp + 0x18], rdx\nmov rdi, qword ptr [rdx]\ncall 0x100";
        assert_eq!(cx(new), Some(2));
        assert_eq!(cx(&new.replace("[rdx]", "[rsi]")), None);
        assert_eq!(cx(&new.replace("push rbx", "mov edx, 1")), None);          // no argument any more
        assert_eq!(cx(&new.replace("[rdx]", "[rdx + 8]")), None);
        assert_eq!(cx("mov rdi, qword ptr [rcx]\nmov rdi, rbx\ncall 0x100"), None);
        assert_eq!(cx("mov rdi, qword ptr [rcx]"), None);
    }

    #[test]
    fn an_item_gets_the_window_and_the_context_on_the_stack() {
        // 2.0.102305, shortened: 0x30 for the registers, 0xd88 for its own, 8 for where it returns to.
        let item = "push rbp\npush r15\npush r14\npush r13\npush r12\npush rbx\nsub rsp, 0xd88\nmov r14, rsi\nmov rdx, qword ptr [rsp + 0xdc8]\n\
            mov rcx, qword ptr [rax + 4]\nmov rdi, qword ptr [rdx]\nmov bl, 1\ncall 0x100\nmov rbx, qword ptr [rsp + 0xdc0]\nret";
        assert!(gets_window(&code(item)));
        assert!(!gets_window(&code(&item.replace("0xdc8", "0xdd0"))));                    // one argument more in front
        assert!(!gets_window(&code(&item.replace("0xdc8", "0xdc0"))));                    // one less: that is the Context
        assert!(!gets_window(&code(&item.replace("rbx, qword ptr [rsp + 0xdc0]", "rbx, rax"))));   // the window is not used
        assert!(!gets_window(&code(&item.replace("mov rcx, qword ptr [rax + 4]", "mov rdx, qword ptr [rax + 4]"))));
        assert!(!gets_window(&code(&item.replace("push rbx\n", ""))));
        assert!(!gets_window(&code("mov rdi, qword ptr [rdx]\ncall 0x100")));
    }
}
