//! Ports `sym_bytes_static_clone`, `_ws_buffer_frames`, `sym_rest_encode_body` and `_rest_future`
//! (phxpatch.py): outgoing gateway frames and the REST hooks.
use super::util::{Fields, Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }

/// `{"rest_future_size": _rest_future(img)["size"]}`.
pub fn rest_future_size(_s: &Scan) -> R<Fields> { super::not_ported("_rest_future") }
