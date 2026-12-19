//! Ports `_lx_footer_text` (phxpatch.py): the settings footer (LINUX_FOOTER_NAMES and its fields).
use super::util::{Fields, Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }

/// `_lx_footer_text(img)["fields"]`.
pub fn fields(_s: &Scan) -> R<Fields> { super::not_ported("_lx_footer_text fields") }
