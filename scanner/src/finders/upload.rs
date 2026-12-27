//! The chat composer's "+" on Linux (plugins/betterUploadButton/native.cpp): no Python finder,
//! cinder-scan only (LINUX_RUST_ONLY).
//!
//!   - composer_plus_clicked: `plus_clicked(&mut ChatPaneView, click count, &mut Window, &mut App)`,
//!     which uploads on a double click (count 2) and else opens or closes the menu. As on Windows,
//!     from its click listener: a leaf that takes the click count from the event (1 for a keyboard
//!     click) and jumps to it.
//!   - composer_render: the one function using "ta-attach", the "+" element's id. Its second
//!     argument is the same view.
//!   - field composer_plus_bounds: the view's Rc cell with the "+" button's bounds, which
//!     composer_render clones right after making the button and gives to a canvas whose prepaint
//!     writes four floats at cell + 0x10. The view is known by the two fields plus_clicked reads of
//!     its own.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

/// mov rax, rsi; mov rdi, [rdi + _]; mov esi, 1; cmp byte ptr [rdi + _], 2; je _; mov rsi, [rdi + _]; mov rdi, rax; jmp
/// (straight there, or through the .got as both builds read do)
const LISTENER: &str = r"\x48\x89\xf0\x48\x8b\x7f.\xbe\x01\x00\x00\x00\x80\x7f.\x02\x74.\x48\x8b\x77.\x48\x89\xc7(?:\xe9|\xff\x25)";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "composer_plus_clicked" => Ok(clicked(s)?.f),
        "composer_render" => Ok(render(s)?.0),
        _ => Err(Miss::Error(format!("upload has no {name}"))),
    }
}

pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("composer_plus_bounds".into(), render(s)?.1)]) }

struct Clicked {
    f: u64,
    /// The view's fields it compares: with 2, and with 0.
    view: [i64; 2],
}

fn clicked(s: &Scan) -> R<Arc<Clicked>> {
    s.memo("_lx_plus_clicked", || {
        let mut hits = BTreeSet::new();
        for &t in s.lx_scan(LISTENER, Some(0x40), None).keys() {
            let Some(f) = s.lx_body(t, None)?.last().filter(|x| x.mnemonic == "jmp").and_then(|x| parse_int(&x.op_str)) else { continue };
            let Some((b, e)) = s.lx_fn(f as u64).filter(|&(b, e)| b == f as u64 && e - b <= 0x200) else { continue };
            if let Some(view) = view_fields(&s.disasm(b, e)?) { hits.insert((b, view)); }
        }
        let (f, view) = one(hits, "composer_plus_clicked")?;
        Ok(Clicked { f, view })
    })
}

/// Whether a function is plus_clicked's shape: it checks the view's state first (`cmp [view], 1`),
/// compares its second argument, the count, with 2, and a field of the view with 2 and one with 0.
fn view_fields(ins: &[Ins]) -> Option<[i64; 2]> {
    let kept = |arg: &str| ins.iter().take(16).filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).map(|m| m[1].to_string()));
    let (view, count) = (kept("rdi")?, kept("rsi")?);
    let cmp = |ops: &str| ins.iter().any(|x| x.mnemonic == "cmp" && x.op_str == ops);
    if !ins.iter().take(12).any(|x| x.mnemonic == "cmp" && x.op_str == "dword ptr [rdi], 1") || !cmp(&format!("{count}, 2")) { return None; }
    let field = |size: &str, with: &str| one(ins.iter().filter(|x| x.mnemonic == "cmp")
        .filter_map(|x| rmatch(&format!(r"{size} ptr \[{view} \+ (0x[0-9a-f]+)\], {with}$"), &x.op_str).and_then(|m| parse_int(&m[1]))), "").ok();
    Some([field("dword", "2")?, field("qword", "0")?])
}

fn render(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_composer_render", || {
        let f = one(s.funcs_referencing("ta-attach")?.into_iter().map(|f| f.0), "composer_render (uses \"ta-attach\")")?;
        let ins = s.lx_body(f, None)?;
        let ids: BTreeSet<u64> = s.strings("ta-attach").into_iter().collect();
        let after: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "lea" && rip_target(&ins[i]).is_some_and(|t| ids.contains(&t))).collect();
        let mut hits = BTreeSet::new();
        for i in after {
            if let Some(h) = cell_cloned(&ins[i..(i + 32).min(ins.len())]) { hits.insert(h); }
        }
        let (slot, bounds, canvas) = one(hits, "composer_plus_bounds (the cell cloned after \"ta-attach\")")?;
        is_the_view(&ins, &slot, &clicked(s)?.view)?;
        writes_bounds(s, canvas)?;
        Ok((f, bounds))
    })
}

/// (the stack slot the view is loaded from, the field, the function it goes to) of an Rc cloned
/// from a field: `mov V, [rsp + S]; mov rdx, [V + F]; inc [rdx]; je ..`, then a call.
fn cell_cloned(ins: &[Ins]) -> Option<(String, i64, u64)> {
    for (i, w) in ins.windows(4).enumerate() {
        if !(w[0].mnemonic == "mov" && w[1].mnemonic == "mov" && w[2].mnemonic == "inc" && w[2].op_str == "qword ptr [rdx]" && w[3].mnemonic == "je") { continue; }
        let Some(v) = rmatch(r"(r\w+), qword ptr \[(rsp \+ 0x[0-9a-f]+)\]$", &w[0].op_str) else { continue };
        let Some(f) = rmatch(&format!(r"rdx, qword ptr \[{} \+ (0x[0-9a-f]+)\]$", &v[1]), &w[1].op_str) else { continue };
        let canvas = ins[i + 4..].iter().find(|x| x.mnemonic == "call").and_then(|x| parse_int(&x.op_str))?;
        return Some((v[2].to_string(), parse_int(&f[1])?, canvas as u64));
    }
    None
}

/// Checks that the stack slot holds the composer's view: the second argument is stored there, and
/// what is loaded from it has the two fields plus_clicked reads of its view.
fn is_the_view(ins: &[Ins], slot: &str, fields: &[i64; 2]) -> R<()> {
    let call = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len());
    let kept = one(ins[..call].iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"(r\w+), rsi$", &x.op_str).map(|m| m[1].to_string())), "composer_render's second argument")?;
    if !ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("qword ptr [{slot}], {kept}")) {
        miss!("composer_render does not keep its second argument at [{slot}]");
    }
    let load = format!(r"(r\w+), qword ptr \[{}\]$", regex::escape(slot));
    let mut read = BTreeSet::new();
    for (i, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "mov") {
        let Some(v) = rmatch(&load, &x.op_str) else { continue };
        for y in ins[i + 1..].iter().take(16).take_while(|y| !matches!(y.mnemonic.as_str(), "call" | "jmp" | "ret")) {
            for f in fields {
                if y.mnemonic == "cmp" && y.op_str.contains(&format!("ptr [{} + {f:#x}], ", &v[1])) { read.insert(*f); }
            }
            if y.op_str.starts_with(&format!("{}, ", &v[1])) { break; }
        }
    }
    if read.len() != 2 { miss!("composer_render's [{slot}] has the fields {read:x?}, not {fields:x?}"); }
    Ok(())
}

/// Checks that the canvas made from the cell writes the bounds it is laid out with, four floats, at
/// cell + 0x10: a boxed FnOnce of one word {drop, 8, 8, call_once}, made in the function `canvas` calls.
fn writes_bounds(s: &Scan, canvas: u64) -> R<()> {
    let mut found = BTreeSet::new();
    for f in s.lx_direct(&s.lx_body(canvas, Some(0x200))?) {
        let Some((b, e)) = s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x200) else { continue };
        for v in s.disasm(b, e)?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
            if v % 8 != 0 || s.qword(v + 8) != 8 || s.qword(v + 16) != 8 { continue; }
            let Some((b, e)) = s.lx_fn(s.qword(v + 24)).filter(|&(b, e)| e - b <= 0x40) else { continue };
            if stores_bounds(&s.disasm(b, e)?) { found.insert(b); }
        }
    }
    one(found, "what writes the \"+\" button's bounds").map(|_| ())
}

fn stores_bounds(ins: &[Ins]) -> bool {
    let has = |m: &str, o: &str| ins.iter().any(|x| x.mnemonic == m && x.op_str == o);
    has("mov", "rax, qword ptr [rdi]") && has("movups", "xmm0, xmmword ptr [rsi]") && has("movups", "xmmword ptr [rax + 0x10], xmm0")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// 2.0.101989's composer_plus_clicked, the calls between left out.
    const CLICKED: &str = "sub rsp, 0x80; cmp dword ptr [rdi], 1; jne 0xea4b275; mov rbx, rcx; mov r15, rdx; mov r12, rsi; mov r14, rdi; \
        cmp dword ptr [r14 + 0x1150], 2; jne 0xea4b21d; cmp r12, 2; je 0xea4b223; cmp qword ptr [r14 + 0x1160], 0; je 0xea4b286; ret ";

    #[test]
    fn the_listener_jumps_either_way() {
        // 2.0.101989's, up to the jump.
        const HEAD: &[u8] = b"\x48\x89\xf0\x48\x8b\x7f\x08\xbe\x01\x00\x00\x00\x80\x7f\x2e\x02\x74\x04\x48\x8b\x77\x08\x48\x89\xc7";
        let found = |jump: &[u8]| crate::finders::util::bre(LISTENER).is_match(&[HEAD, jump].concat());
        assert!(found(b"\xff\x25\x99\xf0\xde\x0c") && found(b"\xe9\x99\xf0\xde\x0c"));
        assert!(!found(b"\xff\x15\x99\xf0\xde\x0c"), "a call comes back here");
    }

    #[test]
    fn plus_clicked_is_known_by_its_checks() {
        assert_eq!(view_fields(&code(CLICKED)), Some([0x1150, 0x1160]));
        for (from, to) in [("cmp dword ptr [rdi], 1", "cmp dword ptr [rdi], 2"), ("cmp r12, 2", "cmp r15, 2"), ("[r14 + 0x1160]", "[r15 + 0x1160]")] {
            assert!(CLICKED.contains(from), "{from}");
            assert_eq!(view_fields(&code(&CLICKED.replacen(from, to, 1))), None, "{from} -> {to}");
        }
    }

    #[test]
    fn the_bounds_cell_is_the_one_cloned() {
        let f = "lea rdx, [rip - 0x10]; mov rax, qword ptr [rsp + 0x28]; mov rdx, qword ptr [rax + 0x478]; inc qword ptr [rdx]; je 0x100; lea rdi, [rsp + 0xc00]; call 0xe78655b; ret ";
        assert_eq!(cell_cloned(&code(f)), Some(("rsp + 0x28".into(), 0x478, 0xe78655b)));
        assert_eq!(cell_cloned(&code(&f.replace("[rax + 0x478]", "[rcx + 0x478]"))), None);
        assert_eq!(cell_cloned(&code(&f.replace("inc qword ptr [rdx]", "mov rcx, rdx"))), None);
    }

    #[test]
    fn the_slot_must_hold_the_view() {
        let f = "mov rbp, rsi; call 0x1; mov qword ptr [rsp + 0x28], rbp; mov rsi, qword ptr [rsp + 0x28]; cmp dword ptr [rsi + 0x1150], 2; \
            jne 0x9; cmp qword ptr [rsi + 0x1160], 0; ret ";
        assert!(is_the_view(&code(f), "rsp + 0x28", &[0x1150, 0x1160]).is_ok());
        assert!(is_the_view(&code(&f.replace("[rsp + 0x28], rbp", "[rsp + 0x28], rbx")), "rsp + 0x28", &[0x1150, 0x1160]).is_err());
        assert!(is_the_view(&code(&f.replace("0x1160", "0x1168")), "rsp + 0x28", &[0x1150, 0x1160]).is_err());
    }

    #[test]
    fn the_canvas_writes_four_floats_after_the_counts() {
        let f = "push rax; mov rax, qword ptr [rdi]; mov qword ptr [rsp], rax; movups xmm0, xmmword ptr [rsi]; movups xmmword ptr [rax + 0x10], xmm0; dec qword ptr [rax]; ret ";
        assert!(stores_bounds(&code(f)));
        assert!(!stores_bounds(&code(&f.replace("rax + 0x10", "rax + 0x18"))));
    }
}
