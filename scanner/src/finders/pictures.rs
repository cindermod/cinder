//! Where Phoenix draws pictures: for plugins' own (core/inline_icons.cpp) and for showing some without their
//! colours (platform/linux/grey_images.cpp). cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//! Checked on 2.0.101686 and 2.0.101989; the former has no div_element_paint: its element panics don't name the
//! element's type.
//!
//!   - paint_image: gpui's `Window::paint_image(&mut self, bounds, image bounds, corner radii, Arc<RenderImage>, frame,
//!     grayscale) -> Result<()>`, the last one on the stack. The one function of window/discord_hdr.rs that says "the
//!     atlas built no tile".
//!   - div_element_paint: the paint in dyn ElementObject's table for gpui's Div, a small function that calls
//!     `Drawable<Div>::paint`. The table is the one ui_div_into_any puts into the AnyElement it makes.
//!     `Drawable<E>::paint(out, self, window, cx)` panics with "must call prepaint before paint: element `<E>`", so it
//!     refers to that text and to E's type name.
//!   - field render_image_shift: how gpui's RenderImage is laid out, which core/inline_icons.cpp builds itself (its
//!     comment has the layout). Read where Phoenix makes one, where it draws one, and in the two small functions that
//!     hand a frame's size and pixels over (render_image_shift below).
use super::util::{esc, hex, le32, one, rip_target, rmatch, rsearch, Fields, Miss, Scan, LX_GPUI, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

const NO_PREPAINT: &str = "*must call prepaint before paint: element `";
const DIV: &str = "gpui::elements::div::Div";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "paint_image" => paint_image(s),
        "div_element_paint" => div_element_paint(s),
        _ => Err(Miss::Error(format!("pictures has no {name}"))),
    }
}

fn paint_image(s: &Scan) -> R<u64> {
    let tile = s.string_funcs("the atlas built no tile");
    let hdr = s.location_funcs_any(&format!("{LX_GPUI}window/discord_hdr.rs"));
    one(tile.intersection(&hdr).copied(), "paint_image")
}

/// `Drawable<E>::paint` for the element type of that name.
fn drawable_paint(s: &Scan, element: &str) -> R<u64> {
    let paints = s.memo("pictures: drawable paints", || Ok(s.string_funcs(NO_PREPAINT)))?;
    if paints.is_empty() { miss!("no paint names its element on this build"); }
    let named = s.string_funcs(element);
    one(paints.intersection(&named).copied(), &format!("{element}'s paint"))
}

fn div_element_paint(s: &Scan) -> R<u64> {
    let paint = hex(drawable_paint(s, DIV)?);
    let into_any = super::native::symbol(s, "ui_div_into_any")?;
    let (b, e) = s.func_of(into_any)?;
    let mut hits = BTreeSet::new();
    for table in s.disasm(b, e)?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
        if table % 8 != 0 { continue; }
        for slot in 3..9 {   // after drop, size and align
            let Ok((b, e)) = s.func_of(s.qword(table + 8 * slot)) else { continue };
            if b == s.qword(table + 8 * slot) && e - b <= 0x80 && s.disasm(b, e)?.iter().any(|x| x.mnemonic == "call" && x.op_str == paint) {
                hits.insert(b);
            }
        }
    }
    one(hits, "div_element_paint")
}

/// {"render_image_shift": 0 or 8}: how far RenderImage's fields sit past where core/inline_icons.cpp first knew them.
/// 8 (both builds so far): it starts with a new field, an Arc of nothing. A window's list of drawn pictures holds a Weak
/// of it, and Phoenix gives a picture's place in the atlas back once that Arc is gone.
pub fn fields(s: &Scan) -> R<Fields> { Ok(vec![("render_image_shift".into(), render_image_shift(s)?)]) }

fn render_image_shift(s: &Scan) -> R<i64> {
    let mut shifts = BTreeSet::new();
    for shift in [0, 8] {
        // mov dword [reg + scale], 1.0
        let one_f32 = format!(r"\xc7[\x80-\x87]{}\x00\x00\x80\x3f", esc(&le32(0x138 + shift, "render image")?));
        for &f in s.lx_scan(&one_f32, None, None).keys() {
            let ins = s.lx_body(f, None)?;
            let Some(first) = constructor(&ins, shift) else { continue };
            if shift == 0 && first != "0" { miss!("render image: the constructor {f:#x} starts the image with {first}"); }
            if shift == 8 && !(first == "rax" && (unit_arc(&ins) || made_by_a_unit_arc(s, &ins)?)) {
                miss!("render image: the constructor {f:#x} doesn't start the image with an Arc of nothing");
            }
            shifts.insert(shift);
        }
    }
    let shift = one(shifts, "render image: the constructors' layout")?;
    let (b, e) = s.func_of(paint_image(s)?)?;
    let paint = s.disasm(b, e)?;
    if !draws(&paint, shift) || draws(&paint, 8 - shift) { miss!("render image: paint_image reads another layout than {shift}"); }
    // The frame: its size from RenderImage::render_size, its pixels in the closure that fills the atlas.
    let (mut sizes, mut pixels) = (0, 0);
    for f in s.lx_direct(&paint).into_iter().collect::<BTreeSet<u64>>() {
        let Some((b, e)) = s.lx_fn(f) else { continue };
        if e - b > 0x1000 { continue; }
        let ins = s.disasm(b, e)?;
        sizes += frame_size(&ins, shift) as usize;
        for table in ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target).filter(|t| t % 8 == 0) {
            // a closure's table: drop, size, align, call
            let Some((b, e)) = s.lx_fn(s.qword(table + 0x18)) else { continue };
            if b == s.qword(table + 0x18) && e - b <= 0x100 && frame_pixels(&s.disasm(b, e)?, shift) { pixels += 1; }
        }
    }
    if sizes == 0 || pixels == 0 { miss!("render image: {sizes} functions read a frame's size, {pixels} its pixels"); }
    Ok(shift)
}

/// If this makes a RenderImage with that shift, what it writes into the image's first 8 bytes.
fn constructor(ins: &[Ins], shift: i64) -> Option<String> {
    let has = |op: &str, text: String| ins.iter().any(|x| x.mnemonic == op && x.op_str.starts_with(&text));
    let at = |reg: &str, off: i64| format!("ptr [{reg} + {:#x}], ", off + shift);
    for x in ins.iter().filter(|x| x.mnemonic == "mov") {
        let Some(m) = rmatch(r"dword ptr \[(r\w+) \+ (0x[0-9a-f]+)\], 0x3f800000$", &x.op_str) else { continue };
        let reg = &m[1];
        if reg == "rsp" || m[2] != format!("{:#x}", 0x138 + shift) { continue; }
        let id = ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"qword {}r\w+$", regex::escape(&at(reg, 0xf0))), &x.op_str).is_some());
        let frames = [0xf8, 0x108, 0x118, 0x128].iter().all(|&o| has("movups", format!("xmmword {}xmm", at(reg, o))));
        if !id || !frames || !has("mov", format!("byte {}2", at(reg, 0x50))) || !has("mov", format!("dword {}0xffffffff", at(reg, 0xe4))) { continue; }
        let zeros = if shift == 0 { [format!("qword ptr [{reg}], 0"), format!("dword ptr [{reg} + 8], 0")] }
                    else { [format!("qword ptr [{reg} + 8], 0"), format!("dword ptr [{reg} + 0x10], 0")] };
        if !zeros.iter().all(|z| ins.iter().any(|x| x.mnemonic == "mov" && &x.op_str == z)) { continue; }
        let firsts: BTreeSet<&str> = ins.iter().filter(|x| x.mnemonic == "mov")
            .filter_map(|x| x.op_str.strip_prefix(&format!("qword ptr [{reg}], "))).collect();
        return Some(firsts.into_iter().collect::<Vec<_>>().join(" and "));
    }
    None
}

/// Allocates an Arc<()>: 0x10 bytes aligned to 8, both counts 1. rax has it.
fn unit_arc(ins: &[Ins]) -> bool {
    let is = |i: usize, op: &str, text: &str| ins.get(i).is_some_and(|x| x.mnemonic == op && x.op_str == text);
    (0..ins.len()).any(|i| is(i, "mov", "edi, 0x10") && is(i + 1, "mov", "esi, 8") && ins.get(i + 2).is_some_and(|x| x.mnemonic == "call")
        && (i + 3..i + 7).any(|j| is(j, "mov", "qword ptr [rax], 1") && is(j + 1, "mov", "qword ptr [rax + 8], 1")))
}

/// Where the image's first field is written (not where rax is put on the stack).
fn first_field(ins: &[Ins]) -> Option<usize> {
    ins.iter().position(|x| x.mnemonic == "mov" && x.op_str != "qword ptr [rsp], rax" && rmatch(r"qword ptr \[r\w+\], rax$", &x.op_str).is_some())
}

/// The last call before the image's first field is written is to a small function that makes the Arc.
fn made_by_a_unit_arc(s: &Scan, ins: &[Ins]) -> R<bool> {
    let Some(f) = first_field(ins).and_then(|end| s.lx_direct(&ins[..end]).last().copied()) else { return Ok(false) };
    let Some((b, e)) = s.lx_fn(f) else { return Ok(false) };
    Ok(b == f && e - b <= 0x80 && unit_arc(&s.disasm(b, e)?))
}

/// paint_image reads its 5th argument, the ArcInner (the image is 0x10 into it), as an image with that shift: the -1
/// (whole), the id, how many frames there are and, when they are not inline, their count again.
fn draws(ins: &[Ins], shift: i64) -> bool {
    let start = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let Some(arc) = start.iter().find_map(|x| x.op_str.strip_suffix(", r8").filter(|r| x.mnemonic == "mov" && r.starts_with('r') && !r.contains('['))) else {
        return false;
    };
    let reads = |size: &str, off: i64| ins.iter().any(|x| x.op_str.ends_with(&format!("{size} ptr [{arc} + {:#x}]", 0x10 + off + shift)));
    let whole = ins.windows(2).any(|w| w[0].mnemonic == "mov" && w[1].mnemonic == "cmp"
        && w[0].op_str.split_once(", ").is_some_and(|(to, from)| from == format!("dword ptr [{arc} + {:#x}]", 0x10 + 0xe4 + shift) && w[1].op_str == format!("{to}, -1")));
    whole && reads("qword", 0xf0) && reads("qword", 0xf8) && reads("qword", 0x108)
}

/// RenderImage::render_size(&self, frame) -> (u32, u32): a frame is 0x38 bytes, its width at 0x18 and height at 0x1c.
fn frame_size(ins: &[Ins], shift: i64) -> bool {
    let any = |op: &str, pattern: &str| ins.iter().any(|x| x.mnemonic == op && rmatch(pattern, &x.op_str).is_some());
    any("mov", &format!(r"r\w+, qword ptr \[rdi \+ {:#x}\]$", 0xf8 + shift)) && any("imul", r"r\w+, rsi, 0x38$")
        && any("mov", r"eax, dword ptr \[r\w+ \+ r\w+ \+ 0x18\]$") && any("mov", r"edx, dword ptr \[r\w+ \+ r\w+ \+ 0x1c\]$")
}

/// The closure that gives the atlas a frame: its size, and its bytes' pointer at 8 and length at 0x10.
fn frame_pixels(ins: &[Ins], shift: i64) -> bool {
    let any = |pattern: &str| ins.iter().any(|x| x.mnemonic == "mov" && rsearch(pattern, &x.op_str).is_some());
    any(&format!(r", qword ptr \[r\w+ \+ {:#x}\]$", 0xf8 + shift))
        && ins.iter().any(|x| x.mnemonic == "imul" && rmatch(r"r\w+, r\w+, 0x38$", &x.op_str).is_some())
        && [" \\+ 8", " \\+ 0x10", " \\+ 0x18"].iter().all(|o| any(&format!(r", qword ptr \[r\w+ \+ r\w+{o}\]$")))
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
    fn without(lines: &[&str], i: usize) -> Vec<Ins> {
        let mut c = lines.to_vec();
        c.remove(i);
        code(&c)
    }

    const NEW: [&str; 11] = ["mov qword ptr [rbx + 0xf8], r12", "mov dword ptr [rbx + 0x140], 0x3f800000",
        "movups xmmword ptr [rbx + 0x100], xmm0", "movups xmmword ptr [rbx + 0x110], xmm1", "movups xmmword ptr [rbx + 0x120], xmm2",
        "movups xmmword ptr [rbx + 0x130], xmm3", "mov qword ptr [rbx], rax", "mov qword ptr [rbx + 8], 0", "mov dword ptr [rbx + 0x10], 0",
        "mov byte ptr [rbx + 0x58], 2", "mov dword ptr [rbx + 0xec], 0xffffffff"];
    const FIRST: [&str; 11] = ["mov qword ptr [r14 + 0xf0], rax", "mov dword ptr [r14 + 0x138], 0x3f800000",
        "movups xmmword ptr [r14 + 0xf8], xmm0", "movups xmmword ptr [r14 + 0x108], xmm1", "movups xmmword ptr [r14 + 0x118], xmm2",
        "movups xmmword ptr [r14 + 0x128], xmm3", "mov qword ptr [r14], 0", "mov dword ptr [r14 + 8], 0", "nop", "mov byte ptr [r14 + 0x50], 2",
        "mov dword ptr [r14 + 0xe4], 0xffffffff"];

    #[test]
    fn a_constructor_writes_every_field_the_runtime_writes() {
        assert_eq!(constructor(&code(&NEW), 8).as_deref(), Some("rax"));
        assert_eq!(constructor(&code(&FIRST), 0).as_deref(), Some("0"));
        assert_eq!(constructor(&code(&NEW), 0), None);
        assert_eq!(constructor(&code(&FIRST), 8), None);
        for i in (0..NEW.len()).filter(|&i| i != 6) {
            assert_eq!(constructor(&without(&NEW, i), 8), None, "without {}", NEW[i]);
        }
        // another first field: the caller refuses it
        let mut c = NEW;
        c[6] = "mov qword ptr [rbx], r15";
        assert_eq!(constructor(&code(&c), 8).as_deref(), Some("r15"));
    }

    #[test]
    fn an_arc_of_nothing() {
        const ARC: [&str; 7] = ["mov edi, 0x10", "mov esi, 8", "call 0x1000", "test rax, rax", "je 0x2000", "mov qword ptr [rax], 1", "mov qword ptr [rax + 8], 1"];
        assert!(unit_arc(&code(&ARC)));
        for i in [0, 1, 2, 5, 6] { assert!(!unit_arc(&without(&ARC, i)), "without {}", ARC[i]); }
        let mut bigger = ARC;
        bigger[0] = "mov edi, 0x18";
        assert!(!unit_arc(&code(&bigger)));
    }

    #[test]
    fn the_first_field_is_not_the_stack() {
        // 0x160ca01c keeps the frames' capacity on the stack before it asks for the Arc
        let c = code(&["mov qword ptr [rsp], rax", "call 0x1000", "mov qword ptr [rbx + 0xf8], r12", "mov qword ptr [rbx], rax"]);
        assert_eq!(first_field(&c), Some(3));
        assert_eq!(first_field(&c[..3]), None);
    }

    const PAINT: [&str; 7] = ["mov r13, r9", "mov rbx, r8", "call 0x1000", "mov ecx, dword ptr [rbx + 0xfc]", "cmp ecx, -1",
                              "mov rsi, qword ptr [rbx + 0x108]", "mov rax, qword ptr [rbx + 0x110]"];

    #[test]
    fn paint_image_reads_the_same_layout() {
        let with = |more: &[&str]| code(&[&PAINT[..], more].concat());
        assert!(draws(&with(&["mov rax, qword ptr [rbx + 0x120]"]), 8));
        assert!(!draws(&with(&["mov rax, qword ptr [rbx + 0x120]"]), 0));
        assert!(!draws(&with(&["mov rax, qword ptr [r14 + 0x120]"]), 8));   // not the picture
        for i in [1, 3, 4, 5, 6] {
            let mut c = without(&PAINT, i);
            c.extend(code(&["mov rax, qword ptr [rbx + 0x120]"]));
            assert!(!draws(&c, 8), "without {}", PAINT[i]);
        }
    }

    #[test]
    fn a_frames_size_and_pixels() {
        const SIZE: [&str; 4] = ["mov rcx, qword ptr [rdi + 0x100]", "imul rcx, rsi, 0x38", "mov eax, dword ptr [rdi + rcx + 0x18]", "mov edx, dword ptr [rdi + rcx + 0x1c]"];
        assert!(frame_size(&code(&SIZE), 8) && !frame_size(&code(&SIZE), 0));
        for i in 0..SIZE.len() { assert!(!frame_size(&without(&SIZE, i), 8), "without {}", SIZE[i]); }
        const PIXELS: [&str; 5] = ["mov rdx, qword ptr [rax + 0x100]", "imul rdx, rcx, 0x38", "mov rsi, qword ptr [rax + rdx + 8]",
                                   "mov rcx, qword ptr [rax + rdx + 0x10]", "mov rax, qword ptr [rax + rdx + 0x18]"];
        assert!(frame_pixels(&code(&PIXELS), 8) && !frame_pixels(&code(&PIXELS), 0));
        for i in 0..PIXELS.len() { assert!(!frame_pixels(&without(&PIXELS, i), 8), "without {}", PIXELS[i]); }
    }
}
