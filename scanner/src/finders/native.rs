//! Ports `_linux_native` (phxpatch.py): the native settings page builders (LINUX_NATIVE_NAMES).
use super::util::{Fields, Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }

/// `_linux_native(img)["fields"]`.
pub fn fields(_s: &Scan) -> R<Fields> { super::not_ported("_linux_native fields") }
