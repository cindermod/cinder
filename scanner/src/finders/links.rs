//! Phoenix's own link opener (platform/linux/open.cpp): on Wayland it asks the compositor for an
//! activation token first, so the browser comes to the front. Only cinder-scan looks for it
//! (LINUX_RUST_ONLY). And its handler for a discord:// link (runtime/ui/navigate.cpp).
//!
//!   open_url  gpui's App::open_url(&App (rdi), text (rsi), length (rdx)), which answers nothing.
//!
//! Chain: "org.freedesktop.portal.OpenURI" -> the functions that name it -> the tasks calling them ->
//! the one that asks for the method "OpenURI" (the other two open folders and files) -> its vtable ->
//! what starts it -> the callers of that -> the one that is a function of the platform's vtable, the
//! same one clipboard_write goes through -> the small function that takes App's `Rc<dyn Platform>`, from
//! where clipboard_write takes it, and jumps to that slot, leaving the text as it came.
//!
//!   deep_link_open  open(text (rdi), length (rsi), &mut App (rdx)), as sym_deep_link_open (phxpatch.py) on
//!                   Windows: it takes the active window from App and hands the link to the dispatcher.
//!
//! Chain: "deep link: nothing in the app" -> the dispatcher -> its callers -> the one whose GOT slot the
//! launch handler ("a background launch: the app stays") loads, to call it once per link.
use super::clipboard::{self, wrapper};
use super::util::{esc, hex, le32, one, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

const PORTAL: &str = "org.freedesktop.portal.OpenURI";
const METHOD: &str = "OpenURI";
const SLOTS: u64 = 0x400;   // the platform's vtable ends before this
const DISPATCHER: &str = "deep link: nothing in the app";
const LAUNCH: &str = "a background launch: the app stays";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "open_url" => open_url(s),
        "deep_link_open" => deep_link_open(s),
        _ => Err(Miss::Error(format!("links has no {name}"))),
    }
}

fn open_url(s: &Scan) -> R<u64> {
    let callers = |f: u64| -> BTreeSet<u64> { s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect() };
    let tasks: BTreeSet<u64> = s.string_funcs(PORTAL).into_iter().flat_map(callers).collect();
    let task = one(s.string_funcs(METHOD).into_iter().filter(|f| tasks.contains(f)), "the task that opens a link")?;
    // A task's vtable is {drop, size, align, poll}.
    let vtable = one(s.qword_hits(task), "the pointer to the task that opens a link")? - 0x18;
    let start = one(s.refs(vtable).into_iter().filter_map(|r| s.lx_fn(r)).map(|f| f.0), "what starts that task")?;
    let p = clipboard::platform(s)?;
    let slots: BTreeSet<u64> = callers(start).into_iter().flat_map(callers).flat_map(|f| s.qword_hits(f))
        .filter(|a| (p.vtable + 0x18..p.vtable + SLOTS).contains(a)).collect();
    let off = one(slots, "the platform's open_url")? - p.vtable;
    let jumps = s.lx_scan(&(r"\xff[\xa0-\xa3]".to_string() + &esc(&le32(off as i64, "open_url slot")?)), Some(0x40), None);
    let mut wrappers = Vec::new();
    for &f in jumps.keys() {
        if wrapper(&s.lx_body(f, None)?, off, "rdi") == Some(p.in_app) { wrappers.push(f); }
    }
    one(wrappers, "App::open_url")
}

fn deep_link_open(s: &Scan) -> R<u64> {
    let dispatcher = one(s.string_funcs(DISPATCHER), "the deep link dispatcher")?;
    let launch = one(s.string_funcs(LAUNCH), "the launch handler")?;
    let callers: BTreeSet<u64> = s.lx_callers(dispatcher).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
    // Called directly, or through its GOT slot, which the handler keeps in a register for all its links.
    let direct: BTreeSet<u64> = s.lx_direct(&s.lx_body(launch, None)?).into_iter().collect();
    let used = |f: u64| direct.contains(&f)
        || s.qword_hits(f).into_iter().flat_map(|slot| s.refs(slot)).any(|r| s.lx_fn(r).is_some_and(|g| g.0 == launch));
    let open = one(callers.into_iter().filter(|&f| used(f)), "what the launch handler opens a link with")?;
    let Some((b, e)) = s.lx_fn(open) else { miss!("deep_link_open {open:#x}: no function") };
    if e - b > 0x200 || !hands_on(&s.lx_body(open, None)?, dispatcher) {
        miss!("deep_link_open {open:#x} ({:#x} bytes) does not hand (text, length, App) to the dispatcher", e - b);
    }
    Ok(open)
}

/// (text: rdi, length: rsi, App: rdx) -> dispatcher(window, text: rsi, length: rdx, 0: ecx, App: r8).
fn hands_on(ins: &[Ins], dispatcher: u64) -> bool {
    let Some(k) = ins.iter().position(|x| x.mnemonic == "call" && x.op_str == hex(dispatcher)) else { return false };
    let Some(first) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let kept = |arg: &str| ins[..first].iter().filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(&format!(r"(rbx|rbp|r1[2-5]), {arg}$"), &x.op_str).map(|m| m[1].to_string()));
    let (Some(text), Some(len), Some(app)) = (kept("rdi"), kept("rsi"), kept("rdx")) else { return false };
    let args = &ins[k.saturating_sub(8)..k];
    let has = |m: &str, ops: String| args.iter().any(|x| x.mnemonic == m && x.op_str == ops);
    has("mov", format!("rsi, {text}")) && has("mov", format!("rdx, {len}")) && has("mov", format!("r8, {app}")) && has("xor", "ecx, ecx".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2.0.102204's, the same on 2.0.102335.
    const OPEN: &[&str] = &["push r15", "push r14", "push r12", "push rbx", "sub rsp, 0x78", "mov rbx, rdx", "mov r14, rsi", "mov r15, rdi",
        "lea r12, [rsp + 8]", "mov rdi, r12", "mov rsi, rdx", "call 0x1000", "cmp dword ptr [r12], 2", "je 0x40", "lea rdi, [rsp + 0x40]",
        "mov rsi, r15", "mov rdx, r14", "xor ecx, ecx", "mov r8, rbx", "call 0x2000", "ret"];

    fn with(at: usize, line: &str) -> Vec<Ins> {
        let mut l = OPEN.to_vec();
        l[at] = line;
        l.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn a_link_is_handed_to_the_dispatcher() {
        assert!(hands_on(&with(0, OPEN[0]), 0x2000));
        assert!(!hands_on(&with(0, OPEN[0]), 0x3000));             // calls something else
        assert!(!hands_on(&with(15, "mov rsi, r14"), 0x2000));     // another argument's text
        assert!(!hands_on(&with(17, "mov ecx, 1"), 0x2000));       // another kind of link
        assert!(!hands_on(&with(5, "mov rbx, rcx"), 0x2000));      // App is another argument
    }
}
