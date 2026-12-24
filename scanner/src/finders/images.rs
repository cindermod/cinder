//! Pictures in text on Linux (core/inline_icons.cpp): no Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - field render_image_shift: how far RenderImage's fields sit past where the runtime first built them,
//!     0 or 8, from gpui's RenderImage::new: id +0xf0, frames +0xf8, scale +0x138 = 1.0, and the bytes
//!     +0x50 = 2 and +0xe4 = -1, each S later. With 8 there is a new first field, an Arc of nothing
//!     (0x10 bytes, counts 1 and 1). Every constructor found must agree (as phxpatch.py _render_image_shift).
//!   - paint_image: Window::paint_image(&mut self, bounds, bounds, corners, Arc<RenderImage>, frame,
//!     grayscale), the only function gpui's img element calls that reads its fifth argument as a
//!     RenderImage. The runtime builds that image itself, so a function that reads it elsewhere is refused.
use super::util::{find_bytes, one, parse_int, rmatch, rsearch, Fields, Miss, Scan, LX_GPUI, R};
use crate::dis::Ins;
use std::collections::BTreeSet;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "paint_image" => paint_image(s),
        _ => Err(Miss::Error(format!("images has no {name}"))),
    }
}

/// `render_image_shift`.
pub fn image_fields(s: &Scan) -> R<Fields> { Ok(vec![("render_image_shift".into(), shift(s)?)]) }

fn shift(s: &Scan) -> R<i64> {
    let (d, t0) = (s.img.text_bytes(), s.img.text.0);
    let mut hits = BTreeSet::new();
    for sh in [0i64, 8] {
        // mov dword ptr [reg + 0x138 + S], 1.0
        let pat = format!(r"\xc7[\x80-\x87]\x{:02x}\x01\x00\x00\x00\x00\x80\x3f", 0x38 + sh);
        for (at, _) in find_bytes(s.img.pool(), &pat, d) {
            let Some((b, e)) = s.lx_fn(t0 + at as u64) else { continue };
            if e - b <= 0x400 && constructs(&s.disasm(b, e)?, sh) { hits.insert(sh); }
        }
    }
    one(hits, "render_image_shift (RenderImage::new)")
}

/// Whether `ins` is a RenderImage::new whose fields sit `sh` bytes later.
fn constructs(ins: &[Ins], sh: i64) -> bool {
    let has = |op: String| ins.iter().any(|x| x.mnemonic.starts_with("mov") && x.op_str.starts_with(&op));
    let scale = format!(r"^dword ptr \[(r\w+) \+ {:#x}\], 0x3f800000$", 0x138 + sh);
    ins.iter().filter_map(|x| rmatch(&scale, &x.op_str)).any(|m| {
        let r = &m[1];
        let first = if sh == 0 { has(format!("qword ptr [{r}], 0")) } else {
            has(format!("qword ptr [{r}], rax")) && has("qword ptr [rax], 1".into()) && has("qword ptr [rax + 8], 1".into())
                && has("edi, 0x10".into()) && has("esi, 8".into())
        };
        first && has(format!("qword ptr [{r} + {:#x}], r", 0xf0 + sh)) && has(format!("byte ptr [{r} + {:#x}], 2", 0x50 + sh))
            && has(format!("dword ptr [{r} + {:#x}], 0xffffffff", 0xe4 + sh))
            && [0xf8, 0x108, 0x118, 0x128].iter().all(|o| has(format!("xmmword ptr [{r} + {:#x}], xmm", o + sh)))
    })
}

fn paint_image(s: &Scan) -> R<u64> {
    let sh = shift(s)?;
    let mut called = BTreeSet::new();
    for f in s.location_funcs_any(&format!("{LX_GPUI}elements/img.rs")) {
        called.extend(s.lx_body(f, None)?.iter().filter(|x| x.mnemonic == "call").filter_map(|x| parse_int(&x.op_str)).map(|a| a as u64));
    }
    let mut hits = BTreeSet::new();
    for f in called {
        let Some((b, e)) = s.lx_fn(f) else { continue };
        if b == f && e - b > 0x400 && paints(&s.disasm(b, e)?, sh) { hits.insert(b); }
    }
    one(hits, "paint_image")
}

/// Whether `ins` keeps its fifth argument and reads it as an ArcInner<RenderImage> with that shift: what
/// comes before the id is compared with -1, the byte after it, the id and the frames behind it.
fn paints(ins: &[Ins], sh: i64) -> bool {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
    let Some(arc) = head.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(r"^(r\w+), r8$", &x.op_str)).map(|m| m[1].to_string()) else { return false };
    let reads = |size: &str, at: i64| ins.iter().any(|x| x.op_str.contains(&format!(", {size} ptr [{arc} + {:#x}]", at + sh)));
    let none = ins.windows(2).any(|w| rsearch(&format!(r"^(e\w+|r\d+d), dword ptr \[{arc} \+ {:#x}\]$", 0xf4 + sh), &w[0].op_str)
        .is_some_and(|m| w[1].mnemonic == "cmp" && w[1].op_str == format!("{}, -1", &m[1])));
    none && reads("byte", 0xf8) && reads("qword", 0x100) && reads("qword", 0x108)
}

#[cfg(test)]
mod tests {
    use super::super::message::tests::code;
    use super::*;

    const NEW: [&str; 18] = [
        "mov edi, 0x10", "mov esi, 8", "call 0x99", "mov qword ptr [rax], 1", "mov qword ptr [rax + 8], 1",
        "mov qword ptr [rbx + 0xf8], r15", "mov dword ptr [rbx + 0x140], 0x3f800000", "movups xmmword ptr [rbx + 0x100], xmm0",
        "movups xmmword ptr [rbx + 0x110], xmm1", "movups xmmword ptr [rbx + 0x120], xmm2", "movups xmmword ptr [rbx + 0x130], xmm3",
        "mov qword ptr [rbx], rax", "mov qword ptr [rbx + 8], 0", "mov dword ptr [rbx + 0x10], 0", "mov byte ptr [rbx + 0x58], 2",
        "mov dword ptr [rbx + 0xec], 0xffffffff", "mov rax, rbx", "ret",
    ];

    #[test]
    fn a_render_image_is_known_by_its_constructor() {
        assert!(constructs(&code(&NEW), 8));
        assert!(!constructs(&code(&NEW), 0));
        for gone in [3, 5, 7, 11, 14, 15] {   // any field elsewhere: not that image
            let l: Vec<&str> = NEW.iter().enumerate().filter(|(i, _)| *i != gone).map(|(_, l)| *l).collect();
            assert!(!constructs(&code(&l), 8), "without {}", NEW[gone]);
        }
    }

    #[test]
    fn the_painter_reads_its_fifth_argument_as_that_image() {
        let f = ["mov r13, r9", "mov rbx, r8", "call 0x99", "mov ecx, dword ptr [rbx + 0xfc]", "cmp ecx, -1",
                 "movzx ebp, byte ptr [rbx + 0x100]", "mov rsi, qword ptr [rbx + 0x108]", "mov rdx, qword ptr [rbx + 0x110]"];
        assert!(paints(&code(&f), 8));
        assert!(!paints(&code(&f), 0));
        let other: Vec<&str> = f.iter().map(|l| if *l == "mov rbx, r8" { "mov rbx, rcx" } else { l }).collect();
        assert!(!paints(&code(&other), 8));
    }
}
