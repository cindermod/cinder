//! The server list's own list, whose items have remembered heights. For ui/rail_heights.cpp. cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). The same code on 2.0.101686 and 2.0.101989.
//!
//!   - rail_render: RailView's render, `(out: rdi, RailView: rsi, window: rdx, cx: rcx) -> out`: the one function that names
//!     both "rail-list" and "rail-scroll".
//!   - rail_render_direct: the same function since 2.0.102305, `(RailView: rdi, window: rsi, cx: rdx) -> what it made`. A
//!     name of its own, because the hook has other arguments: an older Cinder would take the window for the RailView. A
//!     build has one of the two. `form` reads from the code which argument is what, and any other mix is an error.
//!   - rail_remeasure: gpui's `ListState::remeasure(&self)`, which forgets every item's height. The server list calls it
//!     when Discord's density setting changed, which the function naming "rail-measured-density" sees to:
//!     `lea rdi, [RailView + a]; call`, there `add rdi, b; jmp`.
//!   - rail_list: a + b, the ListState in the RailView: a pointer to {counts, RefCell flag +0x10, state}. rail_render
//!     has to use the same one.
use super::layout::family;
use super::util::{one, parse_int, rmatch, rsearch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct Rail { render: u64, remeasure: u64, list: u64, direct: bool }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let r = find(s)?;
    match name {
        "rail_remeasure" => Ok(r.remeasure),
        "rail_render" if r.direct => Err(Miss::Absent("rail_render: it returns what it makes: see rail_render_direct".into())),
        "rail_render_direct" if !r.direct => Err(Miss::Absent("rail_render_direct: it writes to its first argument: see rail_render".into())),
        _ => Ok(r.render),
    }
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("rail_list".into(), find(s)?.list as i64)]) }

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
    if b != render { miss!("the server list's render {render:#x} isn't the start of a function"); }
    let direct = match form(&s.disasm(b, e)?, list as i64) {
        Form { view: Some(1), window: Some(2), cx: Some(3), back: Some(Back::Arg(0)) } => false,
        Form { view: Some(0), window: Some(1), cx: Some(2), back: Some(Back::Made) } => true,
        other => miss!("the server list's render {render:#x} has arguments that Cinder doesn't know: {other:?}, its list at {list:#x}"),
    };
    Ok(Rail { render, remeasure, list, direct })
}

/// What a function's code says about its arguments, counted from 0; None where it says nothing or two things.
#[derive(Debug, PartialEq)]
struct Form { view: Option<usize>, window: Option<usize>, cx: Option<usize>, back: Option<Back> }

/// What it returns: one of its arguments as it is, or what a function that it calls gave it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Back { Arg(usize), Made }

const ARGS: [&str; 4] = ["rdi", "rsi", "rdx", "rcx"];
/// No RailView is this large (less than 0xa00 bytes), and a Context has a few words. The window is: the render reads its
/// size at +0x3978, and at +0x4d98 in 2.0.102305.
const FAR: i64 = 0x2000;

/// The RailView is what the list is read from, at `list`. The window is what anything past FAR is read from. The
/// Context is what the first call gets the App from, its first field: `mov rdi, qword ptr [rcx]`.
fn form(ins: &[Ins], list: i64) -> Form {
    let homes = homes(ins);
    let (mut view, mut window) = (BTreeSet::new(), BTreeSet::new());
    for (k, x) in ins.iter().enumerate() {
        let Some(m) = rsearch(r"\[(r\w+) \+ (0x[0-9a-f]+)\]", &x.op_str).filter(|m| &m[1] != "rsp" && &m[1] != "rip") else { continue };
        let at = parse_int(&m[2]).unwrap();
        if at != list && at < FAR { continue; }
        if let Some(n) = argument(ins, &homes, k, &m[1]) { if at == list { &mut view } else { &mut window }.insert(n); }
    }
    let only = |s: BTreeSet<usize>| if s.len() == 1 { s.into_iter().next() } else { None };
    Form { view: only(view), window: only(window), cx: context(ins), back: returned(ins, &homes) }
}

/// The register that an instruction writes to, by its full name.
fn target(x: &Ins) -> Option<String> {
    if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "call") || x.mnemonic.starts_with('j') { return None; }
    x.op_str.split(", ").next().and_then(family).map(|f| f.0)
}

/// Where a function puts its arguments before its first call: (the argument, a place on the stack).
fn homes(ins: &[Ins]) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut gone = BTreeSet::new();
    for x in ins.iter().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')) {
        if x.mnemonic == "sub" && x.op_str.starts_with("rsp, ") { out.clear(); }
        if let Some((to, n)) = x.op_str.split_once(", ").filter(|_| x.mnemonic == "mov")
            .and_then(|(to, from)| Some((to, ARGS.iter().position(|a| *a == from)?))) {
            if to.starts_with("qword ptr [rsp") && !gone.contains(ARGS[n]) { out.push((n, to.to_string())); }
        }
        gone.extend(target(x));
    }
    out
}

/// Which argument `reg` holds at ins[k]: what was last written to it is the place of that argument, or in the function's
/// first lines the argument itself, and nothing else was written to that place in between.
fn argument(ins: &[Ins], homes: &[(usize, String)], k: usize, reg: &str) -> Option<usize> {
    let kept = |r: &str| matches!(r, "rbx" | "rbp" | "r12" | "r13" | "r14" | "r15");
    let mut at = k;
    loop {
        if at == 0 { return ARGS.iter().position(|a| *a == reg); }
        at -= 1;
        if ins[at].mnemonic == "call" && !kept(reg) { return None; }
        if target(&ins[at]).as_deref() == Some(reg) { break; }
    }
    let from = ins[at].op_str.strip_prefix(&format!("{reg}, ")).filter(|_| ins[at].mnemonic == "mov")?;
    if let Some((n, place)) = homes.iter().find(|h| h.1 == from) {
        let slot = place.trim_start_matches("qword ptr ");
        let writes = ins[..at].iter().filter(|x| !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "call"))
            .filter(|x| x.op_str.split_once(", ").is_some_and(|(to, _)| to.ends_with(slot))).count();
        return (writes == 1).then_some(*n);
    }
    if family(from).is_some_and(|f| f.0 == from) { argument(ins, homes, at, from) } else { None }
}

/// The same for the Context: the first call gets the App straight from its argument.
fn context(ins: &[Ins]) -> Option<usize> {
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    let set = |reg: &str| ins[..call].iter().rposition(|x| target(x).as_deref() == Some(reg));
    let at = set("rdi")?;
    let reg = rmatch(r"^rdi, qword ptr \[(r\w+)\]$", &ins[at].op_str).filter(|_| ins[at].mnemonic == "mov")?[1].to_string();
    let n = ARGS.iter().position(|a| *a == reg)?;
    set(&reg).is_none_or(|k| k > at).then_some(n)
}

/// What every `ret` gives back: `mov rax, X` right before the stack is put back. X is an argument, or a register that
/// last got what a call returned.
fn returned(ins: &[Ins], homes: &[(usize, String)]) -> Option<Back> {
    let mut out = BTreeSet::new();
    for r in (0..ins.len()).filter(|&k| ins[k].mnemonic == "ret") {
        let k = ins[..r].iter().rposition(|x| x.mnemonic != "pop" && !(x.mnemonic == "add" && x.op_str.starts_with("rsp, ")))?;
        let from = ins[k].op_str.strip_prefix("rax, ").filter(|_| ins[k].mnemonic == "mov")?;
        if let Some(n) = argument(ins, homes, k + 1, "rax") { out.insert(Back::Arg(n)); continue; }
        let made = ins[..k].iter().rposition(|x| target(x).as_deref() == Some(from))?;
        if ins[made].mnemonic != "mov" || ins[made].op_str != format!("{from}, rax") || made == 0 || ins[made - 1].mnemonic != "call" { return None; }
        out.insert(Back::Made);
    }
    if out.len() == 1 { out.into_iter().next() } else { None }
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
    fn read(lines: &str) -> Form { form(&code(lines), 0x370) }

    /// 2.0.102204's, shortened.
    const OLD: &str = "push rbx\nsub rsp, 0x1000\nmov qword ptr [rsp], 0\nsub rsp, 0x978\nmov qword ptr [rsp + 0x28], rdx\n\
        mov qword ptr [rsp + 0x10], rsi\nmov qword ptr [rsp + 0x118], rdi\nmov qword ptr [rsp + 0x18], rcx\nmov rdi, qword ptr [rcx]\n\
        call 0x100\nmov rcx, qword ptr [rax + 0x10]\nmov rax, qword ptr [rsp + 0x10]\nlea r14, [rax + 0x370]\nmov rdi, r14\ncall 0x200\n\
        mov rax, qword ptr [rsp + 0x28]\nmov edi, dword ptr [rax + 0x3978]\ncall 0x300\nmov rax, qword ptr [rsp + 0x10]\n\
        mov rax, qword ptr [rax + 0x370]\ncall 0x400\nmov rax, qword ptr [rsp + 0x118]\nadd rsp, 0x1978\npop rbx\nret";
    /// 2.0.102305's, shortened.
    const NEW: &str = "push rbx\nsub rsp, 0x1000\nmov qword ptr [rsp], 0\nsub rsp, 0x68\nmov qword ptr [rsp + 0x38], rsi\n\
        mov qword ptr [rsp + 0x10], rdi\nmov qword ptr [rsp + 0x18], rdx\nmov rdi, qword ptr [rdx]\ncall 0x100\n\
        mov rcx, qword ptr [rax + 0x10]\nmov rax, qword ptr [rsp + 0x10]\nlea rbx, [rax + 0x370]\nmov rdi, rbx\ncall 0x200\n\
        mov rax, qword ptr [rsp + 0x38]\nmov edi, dword ptr [rax + 0x4d98]\ncall 0x300\nmov rbx, rax\nlea rdi, [rsp + 0x650]\ncall 0x400\n\
        mov rax, rbx\nadd rsp, 0x1068\npop rbx\nret";

    #[test]
    fn the_code_says_which_argument_is_what() {
        assert_eq!(read(OLD), Form { view: Some(1), window: Some(2), cx: Some(3), back: Some(Back::Arg(0)) });
        assert_eq!(read(NEW), Form { view: Some(0), window: Some(1), cx: Some(2), back: Some(Back::Made) });
    }

    #[test]
    fn a_list_or_a_window_from_two_places_is_none() {
        let twice = NEW.replace("mov rax, qword ptr [rsp + 0x38]", "mov rcx, qword ptr [rsp + 0x38]\nmov rcx, qword ptr [rcx + 0x370]\nmov rax, qword ptr [rsp + 0x38]");
        assert_eq!(read(&twice).view, None);
        let twice = NEW.replace("mov rax, qword ptr [rsp + 0x38]", "mov rcx, qword ptr [rsp + 0x10]\nmov rcx, qword ptr [rcx + 0x4d98]\nmov rax, qword ptr [rsp + 0x38]");
        assert_eq!(read(&twice).window, None);
        // a place that holds something else by then, and a register that a call may have changed
        assert_eq!(read(&NEW.replace("call 0x100\n", "call 0x100\nmov qword ptr [rsp + 0x10], rax\n")).view, None);
        assert_eq!(read(&NEW.replace("lea rbx, [rax + 0x370]", "call 0x500\nlea rbx, [rax + 0x370]")).view, None);
    }

    #[test]
    fn the_context_is_what_the_first_call_gets_the_app_from() {
        assert_eq!(read(&NEW.replace("mov rdi, qword ptr [rdx]", "mov rdi, qword ptr [rbx]")).cx, None);
        assert_eq!(read(&NEW.replace("mov rdi, qword ptr [rdx]", "mov rdx, rax\nmov rdi, qword ptr [rdx]")).cx, None);
        assert_eq!(read(&NEW.replace("mov rdi, qword ptr [rdx]", "mov rdi, qword ptr [rdx + 8]")).cx, None);
        assert_eq!(read(&NEW.replace("mov rdi, qword ptr [rdx]", "mov rdi, qword ptr [rdx]\nmov rdi, rbx")).cx, None);
    }

    #[test]
    fn what_it_returns_is_an_argument_or_what_it_made() {
        assert_eq!(read(&OLD.replace("rax, qword ptr [rsp + 0x118]", "rax, qword ptr [rsp + 0x10]")).back, Some(Back::Arg(1)));
        assert_eq!(read(&OLD.replace("rax, qword ptr [rsp + 0x118]", "rax, qword ptr [rsp + 0x120]")).back, None);
        assert_eq!(read(&NEW.replace("mov rbx, rax\n", "")).back, None);
        assert_eq!(read(&NEW.replace("mov rax, rbx", "xor eax, eax")).back, None);
        assert_eq!(read(&format!("{NEW}\nmov rax, qword ptr [rsp + 0x10]\nret")).back, None);   // one way out gives something else
        // an argument kept in a register
        let kept = "push rbx\nmov rbx, rdi\nmov rdi, qword ptr [rdx]\ncall 0x100\nmov rcx, qword ptr [rbx + 0x370]\nmov rax, rbx\npop rbx\nret";
        assert_eq!((read(kept).view, read(kept).back), (Some(0), Some(Back::Arg(0))));
    }
}
