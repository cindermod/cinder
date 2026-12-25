//! Phoenix's own clipboard (platform/linux/clipboard.cpp), what its Copy items use: it needs no
//! program on Wayland or X11. Only cinder-scan looks for it (LINUX_RUST_ONLY).
//!
//!   clipboard_write     gpui's App::write_to_clipboard(&mut out (rdi), &App (rsi), &ClipboardItem
//!                       (rdx, moved)). out is a ready Task<Result<()>>: [out] = 1, [out + 8] = 0 or
//!                       the error.
//!   clipboard_item_new  ClipboardItem::new_string(&mut out (rdi), &String (rsi, moved)): a Vec of one
//!                       entry, {cap, pointer, length}, 24 bytes like the String.
//!
//! Chain: "Wayland: no input serial to own the clipboard" -> the one function with it, the Linux
//! platform's write_to_clipboard -> its slot in the platform's vtable -> the one small function that
//! only takes App's `Rc<dyn Platform>` and jumps to that slot, leaving out and item as they came ->
//! the call right before it in most of its callers, whose body has to build that Vec.
use super::util::{esc, le32, one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeMap;
use std::sync::Arc;

const NO_SERIAL: &str = "Wayland: no input serial to own the clipboard";

struct Clipboard { write: u64, item_new: u64, platform: Platform }
/// gpui's Linux platform: its vtable, and where App has its `Rc<dyn Platform>`.
#[derive(Clone, Copy)]
pub(super) struct Platform { pub vtable: u64, pub in_app: i64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let c = find(s)?;
    match name {
        "clipboard_write" => Ok(c.write),
        "clipboard_item_new" => Ok(c.item_new),
        _ => Err(Miss::Error(format!("clipboard has no {name}"))),
    }
}

fn find(s: &Scan) -> R<Arc<Clipboard>> { s.memo("clipboard", || search(s)) }

/// For the platform's other functions (links.rs).
pub(super) fn platform(s: &Scan) -> R<Platform> { Ok(find(s)?.platform) }

/// The offset of the vtable slot at `slot`: a vtable is {drop, size, align, functions...}, so the
/// first word before the slot that is no function is the alignment.
fn slot_offset(s: &Scan, slot: u64) -> R<u64> {
    let text = s.img.text.0..s.img.text.0 + s.img.text.1;
    for n in 1..256u64 {
        let align = s.qword(slot - 8 * n);
        if text.contains(&align) { continue; }
        let (size, head) = (s.qword(slot - 8 * (n + 1)), slot - 8 * (n + 2));
        if align == 0 || align > 64 || !align.is_power_of_two() || size == 0 || size > 1 << 16 || size % align != 0 {
            miss!("clipboard: no vtable around the platform's write_to_clipboard");
        }
        return Ok(slot - head);
    }
    miss!("clipboard: no vtable start before the platform's write_to_clipboard")
}

/// If `ins` only fetches App's Rc<dyn Platform> from `app` (the register of the first or second
/// argument) into the same register and jumps to slot `off` of its vtable, with the other arguments
/// untouched: where App has it.
pub(super) fn wrapper(ins: &[Ins], off: u64, app: &str) -> Option<i64> {
    let [data, vtable, align, dec, round, add, inner, jump] = ins else { return None };
    let load = |x: &Ins| {
        if x.mnemonic != "mov" { return None; }
        let m = rmatch(&format!(r"(r[abc]x|r[89]|r1[01]), qword ptr \[{app} \+ (0x[0-9a-f]+)\]$"), &x.op_str)?;
        Some((m[1].to_string(), parse_int(&m[2])?))
    };
    let (Some((d, at)), Some((v, vt_at))) = (load(data), load(vtable)) else { return None };
    let is = |x: &Ins, m: &str, ops: String| x.mnemonic == m && x.op_str == ops;
    let ok = d != v && vt_at == at + 8
        && is(align, "mov", format!("{app}, qword ptr [{v} + 0x10]"))
        && is(dec, "dec", app.into())
        && is(round, "and", format!("{app}, 0xfffffffffffffff0"))
        && is(add, "add", format!("{app}, {d}"))
        && is(inner, "add", format!("{app}, 0x10"))
        && is(jump, "jmp", format!("qword ptr [{v} + {off:#x}]"));
    ok.then_some(at)
}

/// Whether `ins` ends like the platform's write_to_clipboard: out (rdi at the start) gets 1 and,
/// behind it, a register.
fn answers(ins: &[Ins]) -> bool {
    ins.windows(2).any(|w| {
        let Some(m) = rmatch(r"qword ptr \[(r\w+)\], 1$", &w[0].op_str) else { return false };
        let out = &m[1];
        w[0].mnemonic == "mov" && w[1].mnemonic == "mov"
            && rmatch(&format!(r"qword ptr \[{out} \+ 8\], r\w+$"), &w[1].op_str).is_some()
            && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("{out}, rdi"))
    })
}

/// Whether `ins` is ClipboardItem::new_string: it moves the 24-byte String at rsi into a new
/// allocation and writes {1, that allocation, 1} to rdi.
fn is_new_string(ins: &[Ins]) -> bool {
    let kept = |arg: &str| ins.iter().take(12).find_map(|x| {
        if x.mnemonic != "mov" { return None; }
        rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).map(|m| m[1].to_string())
    });
    let (Some(out), Some(text)) = (kept("rdi"), kept("rsi")) else { return false };
    let has = |m: &str, ops: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(ops, &x.op_str).is_some());
    let calls = ins.iter().take_while(|x| x.mnemonic != "ret").filter(|x| x.mnemonic == "call").count();
    calls <= 2 && has("mov", "esi, 8$")   // (the allocation: aligned to 8)
        && has("mov", &format!(r"r\w+, qword ptr \[{text} \+ 0x10\]$"))
        && has("movups", &format!(r"xmm\d+, xmmword ptr \[{text}\]$"))
        && has("movups", r"xmmword ptr \[rax\], xmm\d+$")
        && has("mov", &format!(r"qword ptr \[{out}\], 1$"))
        && has("mov", &format!(r"qword ptr \[{out} \+ 8\], rax$"))
        && has("mov", &format!(r"qword ptr \[{out} \+ 0x10\], 1$"))
}

fn search(s: &Scan) -> R<Clipboard> {
    let imp = one(s.string_funcs(NO_SERIAL), "the platform's write_to_clipboard")?;
    if !answers(&s.lx_body(imp, None)?) { miss!("clipboard: the platform's write_to_clipboard answers in another way"); }
    let got = s.img.sections.get(".got").copied().unwrap_or((0, 0));
    let slot = one(s.qword_hits(imp).into_iter().filter(|a| !(got.0..got.0 + got.1).contains(a)),
                   "the vtable slot of write_to_clipboard")?;
    let off = slot_offset(s, slot)?;
    // jmp qword ptr [reg + off]
    let jumps = s.lx_scan(&(r"\xff[\xa0-\xa3]".to_string() + &esc(&le32(off as i64, "clipboard slot")?)), Some(0x40), None);
    let mut wrappers = Vec::new();
    for &f in jumps.keys() {
        if let Some(at) = wrapper(&s.lx_body(f, None)?, off, "rsi") { wrappers.push((f, at)); }
    }
    let (write, in_app) = one(wrappers, "App::write_to_clipboard")?;
    let callers = s.lx_callers(write);
    let mut before: BTreeMap<u64, usize> = BTreeMap::new();
    for &site in &callers {
        let Some((b, _)) = s.lx_fn(site) else { continue };
        let ins = s.disasm(b, site)?;
        let Some(k) = ins.iter().rposition(|x| x.mnemonic == "call") else { continue };
        if let Some(&t) = s.lx_direct(&ins[k..k + 1]).first() { *before.entry(t).or_default() += 1; }
    }
    let Some((&item_new, &n)) = before.iter().max_by_key(|e| *e.1) else { miss!("clipboard: nothing makes the item") };
    if n * 2 <= callers.len() || !is_new_string(&s.lx_body(item_new, None)?) {
        miss!("clipboard: ClipboardItem::new_string not as expected ({n} of {} copies)", callers.len());
    }
    Ok(Clipboard { write, item_new, platform: Platform { vtable: slot - off, in_app } })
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

    const WRAPPER: [&str; 8] = [
        "mov rax, qword ptr [rsi + 0x300]", "mov rcx, qword ptr [rsi + 0x308]", "mov rsi, qword ptr [rcx + 0x10]",
        "dec rsi", "and rsi, 0xfffffffffffffff0", "add rsi, rax", "add rsi, 0x10", "jmp qword ptr [rcx + 0x250]",
    ];

    #[test]
    fn only_the_plain_wrapper_counts() {
        assert_eq!(wrapper(&code(&WRAPPER), 0x250, "rsi"), Some(0x300));
        assert!(wrapper(&code(&WRAPPER), 0x248, "rsi").is_none(), "another slot");
        assert!(wrapper(&code(&WRAPPER), 0x250, "rdi").is_none(), "another argument");
        let first: Vec<_> = WRAPPER.iter().map(|l| l.replace("rsi", "rdi")).collect();
        assert_eq!(wrapper(&code(&first.iter().map(|l| l.as_str()).collect::<Vec<_>>()), 0x250, "rdi"), Some(0x300));
        for (i, other) in [(0, "mov rdi, qword ptr [rsi + 0x300]"), (1, "mov rcx, qword ptr [rsi + 0x310]"),
                           (0, "mov rdx, qword ptr [rsi + 0x300]"), (5, "add rsi, rcx"), (6, "add rsi, 0x18")] {
            let mut c = WRAPPER;
            c[i] = other;
            assert!(wrapper(&code(&c), 0x250, "rsi").is_none(), "{other}");
        }
        assert!(wrapper(&code(&WRAPPER[1..]), 0x250, "rsi").is_none());
    }

    const NEW: [&str; 16] = [
        "push rbx", "mov rbx, rsi", "mov r14, rdi", "call 0x10", "mov edi, 0x48", "mov esi, 8", "call 0x20",
        "mov rcx, qword ptr [rbx + 0x10]", "mov qword ptr [rax + 0x10], rcx", "movups xmm0, xmmword ptr [rbx]",
        "movups xmmword ptr [rax], xmm0", "mov qword ptr [r14], 1", "mov qword ptr [r14 + 8], rax",
        "mov qword ptr [r14 + 0x10], 1", "mov rax, r14", "ret",
    ];

    #[test]
    fn only_a_one_entry_item_from_a_string_counts() {
        assert!(is_new_string(&code(&NEW)));
        for i in [1, 2, 5, 7, 9, 10, 11, 12, 13] {
            let mut c = NEW;
            c[i] = "nop";
            assert!(!is_new_string(&code(&c)), "without {}", NEW[i]);
        }
        let mut two = NEW;
        two[13] = "mov qword ptr [r14 + 0x10], 2";
        assert!(!is_new_string(&code(&two)), "two entries");
    }

    #[test]
    fn the_answer_is_one_and_an_error() {
        let end = ["mov rbx, rdi", "mov qword ptr [rbx], 1", "mov qword ptr [rbx + 8], r15", "ret"];
        assert!(answers(&code(&end)));
        assert!(!answers(&code(&["mov rbx, rdi", "mov qword ptr [rbx], 0", "mov qword ptr [rbx + 8], r15"])));
        assert!(!answers(&code(&["mov rbx, rsi", "mov qword ptr [rbx], 1", "mov qword ptr [rbx + 8], r15"])));
    }
}
