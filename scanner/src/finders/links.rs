//! Phoenix's own link opener (platform/linux/open.cpp): on Wayland it asks the compositor for an
//! activation token first, so the browser comes to the front. Only cinder-scan looks for it
//! (LINUX_RUST_ONLY).
//!
//!   open_url  gpui's App::open_url(&App (rdi), text (rsi), length (rdx)), which answers nothing.
//!
//! Chain: "org.freedesktop.portal.OpenURI" -> the functions that name it -> the tasks calling them ->
//! the one that asks for the method "OpenURI" (the other two open folders and files) -> its vtable ->
//! what starts it -> the callers of that -> the one that is a function of the platform's vtable, the
//! same one clipboard_write goes through -> the small function that takes App's `Rc<dyn Platform>`, from
//! where clipboard_write takes it, and jumps to that slot, leaving the text as it came.
use super::clipboard::{self, wrapper};
use super::util::{esc, le32, one, Miss, Scan, R};
use std::collections::BTreeSet;

const PORTAL: &str = "org.freedesktop.portal.OpenURI";
const METHOD: &str = "OpenURI";
const SLOTS: u64 = 0x400;   // the platform's vtable ends before this

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name != "open_url" { return Err(Miss::Error(format!("links has no {name}"))); }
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
