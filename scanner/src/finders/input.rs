//! Keys and clicks on Linux (runtime/platform/linux/input.cpp): no Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - gpui_input: the closure every real key, click and mouse move goes through on both X11 and
//!     Wayland: `(closure, &PlatformInput) -> {bool propagate, bool default_prevented}` (al, dl).
//!     The one function using "dispatching input for window ": it copies the event's 0x48 bytes to
//!     its stack, so it owns them, and passes the copy to the app's update. (Window::dispatch_event
//!     itself also gets events Phoenix makes up, so it is not the one to hook.)
//!   - gpui_input_drop: what frees an event, `drop(&mut PlatformInput)`: the only function the
//!     update calls with nothing but that copy. Cinder calls it for an event it keeps from Phoenix.
//!   - fields input_key_down, input_mouse_down: the event tags, from the enum's names in order (the
//!     table dispatch_event reads). A mouse_up is the next tag after mouse_down.
//!   - input_key: where a key event's Keystroke starts {String key, Option<String> key_char,
//!     Modifiers}, from gpui_input_drop; input_key_mods: its five modifier bytes {control, alt,
//!     shift, platform, function}, from the function that makes a Keystroke; input_key_held: the
//!     byte that is 1 for a key's repeats, from where the platforms make key events.
//!   - input_mouse_pos, input_mouse_button: a mouse press' position (x, y as f32) and its button
//!     (2 left, 3 right), from where X11 makes them.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const EVENT_SIZE: i64 = 0x48;
/// PlatformInput's names in enum order (gpui's own debug names).
const NAMES: [&str; 15] = ["key_down", "key_up", "modifiers_changed", "mouse_down", "mouse_up", "mouse_pressure", "mouse_move",
    "mouse_exited", "scroll", "pinch", "long_press", "touch_drag", "back_gesture", "file_drop", "touch"];
const KEY_UP: i64 = 1;
const MOUSE_DOWN: i64 = 3;
const MOUSE_UP: i64 = 4;
/// Modifiers' bytes in order.
const MODIFIERS: [&str; 5] = ["control", "alt", "shift", "platform", "function"];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "gpui_input" => input(s)?.hook,
        "gpui_input_drop" => input(s)?.drop,
        _ => return Err(Miss::Error(format!("input has no {name}"))),
    })
}

pub fn key_fields(s: &Scan) -> R<Fields> {
    let (input, make) = (input(s)?, keystroke(s)?);
    names(s, input.first_tag)?;
    modifier_order(s)?;
    let mods = input.key + make.mods;
    // The Keystroke's end, 8-aligned: what the event holds after it.
    let held = (mods + MODIFIERS.len() as i64 + 7) & !7;
    held_byte(s, make.f, input.first_tag, held)?;
    Ok(vec![("input_key_down".into(), input.first_tag), ("input_key".into(), input.key),
            ("input_key_mods".into(), mods), ("input_key_held".into(), held)])
}

pub fn mouse_fields(s: &Scan) -> R<Fields> {
    let input = input(s)?;
    names(s, input.first_tag)?;
    let m = mouse(s, input.first_tag)?;
    Ok(vec![("input_mouse_down".into(), input.first_tag + MOUSE_DOWN), ("input_mouse_pos".into(), m.pos),
            ("input_mouse_button".into(), m.button)])
}

struct Input {
    hook: u64,
    drop: u64,
    /// The tag of key_down, the first name (smaller ones are the file_drop event's own).
    first_tag: i64,
    key: i64,
}

fn input(s: &Scan) -> R<Arc<Input>> {
    s.memo("_lx_input", || {
        // The text is a format string: the code refers to the length byte before it.
        let mut fs = BTreeSet::new();
        for a in s.strings("dispatching input for window ") {
            fs.extend(s.refs(a - 1).into_iter().chain(s.refs(a)).filter_map(|r| s.lx_fn(r)).map(|f| f.0));
        }
        let hook = one(fs, "gpui_input (uses \"dispatching input for window \")")?;
        let update = passes_a_copy(&s.lx_body(hook, None)?).ok_or_else(|| Miss::Error(format!("gpui_input {hook:#x} is not the shape known")))?;
        // It is the call of a boxed closure: {drop, size, align, call_once, call_mut}.
        let at = one(s.qword_hits(hook), "gpui_input's pointers")?;
        if s.qword(at - 0x10) != 8 || !(1..0x1000).contains(&s.qword(at - 0x18)) { miss!("gpui_input {hook:#x} is not a closure's call_mut"); }

        let body = s.lx_body(update, None)?;
        let drop = one(calls_with_only(&body, "rcx"), "gpui_input_drop")?;
        let (first_tag, key) = drops_a_key(&s.lx_body(drop, None)?).ok_or_else(|| Miss::Error(format!("gpui_input_drop {drop:#x} is not the shape known")))?;
        Ok(Input { hook, drop, first_tag, key })
    })
}

/// The function gpui_input passes a copy of its event to, if it is of the shape known: all 0x48
/// bytes copied to the stack, the copy the fourth argument, and the result {bool, bool} returned
/// in al and dl from the bytes 1 and 2 of what that function gives back.
fn passes_a_copy(ins: &[Ins]) -> Option<u64> {
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    let head = &ins[..call];
    let read: BTreeSet<i64> = head.iter().filter_map(|x| rmatch(r"(xmm\d+|r\w+), (xmmword|qword) ptr \[rsi(?: \+ (\w+))?\]$", &x.op_str)
        .map(|m| m.get(3).map_or(Some(0), |o| parse_int(o.as_str())))).collect::<Option<_>>()?;
    if !read.iter().copied().eq((0..5).map(|i| i * 0x10)) { return None; }
    let copy = head.iter().find_map(|x| rmatch(r"rcx, \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str).and_then(|m| parse_int(&m[1])))?;
    let has = |ops: &str| head.iter().any(|x| x.op_str == ops);
    if !has(&format!("xmmword ptr [rsp + {copy:#x}], xmm0")) || !has(&format!("qword ptr [rsp + {:#x}], rax", copy + EVENT_SIZE - 8)) { return None; }
    let after: Vec<String> = ins[call + 1..].iter().take(8).map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    let want = ["cmp byte ptr [rsp], 1", "", "movzx eax, byte ptr [rsp + 1]", "movzx ecx, byte ptr [rsp + 2]", "cmp al, 2", "setne dl", "and dl, cl"];
    if after.len() < want.len() || !want.iter().zip(&after).all(|(w, a)| w.is_empty() || w == a) { return None; }
    parse_int(&ins[call].op_str).map(|f| f as u64)
}

/// The functions called right after `mov rdi, R`, where R keeps the argument `arg` from the start.
fn calls_with_only(ins: &[Ins], arg: &str) -> BTreeSet<u64> {
    let head = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len());
    let Some(kept) = ins[..head].iter().filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).map(|m| m[1].to_string())) else { return BTreeSet::new() };
    ins.windows(2).filter(|w| w[0].mnemonic == "mov" && w[0].op_str == format!("rdi, {kept}") && w[1].mnemonic == "call")
        .filter_map(|w| parse_int(&w[1].op_str)).map(|f| f as u64).collect()
}

/// (key_down's tag, the Keystroke's offset), from the event's drop: it subtracts the first tag, and
/// for the events 0 and 1 (key_down, key_up) drops what is at that offset.
fn drops_a_key(ins: &[Ins]) -> Option<(i64, i64)> {
    if ins.len() > 40 { return None; }
    let is = |i: usize, m: &str, o: &str| ins.get(i).is_some_and(|x| x.mnemonic == m && x.op_str == o);
    if !is(0, "mov", "eax, dword ptr [rdi]") || !is(1, "mov", "edx, eax") || !is(4, "cmovae", "ecx, edx")
        || !is(5, "test", "ecx, ecx") || !is(6, "je", &ins.get(6)?.op_str) || !is(7, "cmp", "ecx, 1") || !is(8, "je", &ins.get(6)?.op_str) { return None; }
    let tag = rmatch(r"edx, (\w+)$", &ins[2].op_str).filter(|_| ins[2].mnemonic == "sub").and_then(|m| parse_int(&m[1]))?;
    let case = parse_int(&ins[6].op_str)? as u64;
    let at = ins.iter().position(|x| x.address == case)?;
    let key = rmatch(r"rdi, (\w+)$", &ins[at].op_str).filter(|_| ins[at].mnemonic == "add").and_then(|m| parse_int(&m[1]))?;
    (ins.get(at + 1)?.mnemonic == "jmp").then_some((tag, key))
}

/// The one function using the events' names, checked to number them from `first`.
fn names(s: &Scan, first: i64) -> R<Arc<u64>> {
    s.memo("_lx_input_names", || {
        let named = |t: u64| NAMES.iter().enumerate().all(|(i, n)| {
            let p = s.qword(t + 8 * i as u64);
            p != 0 && *s.img.read(p, n.len() as u64) == *n.as_bytes()
        });
        let tables: BTreeSet<u64> = s.strings(NAMES[2]).into_iter().flat_map(|a| s.qword_hits(a)).map(|p| p - 16).filter(|&t| named(t)).collect();
        let table = one(tables, "the input events' names")?;
        let refs = s.refs(table);
        let f = one(refs.iter().filter_map(|&r| s.lx_fn(r)).map(|f| f.0), "the function naming input events")?;
        let ins = s.lx_body(f, None)?;
        let at = ins.iter().position(|x| rip_target(x) == Some(table)).unwrap_or(0);
        let before = &ins[at.saturating_sub(8)..at];
        let got = before.iter().find(|x| x.mnemonic == "lea").and_then(|x| rmatch(r"e\w+, \[r\w+ - (\w+)\]$", &x.op_str)).and_then(|m| parse_int(&m[1]));
        if got != Some(first) { miss!("input events are numbered from {got:?} where they are named, from {first} where they are dropped"); }
        Ok(f)
    })
}

/// Checks that Modifiers is {control, alt, shift, platform, function}, in dispatch_event: it loads
/// the five bytes, then names the one that is set.
fn modifier_order(s: &Scan) -> R<()> {
    let f = *names(s, input(s)?.first_tag)?;
    let ins = s.lx_body(f, None)?;
    let mut offs = Vec::new();
    for name in MODIFIERS {
        let at = one(ins.iter().enumerate().filter(|(i, x)| {
            x.mnemonic == "lea" && rip_target(x).is_some_and(|p| *s.img.read(p, name.len() as u64) == *name.as_bytes())
                && ins[i.saturating_sub(4)..*i].iter().any(|t| tested(t).is_some())
        }).map(|(i, _)| i), &format!("the modifier \"{name}\""))?;
        offs.push(ins[at - at.min(4)..at].iter().rev().find_map(tested).map(|r| (r, at)));
    }
    let shift = offs[2].as_ref().unwrap().1;
    let offs: Vec<Option<i64>> = offs.iter().map(|o| byte_loaded(&ins[..shift], &o.as_ref().unwrap().0)).collect();
    let Some(first) = offs[0] else { miss!("the modifier \"control\" is not a byte of the window's") };
    if !offs.iter().enumerate().all(|(i, o)| *o == Some(first + i as i64)) { miss!("the modifiers are not in the known order: {offs:x?}"); }
    Ok(())
}

/// The register `test r8, r8` tests.
fn tested(x: &Ins) -> Option<String> {
    let (a, b) = x.op_str.split_once(", ")?;
    (x.mnemonic == "test" && a == b && (a.ends_with('b') || a.ends_with('l'))).then(|| a.to_string())
}

/// The offset the byte register was last loaded from (`movzx r9d, byte ptr [r15 + 0x43de]`).
fn byte_loaded(ins: &[Ins], r8: &str) -> Option<i64> {
    let r32 = match r8.strip_suffix('l') {
        Some(r) if r.len() == 1 => format!("e{r}x"),   // al
        Some(r) => format!("e{r}"),                    // sil
        None => format!("{}d", r8.strip_suffix('b')?), // r8b
    };
    ins.iter().rev().filter(|x| x.mnemonic == "movzx")
        .find_map(|x| rmatch(&format!(r"{r32}, byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$"), &x.op_str)).and_then(|m| parse_int(&m[1]))
}

struct Keystroke { f: u64, mods: i64 }

/// Keystroke::from_xkb: uses "kp_" (it cuts the prefix off keypad keys' names) and writes the key,
/// the key's text and then the five modifier bytes into its result.
fn keystroke(s: &Scan) -> R<Arc<Keystroke>> {
    s.memo("_lx_keystroke", || {
        let mut hits = BTreeSet::new();
        for (b, e) in s.funcs_referencing("kp_")? {
            if e - b > 0x4000 { continue; }
            if let Some(m) = writes_modifiers(&s.disasm(b, e)?) { hits.insert((b, m)); }
        }
        let (f, mods) = one(hits, "Keystroke::from_xkb (uses \"kp_\")")?;
        Ok(Keystroke { f, mods })
    })
}

/// Where a function writes five modifier bytes into its result: the word M, the byte M + 2 (shift)
/// and the word M + 3, after a String at 0 and an optional one at 0x18.
fn writes_modifiers(ins: &[Ins]) -> Option<i64> {
    let out = ins.iter().take(20).filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(r"(r\w+), rdi$", &x.op_str).map(|m| m[1].to_string()))?;
    let store = |x: &Ins, size: &str| rmatch(&format!(r"{size} ptr \[{out} \+ (0x[0-9a-f]+)\], \w+$"), &x.op_str).and_then(|m| parse_int(&m[1]));
    let mut found = BTreeSet::new();
    for w in ins.windows(3) {
        if let (Some(a), Some(b), Some(c)) = (store(&w[0], "word"), store(&w[1], "byte"), store(&w[2], "word")) {
            if b == a + 2 && c == a + 3 { found.insert(a); }
        }
    }
    let m = one(found, "").ok()?;
    let end = |o: &str| ins.iter().any(|x| x.op_str.starts_with(o));
    (m == 0x30 && end(&format!("qword ptr [{out} + 0x18], ")) && end(&format!("xmmword ptr [{out}], ")) && end(&format!("xmmword ptr [{out} + 0x20], "))).then_some(m)
}

/// The stores next to where a function writes `tag` into an event on its stack: (offset in the
/// event, size, value) of each.
fn event_stores(ins: &[Ins], tag: i64) -> Vec<Vec<(i64, String, String)>> {
    let store = |x: &Ins| rmatch(r"(\w+) ptr \[rsp \+ (0x[0-9a-f]+)\], (\w+)$", &x.op_str).filter(|_| x.mnemonic.starts_with("mov"))
        .and_then(|m| Some((parse_int(&m[2])?, m[1].to_string(), m[3].to_string())));
    let mut out = Vec::new();
    for (i, x) in ins.iter().enumerate() {
        let Some((base, size, value)) = store(x) else { continue };
        if size != "dword" || parse_int(&value) != Some(tag) || value.starts_with(['r', 'e']) { continue; }
        // Up to the calls around it.
        let from = ins[..i].iter().rposition(|x| x.mnemonic == "call").map_or(0, |k| k + 1).max(i.saturating_sub(12));
        let to = ins[i..].iter().position(|x| x.mnemonic == "call").map_or(ins.len(), |k| i + k).min(i + 13);
        out.push(ins[from..to].iter().filter_map(store).filter(|s| (1..EVENT_SIZE).contains(&(s.0 - base)))
            .map(|(o, size, v)| (o - base, size, v)).collect());
    }
    out
}

/// Checks that the byte `held` of a key_down is 1 for a key's repeats and 0 for its press. Wayland
/// makes both itself: a press with the word 0 there, and a repeat with 1. Every key_down has the
/// byte set, and no key_up.
fn held_byte(s: &Scan, make: u64, key_down: i64, held: i64) -> R<()> {
    let callers: BTreeSet<u64> = s.lx_callers(make).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
    let mut both = false;
    for f in callers {
        let ins = s.lx_body(f, None)?;
        let at = |stores: &[(i64, String, String)]| stores.iter().find(|x| x.0 == held && matches!(x.1.as_str(), "word" | "byte")).map(|x| parse_int(&x.2).filter(|n| (0..=1).contains(n)));
        let downs: Vec<_> = event_stores(&ins, key_down).iter().map(|e| at(e)).collect();
        if downs.iter().any(Option::is_none) { miss!("{f:#x} makes a key_down without the byte {held:#x}"); }
        if event_stores(&ins, key_down + KEY_UP).iter().any(|e| at(e).is_some()) { miss!("{f:#x} makes a key_up with a byte {held:#x}"); }
        both |= downs.contains(&Some(Some(0))) && downs.contains(&Some(Some(1)));
    }
    if !both { miss!("no function makes a key_down with the byte {held:#x} both 0 and 1"); }
    Ok(())
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Mouse { pos: i64, button: i64 }

/// A mouse press' layout, from X11's event loop, which also makes the key events: its position (two
/// floats at once), its button (a byte) and four of the modifier bytes after that.
fn mouse(s: &Scan, first_tag: i64) -> R<Mouse> {
    let make = keystroke(s)?.f;
    let callers: BTreeSet<u64> = s.lx_callers(make).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect();
    let mut found = BTreeSet::new();
    for f in callers {
        let ins = s.lx_body(f, None)?;
        let (downs, ups) = (event_stores(&ins, first_tag + MOUSE_DOWN), event_stores(&ins, first_tag + MOUSE_UP));
        if downs.is_empty() || ups.is_empty() { continue; }
        for e in downs.iter().chain(&ups) {
            let Some(m) = press_layout(e) else { miss!("{f:#x} makes a mouse press of an unknown layout: {e:x?}") };
            found.insert((f, m));
        }
    }
    let (f, m) = one(found, "where mouse presses are made")?;
    // The X11 button's number (1 left, 3 right) goes through two small tables: what it is, and which.
    let ins = s.lx_body(f, None)?;
    let tables: BTreeSet<[u8; 4]> = s.lx_direct(&ins).into_iter().filter(|&g| s.lx_fn(g).is_some_and(|(b, e)| b == g && e - b <= 0x40))
        .filter_map(|g| s.lx_body(g, None).ok()).filter_map(|b| button_tables(&b))
        .map(|(which, what)| [s.img.read(which, 3)[0], s.img.read(which, 3)[2], s.img.read(what, 3)[0], s.img.read(what, 3)[2]]).collect();
    let t = one(tables, "X11's mouse button table")?;
    if t != [2, 3, 0, 0] { miss!("X11's buttons 1 and 3 are {t:?}, not left (2) and right (3)"); }
    Ok(m)
}

fn press_layout(stores: &[(i64, String, String)]) -> Option<Mouse> {
    let button = one(stores.iter().filter(|b| b.1 == "byte" && parse_reg(&b.2) && stores.iter().any(|d| d.0 == b.0 + 1 && d.1 == "dword" && parse_reg(&d.2))).map(|b| b.0), "").ok()?;
    let pos = one(stores.iter().filter(|p| p.1 == "qword" && p.2.starts_with("xmm")).map(|p| p.0), "").ok()?;
    Some(Mouse { pos, button })
}

fn parse_reg(s: &str) -> bool { s.starts_with(|c: char| c.is_ascii_alphabetic()) }

/// `Button -> (what, which)` by two byte tables: `dec edi; cmp edi, 8; ja ..`, then the byte in edx
/// from the first and in eax from the second.
fn button_tables(ins: &[Ins]) -> Option<(u64, u64)> {
    if !(ins.first()?.mnemonic == "dec" && ins[0].op_str == "edi" && ins.get(1)?.mnemonic == "cmp" && ins[1].op_str.starts_with("edi, ")) { return None; }
    let table = |reg: &str| ins.windows(2).find(|w| w[0].mnemonic == "lea" && w[1].mnemonic == "movzx" && w[1].op_str.starts_with(&format!("{reg}, byte ptr ["))).and_then(|w| rip_target(&w[0]));
    Some((table("edx")?, table("eax")?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.101989's gpui_input up to its first return.
    const HOOK: &str = "push r14; push rbx; sub rsp, 0xa8; mov rbx, rdi; lea rdx, [rdi + 0x28]; mov rax, qword ptr [rsi + 0x40]; \
        mov qword ptr [rsp + 0x80], rax; movups xmm0, xmmword ptr [rsi]; movups xmm1, xmmword ptr [rsi + 0x10]; \
        movups xmm2, xmmword ptr [rsi + 0x20]; movups xmm3, xmmword ptr [rsi + 0x30]; movaps xmmword ptr [rsp + 0x70], xmm3; \
        movaps xmmword ptr [rsp + 0x60], xmm2; movaps xmmword ptr [rsp + 0x50], xmm1; movaps xmmword ptr [rsp + 0x40], xmm0; \
        mov rdi, rsp; lea rcx, [rsp + 0x40]; mov rsi, rbx; call 0x164e7590; cmp byte ptr [rsp], 1; je 0x165ed4da; \
        movzx eax, byte ptr [rsp + 1]; movzx ecx, byte ptr [rsp + 2]; cmp al, 2; setne dl; and dl, cl; add rsp, 0xa8; ret ";

    #[test]
    fn gpui_input_copies_the_whole_event_and_returns_two_flags() {
        assert_eq!(passes_a_copy(&code(HOOK)), Some(0x164e7590));
        for (from, to) in [
            ("mov rax, qword ptr [rsi + 0x40]; ", ""),                          // a smaller event
            ("lea rcx, [rsp + 0x40]", "lea rcx, [rsp + 0x50]"),                 // something else is passed on
            ("setne dl", "sete dl"),                                            // another result
            ("movzx eax, byte ptr [rsp + 1]", "movzx eax, byte ptr [rsp + 2]"),
        ] {
            assert!(HOOK.contains(from), "{from}");
            assert_eq!(passes_a_copy(&code(&HOOK.replacen(from, to, 1))), None, "{from} -> {to}");
        }
    }

    #[test]
    fn the_events_drop_is_the_call_given_only_the_event() {
        let f = "push rbx; mov rbx, rcx; mov r14, rdi; call 0x2000; mov rdi, rbx; call 0x3000; mov rdi, r14; call 0x4000; mov rdi, rbx; call 0x3000; ret ";
        assert_eq!(calls_with_only(&code(f), "rcx"), BTreeSet::from([0x3000]));
        assert!(calls_with_only(&code("call 0x2000; mov rbx, rcx; mov rdi, rbx; call 0x3000"), "rcx").is_empty(), "not the argument any more");
    }

    #[test]
    fn a_key_events_tag_and_keystroke_come_from_its_drop() {
        const DROP: &str = "mov eax, dword ptr [rdi]; mov edx, eax; sub edx, 7; mov ecx, 0xd; cmovae ecx, edx; test ecx, ecx; je 0x100d; \
            cmp ecx, 1; je 0x100d; cmp ecx, 0xd; jne 0x100f; ret ; ret ; add rdi, 8; jmp 0x1652d790; ret ";
        assert_eq!(drops_a_key(&code(DROP)), Some((7, 8)));
        for (from, to) in [("cmp ecx, 1; je 0x100d", "cmp ecx, 1; je 0x100f"), ("add rdi, 8", "sub rdi, 8"), ("mov edx, eax", "mov edx, ecx")] {
            assert_eq!(drops_a_key(&code(&DROP.replacen(from, to, 1))), None, "{from} -> {to}");
        }
    }

    #[test]
    fn modifiers_are_five_bytes_after_the_two_strings() {
        const END: &str = "mov rbx, rdi; movups xmmword ptr [rbx], xmm0; mov word ptr [rbx + 0x30], r14w; mov byte ptr [rbx + 0x32], r13b; \
            mov word ptr [rbx + 0x33], ax; mov qword ptr [rbx + 0x18], r15; movups xmmword ptr [rbx + 0x20], xmm0; ret ";
        assert_eq!(writes_modifiers(&code(END)), Some(0x30));
        assert_eq!(writes_modifiers(&code(&END.replace("rbx + 0x32", "rbx + 0x34"))), None);
        assert_eq!(writes_modifiers(&code(&END.replace("mov qword ptr [rbx + 0x18], r15; ", ""))), None);
    }

    #[test]
    fn stores_around_an_events_tag() {
        // Wayland's press: the word at +0x40 is 0; a call's own stack before it does not count.
        let press = "mov word ptr [rsp + 0x60], 5; call 0x2000; mov word ptr [rsp + 0x60], 0; mov dword ptr [rsp + 0x20], 7; mov dword ptr [rsp + 0x90], 1; call 0x3000";
        assert_eq!(event_stores(&code(press), 7), vec![vec![(0x40, "word".to_string(), "0".to_string())]]);
        assert!(event_stores(&code(press), 8).is_empty());
        // X11's mouse press
        let mouse = "movlps qword ptr [rsp + 0x158], xmm0; mov qword ptr [rsp + 0x160], rax; mov byte ptr [rsp + 0x168], bl; \
            mov dword ptr [rsp + 0x169], r14d; mov word ptr [rsp + 0x16d], 0; mov dword ptr [rsp + 0x150], 0xa";
        let e = event_stores(&code(mouse), 10);
        let m = press_layout(&e[0]).unwrap();
        assert_eq!((m.pos, m.button), (8, 0x18));
        assert!(press_layout(&e[0][1..]).is_none(), "no position");
    }

    #[test]
    fn a_byte_registers_last_load() {
        let f = code("movzx r11d, byte ptr [r15 + 0x10]; movzx eax, byte ptr [r15 + 0x20]; movzx r11d, byte ptr [r15 + 0x43e2]; test r11b, r11b; test al, al");
        assert_eq!(tested(&f[3]).as_deref(), Some("r11b"));
        assert_eq!(byte_loaded(&f, "r11b"), Some(0x43e2));
        assert_eq!(byte_loaded(&f, "al"), Some(0x20));
        assert_eq!(byte_loaded(&f, "cl"), None);
    }

    #[test]
    fn x11_buttons_come_from_two_tables() {
        let f = "dec edi; cmp edi, 8; ja 0x1466eab0; mov eax, edi; lea rcx, [rip + 0x100]; movzx edx, byte ptr [rax + rcx]; lea rcx, [rip + 0x200]; movzx eax, byte ptr [rax + rcx]; ret ";
        let (which, what) = button_tables(&code(f)).unwrap();
        assert_ne!(which, what);
        assert!(button_tables(&code(&f.replace("dec edi", "inc edi"))).is_none());
    }
}
