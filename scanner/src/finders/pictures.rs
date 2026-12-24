//! Where Phoenix draws pictures, for pictures in text (core/inline_icons.cpp, with images.rs's field) and for
//! showing some without their colours (platform/linux/grey_images.cpp).
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989; 2.0.101686 has
//! paint_image only: its element panics don't name the element's type.
//!
//!   - paint_image: gpui's `Window::paint_image(&mut self, bounds, image bounds, corner radii, Arc<RenderImage>, frame,
//!     grayscale) -> Result<()>`, the last one on the stack. The one function of window/discord_hdr.rs that says "the
//!     atlas built no tile".
//!   - div_element_paint: the paint in dyn ElementObject's table for gpui's Div, a small function that calls
//!     `Drawable<Div>::paint`. The table is the one ui_div_into_any puts into the AnyElement it makes.
//!     `Drawable<E>::paint(out, self, window, cx)` panics with "must call prepaint before paint: element `<E>`", so it
//!     refers to that text and to E's type name.
use super::util::{hex, one, rip_target, Miss, Scan, LX_GPUI, R};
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

pub(super) fn paint_image(s: &Scan) -> R<u64> {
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
