//! The Linux finders: phxpatch.py's LINUX_SYMBOLS and linux_fields, in the same order, so the map
//! this writes is byte for byte the one the Python scan writes.
//!
//! One module per group of finders; each ports the Python named in its header.
pub mod footer;
pub mod gateway;
pub mod misc;
pub mod modal;
pub mod native;
pub mod net;
pub mod settings;
pub mod sites;
pub mod text;
pub mod themes;
pub mod util;

use util::{Fields, Miss, Scan, R};

pub type Finder = fn(&Scan, &str) -> R<u64>;

/// phxpatch's LINUX_SYMBOLS, in order: (name, the group that finds it).
pub const SYMBOLS: &[(&str, Finder)] = &[
    ("gateway_peek", gateway::symbol),
    ("gateway_parse_a", gateway::symbol),
    ("gateway_decode", gateway::symbol),
    ("gateway_utf8_got", gateway::symbol),
    ("gateway_utf8_ret_a", gateway::symbol),
    ("gateway_utf8_ret_b", gateway::symbol),
    ("gateway_decode_text", gateway::symbol),
    ("gateway_on_message", gateway::symbol),
    ("gateway_poll", gateway::symbol),
    ("icon_names", settings::symbol),
    ("settings_page_title", settings::symbol),
    ("settings_page_visible", settings::symbol),
    ("settings_category_header", settings::symbol),
    ("settings_page_icons", settings::symbol),
    ("settings_page_dispatch", settings::symbol),
    ("settings_page_changed", settings::symbol),
    // LINUX_NATIVE_NAMES
    ("ui_div", native::symbol),
    ("ui_flex", native::symbol),
    ("ui_flex_col", native::symbol),
    ("ui_gap", native::symbol),
    ("ui_spacing", native::symbol),
    ("ui_child_div", native::symbol),
    ("ui_child_str", native::symbol),
    ("ui_div_into_any", native::symbol),
    ("ui_items_center", native::symbol),
    ("ui_child_any", native::symbol),
    ("ui_switch_new", native::symbol),
    ("ui_switch_inner_label", native::symbol),
    ("ui_switch_inner_description", native::symbol),
    ("ui_switch_row", native::symbol),
    ("ui_button_new", native::symbol),
    ("ui_child_button", native::symbol),
    ("ui_select_new", native::symbol),
    ("ui_select_label", native::symbol),
    ("ui_select_value", native::symbol),
    ("ui_select_options", native::symbol),
    ("ui_select_option_new_str", native::symbol),
    ("ui_select_into_any", native::symbol),
    ("ui_child_text_input", native::symbol),
    ("ui_text_input_new", native::symbol),
    ("ui_text_input_placeholder", native::symbol),
    ("ui_field_state_new", native::symbol),
    ("ui_field_state_text", native::symbol),
    ("ui_entity_map_get", native::symbol),
    ("ui_field_set_value_call", native::symbol),
    ("ui_update_entity", native::symbol),
    ("ui_app_notify", native::symbol),
    // LINUX_THEME_NAMES
    ("theme_current", themes::symbol),
    ("theme_resolve", themes::symbol),
    ("theme_rebuild_derived", themes::symbol),
    ("app_refresh_windows", themes::symbol),
    ("theme_builtin", themes::symbol),
    ("theme_tokens_json", themes::symbol),
    // LINUX_MODAL_NAMES
    ("modal_open", modal::symbol),
    ("modal_close", modal::symbol),
    ("modal_opts_vtable_lea", modal::symbol),
    ("workspace_lookup", modal::symbol),
    ("smol_str_new", modal::symbol),
    ("window_request_frame", modal::symbol),
    ("scroll_handle_new", misc::symbol),
    ("crash_reports_gate_branch", text::symbol),
    ("crash_reports_gate_branch_2", text::symbol),
    ("crash_reports_gate_branch_3", text::symbol),
    ("crash_reports_gate_branch_4", text::symbol),
    // LINUX_UI_SITES
    ("ui_site_rail_item", sites::symbol),
    ("ui_site_typing", sites::symbol),
    ("ui_site_chatbar_gift", sites::symbol),
    ("ui_site_chatbar_gif", sites::symbol),
    ("ui_site_chatbar_emoji", sites::symbol),
    ("ui_site_chatbar_sticker", sites::symbol),
    ("ui_site_chatbar_apps", sites::symbol),
    ("ui_site_chatbar_send", sites::symbol),
    ("ui_site_settings_footer", sites::symbol),
    // LINUX_FOOTER_NAMES
    ("footer_copy_text", footer::symbol),
    ("footer_version_child_call", footer::symbol),
    ("footer_version_child", footer::symbol),
    ("footer_text_new", footer::symbol),
    ("footer_text_into_any", footer::symbol),
    ("click_hitbox_is_hovered", misc::symbol),
    ("paint_line", text::symbol),
    ("text_align_x", text::symbol),
    ("rich_text_glyph_runs", text::symbol),
    ("paint_svg", text::symbol),
    ("bytes_static_clone", net::symbol),
    ("ws_buffer_frame_a", net::symbol),
    ("ws_buffer_frame_b", net::symbol),
    ("rest_encode_body", net::symbol),
    ("rest_future_poll", net::symbol),
    ("rest_future_drop", net::symbol),
];

/// phxpatch's linux_fields, in order: each adds its fields to the map (later keys keep their first
/// position, like dict.update) or adds an error.
pub const FIELDS: &[fn(&Scan) -> R<Fields>] = &[
    settings::fields,           // _linux_settings(img)["fields"]
    native::fields,             // _linux_native(img)["fields"]
    misc::element_id,           // _lx_element_id
    misc::viewport,             // _lx_viewport
    misc::scroll_handle,        // _lx_scroll_handle
    misc::rail_items,           // _lx_rail_items
    footer::fields,             // _lx_footer_text(img)["fields"]
    misc::listener_fields,      // _lx_listener_fields
    misc::request_frame_force,  // _lx_request_frame_force
    text::text_run_size,        // {"text_run_size": _lx_text_align(img)[1]}
    net::rest_future_size,      // {"rest_future_size": _rest_future(img)["size"]}
];

pub struct Found {
    pub symbols: Vec<(String, u64, String)>, // name, rva, head
    pub fields: Fields,
    pub errors: Vec<(String, String)>,
}

/// What the scan reports while it runs (linux.py feeds it to progress_text.ScanReport).
pub enum Progress<'a> {
    /// About to look for the i-th of n symbols.
    Look(usize, usize, &'a str),
    /// Found a symbol.
    Hit(&'a str, u64),
}

/// Runs one finder. A panic (a bug in a finder, or a build shaped in a way it never expected)
/// becomes that finder's error, so it turns one feature off instead of the whole scan.
pub fn guarded<T>(what: &str, f: impl FnOnce() -> R<T>) -> R<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(r) => r,
        Err(p) => {
            let msg = p.downcast_ref::<&str>().map(|s| s.to_string())
                .or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic".into());
            Err(Miss::Error(format!("{what}: internal error in cinder-scan: {msg}")))
        }
    }
}

/// phxpatch.symbols + linux_fields. `only`: look for these symbols alone (and no fields), for
/// checking one group.
pub fn scan(img: &crate::image::Elf, only: Option<&[String]>, progress: &mut dyn FnMut(Progress)) -> Found {
    let s = Scan::new(img);
    let mut found = Found { symbols: Vec::new(), fields: Vec::new(), errors: Vec::new() };
    let todo: Vec<_> = SYMBOLS.iter().filter(|(n, _)| only.is_none_or(|o| o.iter().any(|x| x == n))).collect();
    for (i, &&(name, f)) in todo.iter().enumerate() {
        progress(Progress::Look(i, todo.len(), name));
        match guarded(name, || f(&s, name)) {
            Ok(rva) => {
                found.symbols.push((name.to_string(), rva, s.head(rva)));
                progress(Progress::Hit(name, rva));
            }
            Err(Miss::Absent(_)) => {}
            Err(Miss::Error(m)) => found.errors.push((name.to_string(), m)),
        }
    }
    if only.is_none() {
        for f in FIELDS {
            match guarded("fields", || f(&s)) {
                Ok(fs) => {
                    for (k, v) in fs {
                        match found.fields.iter_mut().find(|(n, _)| *n == k) {
                            Some(slot) => slot.1 = v,
                            None => found.fields.push((k, v)),
                        }
                    }
                }
                Err(m) => found.errors.push(("fields".into(), m.msg().to_string())),
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panicking_finder_becomes_its_error() {
        std::panic::set_hook(Box::new(|_| {}));
        let r: R<u64> = guarded("ui_div", || { let v: Vec<u64> = Vec::new(); Ok(v[3]) });
        let _ = std::panic::take_hook();
        match r {
            Err(Miss::Error(m)) => assert!(m.starts_with("ui_div: internal error in cinder-scan: index out of bounds"), "{m}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_finder_result_passes_through() {
        assert_eq!(guarded("x", || Ok(5u64)), Ok(5));
        assert_eq!(guarded::<u64>("x", || Err(Miss::Absent("no".into()))), Err(Miss::Absent("no".into())));
    }

    #[test]
    fn symbols_are_unique_and_89() {
        let mut n: Vec<_> = SYMBOLS.iter().map(|s| s.0).collect();
        assert_eq!(n.len(), 89);
        n.sort();
        n.dedup();
        assert_eq!(n.len(), 89);
    }
}
