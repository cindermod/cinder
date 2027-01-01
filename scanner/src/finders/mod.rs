//! The Linux finders: phxpatch.py's LINUX_SYMBOLS and linux_fields, in the same order, so the map
//! this writes is byte for byte the one the Python scan writes.
//!
//! One module per group of finders; each ports the Python named in its header.
pub mod access;
pub mod clicks;
pub mod clipboard;
pub mod compared;
pub mod compared_calls;
pub mod footer;
pub mod gate;
pub mod gateway;
pub mod layout;
pub mod links;
pub mod masked;
pub mod menus;
pub mod message_top;
pub mod misc;
pub mod modal;
pub mod native;
pub mod navigation;
pub mod navmenus;
pub mod net;
pub mod pages;
pub mod quads;
pub mod panics;
pub mod pictures;
pub mod rail;
pub mod rest;
pub mod settings;
pub mod sites;
pub mod tasks;
pub mod text;
pub mod theme_media;
pub mod themes;
pub mod toast;
pub mod util;

use util::{Fields, Miss, Scan, R};

pub type Finder = fn(&Scan, &str) -> R<u64>;

/// phxpatch's LINUX_SYMBOLS, in order: (name, its group, the group's finder).
pub const SYMBOLS: &[(&str, &str, Finder)] = &[
    ("gateway_peek", "gateway", gateway::symbol),
    ("gateway_parse_a", "gateway", gateway::symbol),
    ("gateway_decode", "gateway", gateway::symbol),
    ("gateway_utf8_got", "gateway", gateway::symbol),
    ("gateway_utf8_ret_a", "gateway", gateway::symbol),
    ("gateway_utf8_ret_b", "gateway", gateway::symbol),
    ("gateway_decode_text", "gateway", gateway::symbol),
    ("gateway_on_message", "gateway", gateway::symbol),
    ("gateway_poll", "gateway", gateway::symbol),
    ("icon_names", "settings", settings::symbol),
    ("settings_page_title", "settings", settings::symbol),
    ("settings_page_visible", "settings", settings::symbol),
    ("settings_category_header", "settings", settings::symbol),
    ("settings_page_icons", "settings", settings::symbol),
    ("settings_page_dispatch", "settings", settings::symbol),
    ("settings_page_changed", "settings", settings::symbol),
    // LINUX_NATIVE_NAMES
    ("ui_div", "native", native::symbol),
    ("ui_flex", "native", native::symbol),
    ("ui_flex_col", "native", native::symbol),
    ("ui_gap", "native", native::symbol),
    ("ui_spacing", "native", native::symbol),
    ("ui_child_div", "native", native::symbol),
    ("ui_child_str", "native", native::symbol),
    ("ui_div_into_any", "native", native::symbol),
    ("ui_items_center", "native", native::symbol),
    ("ui_child_any", "native", native::symbol),
    ("ui_switch_new", "native", native::symbol),
    ("ui_switch_inner_label", "native", native::symbol),
    ("ui_switch_inner_description", "native", native::symbol),
    ("ui_switch_row", "native", native::symbol),
    ("ui_button_new", "native", native::symbol),
    ("ui_child_button", "native", native::symbol),
    ("ui_select_new", "native", native::symbol),
    ("ui_select_label", "native", native::symbol),
    ("ui_select_value", "native", native::symbol),
    ("ui_select_options", "native", native::symbol),
    ("ui_select_option_new_str", "native", native::symbol),
    ("ui_select_into_any", "native", native::symbol),
    ("ui_child_text_input", "native", native::symbol),
    ("ui_text_input_new", "native", native::symbol),
    ("ui_text_input_placeholder", "native", native::symbol),
    ("ui_field_state_new", "native", native::symbol),
    ("ui_field_state_text", "native", native::symbol),
    ("ui_entity_map_get", "native", native::symbol),
    ("ui_field_set_value_call", "native", native::symbol),
    ("ui_update_entity", "native", native::symbol),
    ("ui_app_notify", "native", native::symbol),
    // LINUX_THEME_NAMES
    ("theme_current", "themes", themes::symbol),
    ("theme_resolve", "themes", themes::symbol),
    ("theme_rebuild_derived", "themes", themes::symbol),
    ("app_refresh_windows", "themes", themes::symbol),
    ("theme_builtin", "themes", themes::symbol),
    ("theme_tokens_json", "themes", themes::symbol),
    // LINUX_MODAL_NAMES
    ("modal_open", "modal", modal::symbol),
    ("modal_close", "modal", modal::symbol),
    ("modal_opts_vtable_lea", "modal", modal::symbol),
    ("workspace_lookup", "modal", modal::symbol),
    ("smol_str_new", "modal", modal::symbol),
    ("window_request_frame", "modal", modal::symbol),
    ("scroll_handle_new", "misc", misc::symbol),
    ("crash_reports_gate_branch", "text", text::symbol),
    ("crash_reports_gate_branch_2", "text", text::symbol),
    ("crash_reports_gate_branch_3", "text", text::symbol),
    ("crash_reports_gate_branch_4", "text", text::symbol),
    // LINUX_UI_SITES
    ("ui_site_rail_item", "sites", sites::symbol),
    ("ui_site_typing", "sites", sites::symbol),
    ("ui_site_chatbar_gift", "sites", sites::symbol),
    ("ui_site_chatbar_gif", "sites", sites::symbol),
    ("ui_site_chatbar_emoji", "sites", sites::symbol),
    ("ui_site_chatbar_sticker", "sites", sites::symbol),
    ("ui_site_chatbar_apps", "sites", sites::symbol),
    ("ui_site_chatbar_send", "sites", sites::symbol),
    ("ui_site_settings_footer", "sites", sites::symbol),
    // LINUX_FOOTER_NAMES
    ("footer_copy_text", "footer", footer::symbol),
    ("footer_version_child_call", "footer", footer::symbol),
    ("footer_version_child", "footer", footer::symbol),
    ("footer_text_new", "footer", footer::symbol),
    ("footer_text_into_any", "footer", footer::symbol),
    ("click_hitbox_is_hovered", "misc", misc::symbol),
    ("paint_line", "text", text::symbol),
    ("text_align_x", "text", text::symbol),
    ("rich_text_glyph_runs", "text", text::symbol),
    ("paint_svg", "text", text::symbol),
    ("bytes_static_clone", "net", net::symbol),
    ("ws_buffer_frame_a", "net", net::symbol),
    ("ws_buffer_frame_b", "net", net::symbol),
    ("rest_encode_body", "net", net::symbol),
    ("rest_future_poll", "net", net::symbol),
    ("rest_future_drop", "net", net::symbol),
    // cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY): no Python finder, so they come
    // after the symbols the Python scan also looks for.
    ("settings_page_has_view", "settings", settings::symbol),
    ("ui_child_switch", "native", native::symbol),
    ("message_menu_entry_item", "menus", menus::symbol),
    ("message_menu_collect", "menus", menus::symbol),
    ("message_menu_collect_direct", "menus", menus::symbol),   // since 2.0.102221, in place of message_menu_collect
    ("menu_user_build", "navmenus", navmenus::symbol),
    ("menu_user_collect", "navmenus", navmenus::symbol),
    ("menu_user_kind_build", "navmenus", navmenus::symbol),
    ("menu_user_build_guild", "navmenus", navmenus::symbol),
    ("menu_user_build_members", "navmenus", navmenus::symbol),
    ("menu_channel_build", "navmenus", navmenus::symbol),
    ("menu_gdm_build", "navmenus", navmenus::symbol),
    ("menu_finish", "navmenus", navmenus::symbol),
    ("menu_items_grow", "navmenus", navmenus::symbol),
    ("menu_item_new_inner", "navmenus", navmenus::symbol),
    ("menu_profile_actions_build", "navmenus", navmenus::symbol),
    ("menu_guild_build", "navmenus", navmenus::symbol),
    ("menu_guild_finish", "navmenus", navmenus::symbol),
    ("menu_guild_click", "navmenus", navmenus::symbol),
    ("menu_guild_item_new", "navmenus", navmenus::symbol),
    ("menu_guild_items_grow", "navmenus", navmenus::symbol),
    ("menu_search_result_build", "navmenus", navmenus::symbol),
    ("menu_role_item", "navmenus", navmenus::symbol),
    ("menu_role_open", "navmenus", navmenus::symbol),
    ("menu_emoji_build", "navmenus", navmenus::symbol),
    ("menu_chain_item_new", "navmenus", navmenus::symbol),
    ("menu_chain_icon", "navmenus", navmenus::symbol),
    ("menu_chain_set_click", "navmenus", navmenus::symbol),
    ("menu_chain_push", "navmenus", navmenus::symbol),
    ("menu_chain_alloc", "navmenus", navmenus::symbol),
    ("menu_emoji_open", "navmenus", navmenus::symbol),     // since 2.0.101989
    ("menu_emoji_click", "navmenus", navmenus::symbol),
    ("toast_show", "toast", toast::symbol),
    ("ui_task_post", "tasks", tasks::symbol),
    ("app_update_end", "tasks", tasks::symbol),
    ("click_row_render", "menus", clicks::symbol),
    ("click_msg_edit_handler", "menus", clicks::symbol),
    ("click_msg_reply_handler", "menus", clicks::symbol),
    ("chat_pane_type_id", "menus", clicks::symbol),
    ("tokio_enter", "net", rest::symbol),
    ("paint_image", "native", pictures::symbol),
    ("div_element_paint", "native", pictures::symbol),
    ("clipboard_write", "clipboard", clipboard::symbol),
    ("clipboard_item_new", "clipboard", clipboard::symbol),
    ("open_url", "clipboard", links::symbol),
    ("settings_page_subnav", "settings", settings::symbol),
    ("a11y_node_set", "access", access::symbol),
    ("rail_render", "rail", rail::symbol),
    ("rail_render_direct", "rail", rail::symbol),          // since 2.0.102305, in place of rail_render
    ("rail_remeasure", "rail", rail::symbol),
    ("kv_store_set", "navigation", navigation::symbol),
    ("rust_panic_cleanup", "panics", panics::symbol),
    ("deep_link_open", "clipboard", links::symbol),
    ("gateway_ws_next", "gateway", gateway::symbol),
    ("context_menu_open", "navmenus", modal::symbol),      // the role menu's opener names the slot
    ("settings_body", "pages", pages::symbol),
    ("settings_body_background", "pages", pages::symbol),
    ("chat_column", "pages", pages::symbol),
    ("chat_column_background", "pages", pages::symbol),
    ("friends_page", "pages", pages::symbol),
    ("asset_embedded_get", "pages", pages::symbol),
    ("paint_quad", "pages", quads::symbol),
    ("voice_sound_play", "theme_media", theme_media::symbol),
    ("voice_sound_loop", "theme_media", theme_media::symbol),
    ("boost_peek_lottie", "theme_media", theme_media::symbol),
    ("boost_row_lottie", "theme_media", theme_media::symbol),
    ("tray_icon_load", "theme_media", theme_media::symbol),
    ("tile_paint", "theme_media", theme_media::symbol),
    ("tile_paint_5", "theme_media", theme_media::symbol),
    ("app_access_answer", "gate", gate::symbol),
    ("msg_text_build", "message_top", message_top::symbol),
    ("ui_node_new_node", "message_top", message_top::symbol),
    ("ui_node_add_cached", "message_top", message_top::symbol),
    ("ui_node_keyed_element", "message_top", message_top::symbol),
    ("spoiler_is_open", "compared", compared::symbol),
    ("pending_friends_row", "compared", compared::symbol),
    ("pending_home_total", "compared", compared::symbol),
    ("message_requests_count", "compared", compared::symbol),
    ("message_requests_badge_ret", "compared", compared::symbol),
    ("forum_default_layout", "compared", compared::symbol),
    ("forum_default_sort", "compared", compared::symbol),
    ("voice_call_idle_check", "compared_calls", compared_calls::symbol),
    ("ringtone_secret_roll", "compared_calls", compared_calls::symbol),
    ("sound_play", "compared_calls", compared_calls::symbol),
    ("sound_send", "compared_calls", compared_calls::symbol),
    ("masked_link_paste", "masked", masked::symbol),
];

/// phxpatch's linux_fields, in order: each adds its fields to the map (later keys keep their first
/// position, like dict.update) or adds an error. The second item is the symbol group whose search
/// the fields come from: they run right after that group's symbols, on the same thread.
pub const FIELDS: &[(fn(&Scan) -> R<Fields>, Option<&str>)] = &[
    (settings::fields, Some("settings")),     // _linux_settings(img)["fields"]
    (native::fields, Some("native")),         // _linux_native(img)["fields"]
    (misc::element_id, None),                       // _lx_element_id
    (misc::viewport, None),                         // _lx_viewport
    (misc::scroll_handle, None),                    // _lx_scroll_handle
    (misc::rail_items, None),                       // _lx_rail_items
    (footer::fields, Some("footer")),         // _lx_footer_text(img)["fields"]
    (themes::fields, Some("themes")),         // {"theme_def_id": _lx_theme_def_id(img)}
    (misc::listener_fields, None),                  // _lx_listener_fields
    (misc::request_frame_force, None),              // _lx_request_frame_force
    (text::text_run_size, Some("text")),      // {"text_run_size": _lx_text_align(img)[1]}
    (net::rest_future_size, Some("net")),     // {"rest_future_size": _rest_future(img)["size"]}
    // cinder-scan only (LINUX_RUST_ONLY_FIELDS), after the Python scan's fields
    (menus::fields, Some("menus")),           // menu_ctx_message
    (navmenus::fields, Some("navmenus")),     // menu_user_by_kind
    // Only where the layout is none the runtime knows by its size (2.0.102221):
    (navmenus::item_fields, Some("navmenus")),     // menu_item_label, _id, _icon, _icon_2, _disabled, _danger
    (navmenus::record_fields, Some("navmenus")),   // menu_record_label, _id, _disabled, _danger, _icon, _icon_2
    (navmenus::chain_fields, Some("navmenus")),    // menu_chain_item, _slot, _menu, _icon_2
    (clicks::row_fields, Some("menus")),      // row_message_id
    (clicks::window_fields, Some("menus")),   // window_modifiers
    (rest::tokio_context, Some("net")),       // tokio_context
    (rest::opts_size, Some("net")),           // rest_opts_size
    (pictures::fields, Some("native")),       // render_image_shift
    (access::fields, Some("access")),         // a11y_label, a11y_role, a11y_node_role
    (rail::fields, Some("rail")),             // rail_list
    (tasks::fields, Some("tasks")),           // ui_task_run, ui_task_location, ui_task_time
    (tasks::update_fields, Some("tasks")),    // app_pending_updates
    (gateway::fields, Some("gateway")),       // ws_message_tag
    (theme_media::fields, Some("theme_media")),   // voice_sound_bytes
    (misc::view_stack, None),                 // window_view_stack
    (message_top::fields, Some("message_top")), // content_props_message_id
];

pub struct Found {
    pub symbols: Vec<(String, u64, String)>, // name, rva, head
    pub fields: Fields,
    /// (symbol name or "fields", why): the finders' errors, then the scan's notes (Scan::note).
    pub errors: Vec<(String, String)>,
    /// (symbol name, why) for the symbols this build does not have (Miss::Absent): left out of
    /// `errors` and of the map, as phxpatch does; `check` shows why. "fields" for a group of fields.
    pub absent: Vec<(String, String)>,
    /// Per finder (symbol name, or "fields #k"): (start, seconds) from the start of the scan.
    pub times: Vec<(String, f64, f64)>,
}

/// What the scan reports while it runs (linux.py feeds it to progress_text.ScanReport).
pub enum Progress<'a> {
    /// About to look for a symbol, the (i+1)-th of n to start (chains run out of symbol order, so
    /// i counts the starts: it rises by one each time, for "i+1 of n").
    Look(usize, usize, &'a str),
    /// Found a symbol (when its finder ends, so not in Look's order).
    Hit(&'a str, u64),
}

/// A field that Cinder can do without (cinder_symbols.LINUX_EXTRA_FIELDS): when its finder fails, the scan says so under
/// the field's own name and goes on, and the map is made without it. Any other field finder that fails stops the map.
pub fn extra(s: &Scan, field: &str, f: impl FnOnce(&Scan) -> R<i64>) -> R<Fields> {
    Ok(match guarded(field, || f(s)) {
        Ok(v) => vec![(field.into(), v)],
        Err(Miss::Absent(m) | Miss::Error(m)) => { s.note(field, &m); vec![] }
    })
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

/// One unit of work: look for the i-th symbol, run the i-th FIELDS finder, or compute the i-th of
/// native::PARTS ahead of the native search (its result stays in the memo; a miss is the
/// search's to report).
#[derive(Clone, Copy)]
enum Job { Sym(usize), Fields(usize), Part(usize), Index(usize) }

enum Done { Sym(R<u64>), Fields(R<Fields>), Part, Index }

/// What a chain worker tells the scan's thread, in the order it happens.
enum Event { Start(Job), Done(Job, (Done, (f64, f64))) }

/// The jobs in chains, each chain run in order on one thread: a group's symbols together (they
/// share its search, so splitting them would only make threads wait on each other), then the
/// fields that come from that group. UI sites are each their own search, so each is a chain.
/// The native search, the longest, is also split: each of native::PARTS is a chain of its own,
/// so other threads work it out while the native chain does its first parts.
/// Chains are started longest first (`cost`).
fn chains(todo: &[(&str, &str, Finder)], fields: bool) -> Vec<Vec<Job>> {
    let mut out: Vec<(Option<&str>, Vec<Job>)> = Vec::new();   // (group, jobs)
    for (i, &(_, group, _)) in todo.iter().enumerate() {
        let key = (group != "sites").then_some(group);
        match out.iter_mut().find(|c| c.0.is_some() && c.0 == key) {
            Some(c) => c.1.push(Job::Sym(i)),
            None => out.push((key, vec![Job::Sym(i)])),
        }
    }
    if todo.len() == SYMBOLS.len() {
        for k in 0..INDEXES.len() { out.push((None, vec![Job::Index(k)])); }
    }
    if todo.iter().any(|t| t.1 == "native") {
        for k in 0..native::PARTS.len() { out.push((None, vec![Job::Part(k)])); }
    }
    if fields {
        for (k, &(_, group)) in FIELDS.iter().enumerate() {
            match group.and_then(|g| out.iter_mut().find(|c| c.0 == Some(g))) {
                Some(c) => c.1.push(Job::Fields(k)),
                None => out.push((None, vec![Job::Fields(k)])),
            }
        }
    }
    // Longest first, so the long chains start at once and the short ones fill in around them
    // (stable: equal costs keep their order). Only the speed depends on this.
    out.sort_by_key(|c| std::cmp::Reverse(cost(c.0, &c.1)));
    out.into_iter().map(|c| c.1).collect()
}

/// The order chains start in, highest first; a wrong guess only costs time. First the native chain
/// (its parts depend on each other through it), then the indexes nearly every finder waits for,
/// then the native parts; the groups after them by about how long each takes, in ms on one
/// thread (--profile on 2.0.101989, 4 vCPU).
fn cost(group: Option<&str>, jobs: &[Job]) -> u32 {
    match group {
        Some("native") => 1250,
        Some("text") => 700,
        Some("gateway") => 300,
        Some("net") => 250,
        Some("settings") => 230,
        Some("misc") => 200,
        Some("modal") => 130,
        Some("themes") => 100,
        Some("menus") => 100,
        Some("navmenus") => 200,
        Some(_) => 20,
        // an index, a native part, a UI site, or fields of their own: viewport and
        // listener_fields (places 3 and 8 in FIELDS) take ~40 ms
        None => match jobs {
            [Job::Index(k)] => 1100 - *k as u32,  // after native, in INDEXES order
            [Job::Part(k)] => 1000 - *k as u32,   // then the native parts, in PARTS order
            [Job::Fields(3)] | [Job::Fields(8)] => 40,
            _ => 50,
        },
    }
}

/// The indexes most finders need before anything else, built as jobs of their own at the front of
/// a full scan's queue, beside the native chain: each on a thread of its own from the start, and a
/// thread that waits for one helps build it (`image::sweep_by`).
const INDEXES: &[(&str, fn(&Scan))] = &[
    ("calls", |s| { s.lx_call_index(); s.img.got_index(); }),   // rel32, then the GOT calls by target
    ("rip-relative lea/mov", |s| { s.img.rip_index(); }),
    ("pointers", |s| { s.qword_index(); }),
    ("jumps", |s| { s.rel32_index(0xE9); }),
];

/// The most threads a scan uses by default. More gain little (a scan is about 2.6 s of work on one
/// thread, much of it in jobs that wait on each other) and cost memory.
pub const MAX_DEFAULT_THREADS: usize = 16;

/// The most threads a scan may be given (--threads, $CINDER_SCAN_THREADS). More only add idle
/// workers and memory: a full scan has 24 finder chains, 4 index jobs and 6 native parts, and a
/// sweep splits into 64 pieces at most.
pub const MAX_THREADS: usize = 256;

/// How many threads a scan uses: `flag` (--threads) if given, else `env` ($CINDER_SCAN_THREADS;
/// empty counts as unset), else `cpus` (the CPUs this process may run on), at most
/// MAX_DEFAULT_THREADS. A count given must be a whole number from 1 to MAX_THREADS; any other is
/// an error, not a count quietly changed.
pub fn threads(flag: Option<&str>, env: Option<&str>, cpus: usize) -> Result<usize, String> {
    let given = |v: &str, what: &str| match v.trim().parse::<usize>() {
        Ok(n) if (1..=MAX_THREADS).contains(&n) => Ok(n),
        _ => Err(format!("{what} must be a whole number from 1 to {MAX_THREADS}, not {v:?}")),
    };
    if let Some(v) = flag { return given(v, "--threads"); }
    if let Some(v) = env.filter(|v| !v.is_empty()) { return given(v, "$CINDER_SCAN_THREADS"); }
    Ok(cpus.clamp(1, MAX_DEFAULT_THREADS))
}

/// `threads` for this process: --threads' value if given, $CINDER_SCAN_THREADS, the usable CPUs.
pub fn scan_threads(flag: Option<&str>) -> Result<usize, String> {
    threads(flag, std::env::var("CINDER_SCAN_THREADS").ok().as_deref(), std::thread::available_parallelism().map_or(1, |n| n.get()))
}

/// phxpatch.symbols + linux_fields. `only`: look for these symbols alone (and no fields), for
/// checking one group. The finder chains run on the image's pool (`Elf::open`'s threads); the
/// result does not depend on how many (each finder's result depends only on the image). Progress
/// comes as the scan goes: a Look as each symbol's finder starts, a Hit as one finds its symbol.
pub fn scan(img: &crate::image::Elf, only: Option<&[String]>, index_first: bool, progress: &mut dyn FnMut(Progress)) -> Found {
    let threads = img.pool().threads();
    let s = Scan::new(img);
    let todo: Vec<(&str, &str, Finder)> = SYMBOLS.iter().copied()
        .filter(|(n, _, _)| only.is_none_or(|o| o.iter().any(|x| x == n))).collect();
    let mut chains = chains(&todo, only.is_none());
    // --profile builds the indexes first (below): their jobs would find them done
    if index_first { chains.retain(|c| !matches!(c[..], [Job::Index(_)])); }
    let mut times = Vec::new();
    if index_first {
        // --profile: the shared indexes built first, each timed, so the finder times are the
        // finders' own. Not otherwise: one after another before the chains, the scan was ~15%
        // slower (1.27 vs 1.08 s at 4 threads); a full scan builds them as jobs (INDEXES) beside
        // the native chain instead.
        // Guarded like the finders: a failure here is reported by the first finder that needs the index.
        let mut time = |n: &str, f: &dyn Fn()| {
            let t = std::time::Instant::now();
            let _ = guarded(n, || { f(); Ok(()) });
            times.push((format!("index: {n}"), -1.0, t.elapsed().as_secs_f64()));
        };
        time("funcs (.eh_frame_hdr)", &|| { let _ = img.funcs(); });
        time("rip-relative lea/mov", &|| { img.rip_index(); });
        time("GOT calls", &|| { img.got_calls(); });
        time("GOT calls by target", &|| { img.got_index(); });
        time("calls", &|| { s.lx_call_index(); });
        time("jumps", &|| { s.rel32_index(0xE9); });
        time("pointers", &|| { s.qword_index(); });
    }
    let t_scan = std::time::Instant::now();
    let run = |job: Job| -> (Done, (f64, f64)) {
        let t = std::time::Instant::now();
        let d = match job {
            Job::Sym(i) => Done::Sym(guarded(todo[i].0, || (todo[i].2)(&s, todo[i].0))),
            Job::Fields(k) => Done::Fields(guarded("fields", || (FIELDS[k].0)(&s))),
            Job::Part(k) => { let _ = guarded("native", || { (native::PARTS[k].1)(&s); Ok(()) }); Done::Part }
            Job::Index(k) => { let _ = guarded("index", || { (INDEXES[k].1)(&s); Ok(()) }); Done::Index }
        };
        (d, ((t - t_scan).as_secs_f64(), t.elapsed().as_secs_f64()))
    };
    let mut syms: Vec<Option<(R<u64>, (f64, f64))>> = (0..todo.len()).map(|_| None).collect();
    let mut flds: Vec<Option<(R<Fields>, (f64, f64))>> = (0..FIELDS.len()).map(|_| None).collect();
    let mut parts: Vec<(String, f64, f64)> = Vec::new();
    let mut started = 0;   // symbols whose finder has started
    let mut on = |ev: Event| match ev {
        Event::Start(Job::Sym(i)) => {
            progress(Progress::Look(started, todo.len(), todo[i].0));
            started += 1;
        }
        Event::Start(Job::Fields(_) | Job::Part(_) | Job::Index(_)) => {}
        Event::Done(Job::Sym(i), (Done::Sym(r), t)) => {
            if let Ok(rva) = r { progress(Progress::Hit(todo[i].0, rva)); }
            syms[i] = Some((r, t));
        }
        Event::Done(Job::Fields(k), (Done::Fields(r), t)) => flds[k] = Some((r, t)),
        Event::Done(Job::Part(k), (Done::Part, t)) => parts.push((format!("native part: {}", native::PARTS[k].0), t.0, t.1)),
        Event::Done(Job::Index(k), (Done::Index, t)) => parts.push((format!("index: {}", INDEXES[k].0), t.0, t.1)),
        Event::Done(..) => unreachable!(),
    };
    if threads <= 1 {
        for job in chains.into_iter().flatten() {
            on(Event::Start(job));
            on(Event::Done(job, run(job)));
        }
    } else {
        let queue = std::sync::Mutex::new(chains.into_iter());
        let (tx, rx) = std::sync::mpsc::channel();
        // This thread only collects results: the workers hold the pool's threads, one each, and a
        // worker with no chain left gives its thread back for the others' par_maps and sweeps.
        let lent = img.pool().lend();
        std::thread::scope(|sc| {
            for _ in 0..threads {
                let lease = img.pool().lease(1);
                if lease.is_empty() { break; }
                let (tx, queue, run) = (tx.clone(), &queue, &run);
                sc.spawn(move || {
                    let _lease = lease;
                    loop {
                        let Some(chain) = queue.lock().unwrap_or_else(|e| e.into_inner()).next() else { break };
                        for job in chain {
                            if tx.send(Event::Start(job)).is_err() || tx.send(Event::Done(job, run(job))).is_err() { return; }
                        }
                    }
                });
            }
            drop(tx);
            for ev in rx { on(ev); }
        });
        drop(lent);
    }
    drop(on);
    times.extend(parts);
    let mut found = Found { symbols: Vec::new(), fields: Vec::new(), errors: Vec::new(), absent: Vec::new(), times };
    for (i, slot) in syms.into_iter().enumerate() {
        let (r, t) = slot.expect("every symbol ran");
        let name = todo[i].0;
        found.times.push((name.to_string(), t.0, t.1));
        match r {
            Ok(rva) => found.symbols.push((name.to_string(), rva, s.head(rva))),
            Err(Miss::Absent(m)) => found.absent.push((name.to_string(), m)),
            Err(Miss::Error(m)) => found.errors.push((name.to_string(), m)),
        }
    }
    for (k, slot) in flds.into_iter().enumerate() {
        let Some((r, t)) = slot else { continue };   // --only: no fields
        found.times.push((format!("fields #{k}"), t.0, t.1));
        match r {
            Ok(fs) => {
                for (k, v) in fs {
                    match found.fields.iter_mut().find(|(n, _)| *n == k) {
                        Some(slot) => slot.1 = v,
                        None => found.fields.push((k, v)),
                    }
                }
            }
            Err(Miss::Absent(m)) => found.absent.push(("fields".into(), m)),
            Err(Miss::Error(m)) => found.errors.push(("fields".into(), m)),
        }
    }
    found.errors.extend(s.notes());
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "linux")]
    fn a_field_cinder_can_do_without_fails_alone() {
        let img = crate::image::Elf::open(std::env::current_exe().unwrap().to_str().unwrap(), 1).unwrap();   // (any program does)
        let s = Scan::new(&img);
        assert_eq!(extra(&s, "a", |_| Ok(0)).ok().unwrap(), vec![("a".to_string(), 0)]);
        std::panic::set_hook(Box::new(|_| {}));
        for f in [(|_| Err(Miss::Error("two places".into()))) as fn(&Scan) -> R<i64>, |_| Err(Miss::Absent("gone".into())), |_| panic!("bug")] {
            assert!(extra(&s, "b", f).ok().unwrap().is_empty());
        }
        let _ = std::panic::take_hook();
        let notes = s.notes();
        assert!(notes.len() == 3 && notes.iter().all(|(n, _)| n == "b"), "{notes:?}");
        assert!(["two places", "gone", "internal error in cinder-scan: bug"].iter().all(|w| notes.iter().any(|(_, m)| m.contains(w))), "{notes:?}");
    }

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
    fn each_group_runs_on_one_chain_with_its_fields_after() {
        let c = chains(SYMBOLS, true);
        let group_of = |j: &Job| match *j { Job::Sym(i) => Some(SYMBOLS[i].1), Job::Fields(k) => FIELDS[k].1, Job::Part(_) | Job::Index(_) => None };
        for (_, g, _) in SYMBOLS.iter().filter(|s| s.1 != "sites") {
            let n = c.iter().filter(|ch| ch.iter().any(|j| group_of(j) == Some(*g))).count();
            assert_eq!(n, 1, "{g} is split over {n} chains");
        }
        for ch in &c {
            let first_fields = ch.iter().position(|j| matches!(j, Job::Fields(_))).unwrap_or(ch.len());
            assert!(ch[first_fields..].iter().all(|j| matches!(j, Job::Fields(_))), "fields before a symbol");
            let syms: Vec<usize> = ch.iter().filter_map(|j| match j { Job::Sym(i) => Some(*i), _ => None }).collect();
            assert!(syms.windows(2).all(|w| w[0] < w[1]), "symbols out of order in a chain");
        }
        let jobs: usize = c.iter().map(Vec::len).sum();
        assert_eq!(jobs, SYMBOLS.len() + FIELDS.len() + native::PARTS.len() + INDEXES.len());
        // each native part alone, after the native chain (they only help once it has started)
        let first = |p: &dyn Fn(&Job) -> bool| c.iter().position(|ch| ch.iter().any(p)).unwrap();
        let native = first(&|j| matches!(j, Job::Sym(i) if SYMBOLS[*i].1 == "native"));
        for k in 0..native::PARTS.len() {
            let at = first(&|j| matches!(j, Job::Part(x) if *x == k));
            assert_eq!(c[at].len(), 1);
            assert!(at > native, "part {k} before the native chain");
        }
        // with --only: no index jobs, and no native parts outside the native group
        let only: Vec<_> = SYMBOLS.iter().copied().filter(|s| s.1 == "text").collect();
        assert!(chains(&only, false).iter().flatten().all(|j| !matches!(j, Job::Part(_) | Job::Index(_))));
    }

    #[test]
    fn thread_counts_are_checked_and_capped() {
        let err = |what: &str, v: &str| Err(format!("{what} must be a whole number from 1 to 256, not {v:?}"));
        // the default: the CPUs, at most 16
        assert_eq!(threads(None, None, 4), Ok(4));
        assert_eq!(threads(None, None, 64), Ok(16));
        assert_eq!(threads(None, None, 0), Ok(1));
        // --threads
        assert_eq!(threads(Some("1"), None, 4), Ok(1));
        assert_eq!(threads(Some("256"), None, 4), Ok(256));
        assert_eq!(threads(Some("500"), None, 4), err("--threads", "500"));
        assert_eq!(threads(Some("0"), None, 4), err("--threads", "0"));
        assert_eq!(threads(Some("-2"), None, 4), err("--threads", "-2"));
        assert_eq!(threads(Some("four"), None, 4), err("--threads", "four"));
        // $CINDER_SCAN_THREADS, under --threads
        assert_eq!(threads(None, Some("64"), 4), Ok(64));
        assert_eq!(threads(None, Some(""), 4), Ok(4));
        assert_eq!(threads(None, Some("500"), 4), err("$CINDER_SCAN_THREADS", "500"));
        assert_eq!(threads(None, Some("0"), 4), err("$CINDER_SCAN_THREADS", "0"));
        assert_eq!(threads(Some("2"), Some("500"), 4), Ok(2), "--threads wins; the variable is not read");
    }

    #[test]
    fn symbols_are_unique_and_175() {
        let mut n: Vec<_> = SYMBOLS.iter().map(|s| s.0).collect();
        assert_eq!(n.len(), 175);
        n.sort();
        n.dedup();
        assert_eq!(n.len(), 175);
    }
}
