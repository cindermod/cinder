//! Ports `_lx_crash_gate` / `_lx_crash_gate_n`, `_lx_paint_line`, `_lx_text_align_x` /
//! `_lx_text_align`, `_lx_rich_text_glyph_runs` and `_lx_paint_svg` (phxpatch.py).
use super::util::{Fields, Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }

/// `{"text_run_size": _lx_text_align(img)[1]}`.
pub fn text_run_size(_s: &Scan) -> R<Fields> { super::not_ported("_lx_text_align") }
