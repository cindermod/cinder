//! What drawing over all of a window and following the mouse need (runtime/platform/linux/over_window.cpp).
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989 and 2.0.102204.
//!
//!   - window_draw_roots: gpui's `Window::draw_roots(&mut self, &mut App)`: draws the window's view, then what was put off,
//!     the prompt, the dragged item and the tooltip. What is painted after it is on top of everything. The one function
//!     that says "Unexpectedly absent TooltipRequest"; `Window::draw` is its one caller.
//!   - window_dispatch_event: gpui's `Window::dispatch_event(&mut self, PlatformInput, &mut App) -> DispatchEventResult`,
//!     which every mouse and key event goes through. It alone uses the events' names. The result comes in eax and edx.
//!   - field window_mouse: the Window's mouse_position, two f32. dispatch_event stores it for each kind of mouse and drag
//!     event, and draw_roots reads both halves, to know what is under the mouse.
use super::util::{one, parse_int, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};

/// The mouse events of PlatformInput with their place in the enum (gpui's own debug names).
const EVENTS: [(u64, &str); 5] = [(3, "mouse_down"), (4, "mouse_up"), (6, "mouse_move"), (7, "mouse_exited"), (8, "scroll")];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "window_draw_roots" => draw_roots(s),
        "window_dispatch_event" => dispatch_event(s),
        _ => Err(Miss::Error(format!("overlay has no {name}"))),
    }
}

fn draw_roots(s: &Scan) -> R<u64> {
    let f = one(s.string_funcs("Unexpectedly absent TooltipRequest"), "window_draw_roots")?;
    let callers = s.lx_callers(f).len();
    if callers != 1 { miss!("window_draw_roots: {f:#x} has {callers} callers, not Window::draw alone"); }
    Ok(f)
}

/// The function that uses the events' names, a table of `&str` data in enum order.
fn dispatch_event(s: &Scan) -> R<u64> {
    let named = |t: u64| EVENTS.iter().all(|&(i, n)| {
        let p = s.qword(t + 8 * i);
        p != 0 && *s.img.read(p, n.len() as u64) == *n.as_bytes()
    });
    let (place, name) = EVENTS[3];
    let mut fs = BTreeSet::new();
    for text in s.strings(name) {
        for at in s.qword_hits(text) {
            let table = at.wrapping_sub(8 * place);
            if named(table) { fs.extend(s.refs(table).into_iter().filter_map(|r| s.lx_fn(r)).map(|f| f.0)); }
        }
    }
    one(fs, "window_dispatch_event (uses the events' names)")
}

pub fn fields(s: &Scan) -> R<Fields> {
    let at = mouse(&s.lx_body(dispatch_event(s)?, None)?, &s.lx_body(draw_roots(s)?, None)?)?;
    Ok(vec![("window_mouse".into(), at)])
}

/// The offset `dispatch` stores an xmm's 8 bytes at more often than anywhere else, and `draw` loads two f32 from.
fn mouse(dispatch: &[Ins], draw: &[Ins]) -> R<i64> {
    let mut stores: BTreeMap<i64, usize> = BTreeMap::new();
    for x in dispatch.iter().filter(|x| matches!(x.mnemonic.as_str(), "movsd" | "movq" | "movlps")) {
        let Some(m) = rmatch(r"^qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\], xmm\d+$", &x.op_str) else { continue };
        if &m[1] != "rsp" { *stores.entry(parse_int(&m[2]).unwrap_or(0)).or_default() += 1; }
    }
    // Mouse down, up, pressure, move, exited and scroll, and a file drag's enter, move and drop.
    let at = one(stores.iter().filter(|(_, n)| **n >= 6).map(|(at, _)| *at), "window_mouse: what dispatch_event stores")?;
    let loads = |at: i64| draw.iter().any(|x| x.mnemonic == "movss" && rmatch(&format!(r"^xmm\d+, dword ptr \[r\w+ \+ {at:#x}\]$"), &x.op_str).is_some());
    if !loads(at) || !loads(at + 4) { miss!("window_mouse: draw_roots does not read {at:#x} as two numbers"); }
    Ok(at)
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

    #[test]
    fn the_mouse_is_where_dispatch_event_stores_and_draw_roots_reads() {
        let stores = "movsd qword ptr [rcx + 0x4300], xmm0; movq qword ptr [rdx + 0x4300], xmm1; movlps qword ptr [rax + 0x4300], xmm0; \
            movsd qword ptr [rsp + 0x64], xmm0; movlps qword ptr [r14 + 0x240], xmm0";
        let dispatch = ins(&format!("{stores}; {stores}"));
        let draw = "movss xmm0, dword ptr [rcx + 0x4300]; movss xmm1, dword ptr [rcx + 0x4304]";
        assert_eq!(mouse(&dispatch, &ins(draw)), Ok(0x4300));
        assert!(mouse(&ins(stores), &ins(draw)).is_err());                                    // too few kinds of events
        assert!(mouse(&dispatch, &ins(&draw.replace("0x4304", "0x4308"))).is_err());          // not two numbers in a row
        let twice = ins(&format!("{stores}; {stores}; {0}; {0}", stores.replace("0x4300", "0x4400")));
        assert!(mouse(&twice, &ins(draw)).is_err());                                          // two places
    }
}
