//! Ports `sym_icon_names` and `_linux_settings` (phxpatch.py): the Cinder category in User Settings.
use super::util::{Fields, Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }

/// `_linux_settings(img)["fields"]`.
pub fn fields(_s: &Scan) -> R<Fields> { super::not_ported("_linux_settings fields") }
