//! Ports `sym_gateway_peek` and `_linux_gateway` (phxpatch.py): the gateway hooks on Linux.
use super::util::{Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }
