//! Ports `_lx_scroll_handle_new`, `_lx_hitbox_is_hovered` and the field finders `_lx_element_id`,
//! `_lx_viewport`, `_lx_scroll_handle`, `_lx_rail_items`, `_lx_listener_fields`,
//! `_lx_request_frame_force` (phxpatch.py).
use super::util::{Fields, Scan, R};

pub fn symbol(_s: &Scan, name: &str) -> R<u64> { super::not_ported(name) }
pub fn element_id(_s: &Scan) -> R<Fields> { super::not_ported("_lx_element_id") }
pub fn viewport(_s: &Scan) -> R<Fields> { super::not_ported("_lx_viewport") }
pub fn scroll_handle(_s: &Scan) -> R<Fields> { super::not_ported("_lx_scroll_handle") }
pub fn rail_items(_s: &Scan) -> R<Fields> { super::not_ported("_lx_rail_items") }
pub fn listener_fields(_s: &Scan) -> R<Fields> { super::not_ported("_lx_listener_fields") }
pub fn request_frame_force(_s: &Scan) -> R<Fields> { super::not_ported("_lx_request_frame_force") }
