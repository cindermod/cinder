//! What hover tooltips need besides the mouse-move listeners (runtime/ui/tooltip.cpp): fields only,
//! cinder-scan only. Checked on 2.0.101686, 2.0.101989 and 2.0.102204.
//!
//!   - listeners_mouse_up, listeners_mouse_exit, listeners_scroll: Vecs of listeners in gpui's
//!     Interactivity, as listeners_mouse_down (misc.rs listener_fields). An element's paint takes
//!     the Vecs one after the other and gives each listener to `Window::on_mouse_event::<E>`,
//!     whose closure asks the event for E's TypeId. Which TypeId is which event is what
//!     `Window::dispatch_event` knows: it has the events' names in enum order, and a switch in the
//!     same order that takes each event as a `dyn Any`. The Vecs known already must come out right.
//!   - window_key_input: the Window's byte that is 1 while the last input was a key. is_hovered ends
//!     with it (nothing is hovered while typing), and dispatch_event writes it: when it changes,
//!     Phoenix draws the whole window again.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};

/// The mouse events of PlatformInput with their place in the enum (gpui's own debug names).
const EVENTS: [(usize, &str); 5] = [(3, "mouse_down"), (4, "mouse_up"), (6, "mouse_move"), (7, "mouse_exited"), (8, "scroll")];
/// An Interactivity's Vecs of listeners are 0x18 apart, from mouse-down on.
const VECS: i64 = 9;

/// `down`, `hovered`: listeners_mouse_down and Hitbox::is_hovered.
pub fn fields(s: &Scan, down: i64, hovered: u64) -> R<Fields> {
    let find = || s.memo("_lx_tips", || find(s, down, hovered));
    let mut f = super::extra(s, "listeners_mouse_up", |_| Ok(find()?.up))?;
    f.extend(super::extra(s, "listeners_mouse_exit", |_| Ok(find()?.exit))?);
    f.extend(super::extra(s, "listeners_scroll", |_| Ok(find()?.scroll))?);
    f.extend(super::extra(s, "window_key_input", |_| Ok(find()?.key))?);
    Ok(f)
}

struct Tips { up: i64, exit: i64, scroll: i64, key: i64 }

fn find(s: &Scan, down: i64, hovered: u64) -> R<Tips> {
    let dispatch = dispatch_event(s)?;
    let body = s.lx_body(dispatch, None)?;
    let types = event_types(s, &body)?;
    let vecs = one(paints(s, down)?, "the function that takes an element's mouse listeners")?;
    let at = |name: &str| one(vecs.iter().filter(|(_, t)| types.get(name) == Some(t)).map(|(v, _)| *v), &format!("the {name} listeners"));
    if at("mouse_down")? != down || at("mouse_move")? != down + 0x48 { miss!("tooltip fields: mouse-down and mouse-move are not at {down:#x} and +0x48"); }
    let Some(key) = key_input(&s.lx_body(hovered, None)?) else { miss!("window_key_input: is_hovered {hovered:#x} does not end with it") };
    if !writes_byte(&body, key) { miss!("window_key_input: {key:#x} is not written by dispatch_event {dispatch:#x}"); }
    Ok(Tips { up: at("mouse_up")?, exit: at("mouse_exited")?, scroll: at("scroll")?, key })
}

/// The function that uses the events' names, a table of `&str` data in enum order.
fn dispatch_event(s: &Scan) -> R<u64> {
    let named = |t: u64| EVENTS.iter().all(|&(i, n)| {
        let p = s.qword(t + 8 * i as u64);
        p != 0 && *s.img.read(p, n.len() as u64) == *n.as_bytes()
    });
    let (place, name) = EVENTS[3];
    let mut fs = BTreeSet::new();
    for a in s.strings(name) {
        for at in s.qword_hits(a) {
            let table = at.wrapping_sub(8 * place as u64);
            if named(table) { fs.extend(s.refs(table).into_iter().filter_map(|r| s.lx_fn(r)).map(|f| f.0)); }
        }
    }
    one(fs, "Window::dispatch_event (uses the events' names)")
}

/// The 16 bytes of the TypeId a `dyn Any` table's type_id gives: `movups xmm0, [rip + ID]; movups [rdi], xmm0`.
fn type_of(s: &Scan, table: u64) -> Option<Vec<u8>> {
    let f = s.qword(table + 0x18);
    let ins = s.disasm(f, s.lx_fn(f).filter(|r| r.0 == f)?.1).ok()?;
    let at = ins.iter().find(|x| x.mnemonic == "movups" && x.op_str.starts_with("xmm0, ") && x.op_str.contains("[rip")).and_then(rip_target)?;
    (ins.len() < 8).then(|| s.img.read(at, 16).to_vec())
}

/// Each mouse event's TypeId, from the switch whose cases for them each load a `dyn Any` table first.
fn event_types(s: &Scan, dispatch: &[Ins]) -> R<BTreeMap<&'static str, Vec<u8>>> {
    let loads: BTreeMap<u64, u64> = dispatch.iter().filter(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdx, "))
        .filter_map(|x| Some((x.address, rip_target(x)?))).collect();
    let jumps: BTreeSet<u64> = dispatch.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target).collect();
    let mut out = BTreeSet::new();
    for t in jumps {
        let case = |i: usize| {
            let b = s.img.read(t + 4 * i as u64, 4);
            loads.get(&t.wrapping_add_signed(i32::from_le_bytes(b.get(..4)?.try_into().ok()?) as i64)).copied()
        };
        let types: Option<BTreeMap<_, _>> = EVENTS.iter().map(|&(i, n)| Some((n, type_of(s, case(i)?)?))).collect();
        out.extend(types.filter(|t| t.values().collect::<BTreeSet<_>>().len() == EVENTS.len()));
    }
    one(out, "dispatch_event's switch over the events")
}

/// The Vecs `ins` takes listeners from, each with the place of the function it gives them to:
/// `lea V, [self + VEC]` ... `mov F, [rip + SLOT]` ... `call F`.
fn takes_vecs(ins: &[Ins], down: i64) -> Vec<(i64, u64)> {
    let mut out = Vec::new();
    let mut vec = None;
    for (k, x) in ins.iter().enumerate() {
        if let Some(m) = rmatch(r"^r\w+, \[r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "lea" && !x.op_str.contains("rsp")) {
            let v = parse_int(&m[1]).unwrap_or(0);
            if (0..VECS).any(|i| v == down + 0x18 * i) { vec = Some(v); }
        }
        if x.mnemonic != "mov" || !x.op_str.contains("[rip") { continue; }
        let (Some(slot), Some((f, _))) = (rip_target(x), x.op_str.split_once(", ")) else { continue };
        if !ins[k + 1..].iter().take_while(|y| y.mnemonic != "ret").take(30).any(|y| y.mnemonic == "call" && y.op_str == f) { continue; }
        if let Some(v) = vec.take() { out.push((v, slot)); }
    }
    out
}

/// The TypeId that the closure of an `on_mouse_event::<E>` compares its event's with. `f` boxes the
/// closure, or calls the function that does.
fn asked_type(s: &Scan, f: u64) -> Option<Vec<u8>> {
    let body = s.lx_body(f, None).ok()?;
    let mut ids = BTreeSet::new();
    for g in s.lx_direct(&body).into_iter().chain([f]) {
        let Some((b, e)) = s.lx_fn(g).filter(|r| r.1 - r.0 <= 0x400) else { continue };
        for table in s.disasm(b, e).ok()?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
            if !matches!(s.qword(table + 0x10), 1 | 2 | 4 | 8 | 16) { continue; }
            let Some(call) = s.lx_fn(s.qword(table + 0x18)).filter(|r| r.0 == s.qword(table + 0x18)) else { continue };
            let ins = s.disasm(call.0, call.1.min(call.0 + 0x100)).ok()?;
            ids.extend(ins.iter().filter(|x| x.mnemonic == "pcmpeqb").filter_map(rip_target).map(|t| s.img.read(t, 16).to_vec()));
        }
    }
    (ids.len() == 1).then(|| ids.pop_first()).flatten()
}

/// What each function that takes mouse listeners takes: {Vec: the TypeId of its events}.
fn paints(s: &Scan, down: i64) -> R<Vec<BTreeMap<i64, Vec<u8>>>> {
    // `lea r, [r + VEC]` for the Vecs wanted, in one function.
    let with = |v: i64| -> BTreeSet<u64> {
        let v: String = (v as u32).to_le_bytes().iter().map(|b| format!("\\x{b:02x}")).collect();
        s.lx_scan(&format!(r"[\x48\x49\x4c\x4d]\x8d[\x80-\xbf]{v}"), None, None).into_keys().collect()
    };
    let fs = [1, 4, 5].iter().map(|k| with(down + 0x18 * k)).reduce(|a, b| &a & &b).unwrap_or_default();
    let mut out = Vec::new();
    for f in fs {
        let taken = takes_vecs(&s.lx_body(f, None)?, down);
        let vecs: BTreeMap<i64, Vec<u8>> = taken.iter().filter_map(|&(v, slot)| Some((v, asked_type(s, s.qword(slot))?))).collect();
        if vecs.len() >= EVENTS.len() { out.push(vecs); }
    }
    Ok(out)
}

/// `cmp byte ptr [window + X], 1; setne al`: X.
fn key_input(is_hovered: &[Ins]) -> Option<i64> {
    let hits: Vec<i64> = is_hovered.windows(2).filter(|w| w[0].mnemonic == "cmp" && w[1].mnemonic == "setne" && w[1].op_str == "al")
        .filter_map(|w| rmatch(r"^byte ptr \[r\w+ \+ (0x[0-9a-f]+)\], 1$", &w[0].op_str).and_then(|m| parse_int(&m[1]))).collect();
    (hits.len() == 1).then(|| hits[0])
}

/// Whether `ins` stores a register's byte at +`at` of something.
fn writes_byte(ins: &[Ins], at: i64) -> bool {
    ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"^byte ptr \[r\w+ \+ {at:#x}\], \w+l$"), &x.op_str).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + 0x10 * i as u64, size: 0x10, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.101989's, two Vecs of nine.
    const TAKES: &str = "lea rbx, [r12 + 0x198]; lea rsi, [rip + 0x450a63c]; call 0x13a5f858; mov qword ptr [r12 + 0x1a8], rax; \
        lea r12, [rsp + 0x80]; mov rbx, qword ptr [rip + 0x100]; movaps xmm0, xmmword ptr [rsp + 0x50]; mov rdi, r14; mov rsi, r12; call rbx; \
        lea rbx, [r15 + 0x1b0]; mov r12, qword ptr [r15 + 0x1c0]; mov rbx, qword ptr [rip + 0x200]; mov rdi, r14; call rbx; ret ";

    #[test]
    fn gives_each_vec_the_function_called_for_its_listeners() {
        // The slots: the instruction's end (0x10 each here) plus what is written.
        assert_eq!(takes_vecs(&ins(TAKES), 0x198), [(0x198, 0x1000 + 0x60 + 0x100), (0x1b0, 0x1000 + 0xd0 + 0x200)]);
        assert!(takes_vecs(&ins(TAKES), 0x190).is_empty());                                     // no Vec of the row
        assert!(takes_vecs(&ins(&TAKES.replace("call rbx", "call 0x5000")), 0x198).is_empty());   // the pointer is not called
    }

    #[test]
    fn key_input_is_what_is_hovered_ends_with() {
        let f = "call 0x1663b260; cmp byte ptr [rbx + 0x43f2], 1; setne al; add rsp, 0x10; ret ";
        assert_eq!(key_input(&ins(f)), Some(0x43f2));
        assert_eq!(key_input(&ins(&f.replace("setne", "sete"))), None);
        assert_eq!(key_input(&ins(&f.replace("], 1", "], 2"))), None);
        assert_eq!(key_input(&ins(&format!("{f}; {f}"))), None);
    }

    #[test]
    fn the_key_byte_is_written_from_a_register() {
        assert!(writes_byte(&ins("mov byte ptr [r8 + 0x43f2], sil "), 0x43f2));
        assert!(!writes_byte(&ins("mov byte ptr [r8 + 0x43f2], sil "), 0x43f0));
        assert!(!writes_byte(&ins("cmp byte ptr [r8 + 0x43f2], sil "), 0x43f2));
    }
}
