//! The finders: for Linux phxpatch.py's LINUX_SYMBOLS and linux_fields, in the same order, so the map
//! this writes is byte for byte the one the Python scan writes (the Intel Mac build uses them too);
//! for Windows the part of SYMBOLS that windows.rs has.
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
pub mod windows;

use util::{Fallback, Fields, Miss, Scan, R};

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
];

/// phxpatch's linux_fields, in order: each adds its fields to the map (later keys keep their first
/// position, like dict.update) or adds an error. The second item is the symbol group whose search
/// the fields come from: they run right after that group's symbols, on the same thread.
pub const FIELDS: &[FieldFinder] = &[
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
];

/// (a finder, the symbol group whose search it shares), as in FIELDS.
pub type FieldFinder = (fn(&Scan) -> R<Fields>, Option<&'static str>);

/// What a scan looks for: the symbols and the fields, each in the map's order; and the tables its
/// patterns and anchor rules come from, if it has any.
pub struct Registry {
    pub symbols: &'static [(&'static str, &'static str, Finder)],
    pub fields: &'static [FieldFinder],
    pub tables: Option<&'static crate::patterns::Tables>,
    /// What must hold of a symbol once it is found, by its finder or a rule, for it to count.
    pub check: fn(&Scan, &str, u64) -> R<()>,
}

/// What to look for in this kind of build.
pub fn registry(img: &dyn crate::image::Image) -> Registry {
    match img.system() {
        "win-x64" => Registry { symbols: windows::symbols(), fields: windows::fields::FIELDS, tables: Some(&windows::TABLES), check: windows::check },
        _ => Registry { symbols: SYMBOLS, fields: FIELDS, tables: None, check: |_, _, _| Ok(()) },
    }
}

pub struct Found {
    pub symbols: Vec<(String, u64, String)>, // name, rva, head
    /// The symbols among them that a fallback found, in the same order.
    pub fallbacks: Vec<(String, Fallback)>,
    pub fields: Fields,
    /// (symbol name or "fields", why): the finders' errors, then the scan's notes (Scan::note).
    pub errors: Vec<(String, String)>,
    /// (symbol name, why) for the symbols this build does not have (Miss::Absent): left out of
    /// `errors` and of the map, as phxpatch does; `check` shows why.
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

/// One symbol: its finder, and where that finds nothing, its anchor rule if the build's tables have one
/// (phxpatch.symbols does the same). The map says which symbols a rule found.
fn look(s: &Scan, name: &str, finder: Finder) -> (R<u64>, Option<Fallback>) {
    let (found, fallback) = find(s, name, finder);
    match found.and_then(|rva| guarded(name, || (registry(s.img).check)(s, name, rva)).map(|_| rva)) {
        Ok(rva) => (Ok(rva), fallback),
        Err(m) => (Err(m), None),
    }
}

/// `look`, once per scan: a field finder may ask for a symbol before its turn.
fn looked(s: &Scan, name: &str, finder: Finder) -> (R<u64>, Option<Fallback>) {
    s.memo(&format!("symbol/{name}"), || Ok(look(s, name, finder))).map_or_else(|m| (Err(m), None), |r| (*r).clone())
}

/// The symbol as the map will have it: by its finder or a rule, and checked.
pub fn resolve(s: &Scan, name: &str) -> R<u64> {
    match registry(s.img).symbols.iter().find(|x| x.0 == name) {
        Some(x) => looked(s, name, x.2).0,
        None => Err(Miss::Error(format!("cinder-scan does not look for {name}"))),
    }
}

fn find(s: &Scan, name: &str, finder: Finder) -> (R<u64>, Option<Fallback>) {
    match guarded(name, || finder(s, name)) {
        Err(Miss::Error(why)) => match guarded(name, || crate::patterns::by_anchor(s, name).transpose()) {
            Ok(Some(rva)) => (Ok(rva), Some(Fallback { by: "anchor", why })),
            Ok(None) => (Err(Miss::Error(why)), None),
            Err(m) => (Err(Miss::Error(format!("{why}; anchors: {}", m.msg()))), None),
        },
        r => (r, None),
    }
}

/// One unit of work: look for the i-th symbol, or run the i-th FIELDS finder.
#[derive(Clone, Copy)]
enum Job { Sym(usize), Fields(usize) }

enum Done { Sym(R<u64>, Option<Fallback>), Fields(R<Fields>) }

/// What a chain worker tells the scan's thread, in the order it happens.
enum Event { Start(Job), Done(Job, (Done, (f64, f64))) }

/// The jobs in chains, each chain run in order on one thread: a group's symbols together (they
/// share its search, so splitting them would only make threads wait on each other), then the
/// fields that come from that group. UI sites are each their own search, so each is a chain, and so
/// is each symbol found by its byte pattern (the patterns are matched all at once).
/// Chains are started longest first (`cost`).
fn chains(todo: &[(&str, &str, Finder)], fields: &[FieldFinder]) -> Vec<Vec<Job>> {
    let mut out: Vec<(Option<&str>, Vec<Job>)> = Vec::new();   // (group, jobs)
    for (i, &(_, group, _)) in todo.iter().enumerate() {
        let key = (group != "sites" && group != "patterns").then_some(group);
        match out.iter_mut().find(|c| c.0.is_some() && c.0 == key) {
            Some(c) => c.1.push(Job::Sym(i)),
            None => out.push((key, vec![Job::Sym(i)])),
        }
    }
    for (k, &(_, group)) in fields.iter().enumerate() {
        match group.and_then(|g| out.iter_mut().find(|c| c.0 == Some(g))) {
            Some(c) => c.1.push(Job::Fields(k)),
            None => out.push((None, vec![Job::Fields(k)])),
        }
    }
    // Longest first, so the long chains start at once and the short ones fill in around them
    // (stable: equal costs keep their order). Only the speed depends on this.
    out.sort_by_key(|c| std::cmp::Reverse(cost(c.0, &c.1)));
    out.into_iter().map(|c| c.1).collect()
}

/// About how long a chain takes, in ms on one thread (--profile on 2.0.101989, 4 vCPU): the
/// order chains start in. A wrong guess only costs time.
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
        Some(_) => 20,
        // a UI site, or fields of their own: viewport and listener_fields (places 3 and 8 in FIELDS) take ~200 ms
        None => match jobs {
            [Job::Fields(3)] | [Job::Fields(8)] => 200,
            _ => 50,
        },
    }
}

/// The most threads a scan uses by default. More gain little (the native chain alone takes a
/// third of the 1-thread time) and cost memory.
pub const MAX_DEFAULT_THREADS: usize = 16;

/// The most threads a scan may be given (--threads, $CINDER_SCAN_THREADS). More only add idle
/// workers and memory: a full scan has 24 finder chains, and a sweep splits into 64 pieces at most.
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

/// phxpatch.symbols and the fields. `only`: look for these symbols alone (and no fields), for
/// checking one group. The finder chains run on the image's pool (`image::open`'s threads); the
/// result does not depend on how many (each finder's result depends only on the image). Progress
/// comes as the scan goes: a Look as each symbol's finder starts, a Hit as one finds its symbol.
pub fn scan(img: &dyn crate::image::Image, only: Option<&[String]>, index_first: bool, progress: &mut dyn FnMut(Progress)) -> Found {
    let threads = img.pool().threads();
    let s = Scan::new(img);
    let reg = registry(img);
    let fields = if only.is_none() { reg.fields } else { &[] };
    let todo: Vec<(&str, &str, Finder)> = reg.symbols.iter().copied()
        .filter(|(n, _, _)| only.is_none_or(|o| o.iter().any(|x| x == n))).collect();
    let chains = chains(&todo, fields);
    let mut times = Vec::new();
    if index_first {
        // --profile: the shared indexes built first, each timed, so the finder times are the
        // finders' own. Not otherwise: built by the first finder needing each, beside the other
        // chains, the scan is ~15% faster (1.08 vs 1.27 s at 4 threads).
        // Guarded like the finders: a failure here is reported by the first finder that needs the index.
        let mut time = |n: &str, f: &dyn Fn()| {
            let t = std::time::Instant::now();
            let _ = guarded(n, || { f(); Ok(()) });
            times.push((format!("index: {n}"), -1.0, t.elapsed().as_secs_f64()));
        };
        time("funcs", &|| { let _ = img.funcs(); });
        time("rip-relative lea/mov", &|| { img.rip_index(); });
        time("GOT calls", &|| { img.got_calls(); });
        time("calls", &|| { s.lx_call_index(); });
        time("jumps", &|| { s.rel32_index(0xE9); });
        time("pointers", &|| { s.qword_index(); });
    }
    let t_scan = std::time::Instant::now();
    let run = |job: Job| -> (Done, (f64, f64)) {
        let t = std::time::Instant::now();
        let d = match job {
            Job::Sym(i) => { let (r, fallback) = looked(&s, todo[i].0, todo[i].2); Done::Sym(r, fallback) }
            Job::Fields(k) => Done::Fields(guarded("fields", || (fields[k].0)(&s))),
        };
        (d, ((t - t_scan).as_secs_f64(), t.elapsed().as_secs_f64()))
    };
    let mut syms: Vec<Option<(R<u64>, Option<Fallback>, (f64, f64))>> = (0..todo.len()).map(|_| None).collect();
    let mut flds: Vec<Option<(R<Fields>, (f64, f64))>> = (0..fields.len()).map(|_| None).collect();
    let mut started = 0;   // symbols whose finder has started
    let mut on = |ev: Event| match ev {
        Event::Start(Job::Sym(i)) => {
            progress(Progress::Look(started, todo.len(), todo[i].0));
            started += 1;
        }
        Event::Start(Job::Fields(_)) => {}
        Event::Done(Job::Sym(i), (Done::Sym(r, fallback), t)) => {
            if let Ok(rva) = r { progress(Progress::Hit(todo[i].0, rva)); }
            syms[i] = Some((r, fallback, t));
        }
        Event::Done(Job::Fields(k), (Done::Fields(r), t)) => flds[k] = Some((r, t)),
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
    let mut found = Found { symbols: Vec::new(), fallbacks: Vec::new(), fields: Vec::new(), errors: Vec::new(), absent: Vec::new(), times };
    for (i, slot) in syms.into_iter().enumerate() {
        let (r, fallback, t) = slot.expect("every symbol ran");
        let name = todo[i].0;
        found.times.push((name.to_string(), t.0, t.1));
        match r {
            Ok(rva) => {
                found.symbols.push((name.to_string(), rva, s.head(rva)));
                found.fallbacks.extend(fallback.map(|f| (name.to_string(), f)));
            }
            Err(Miss::Absent(m)) => found.absent.push((name.to_string(), m)),
            Err(Miss::Error(m) | Miss::Refused(m)) => found.errors.push((name.to_string(), m)),
        }
    }
    for (k, slot) in flds.into_iter().enumerate() {
        let (r, t) = slot.expect("every field finder ran");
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
            Err(m) => found.errors.push(("fields".into(), m.msg().to_string())),
        }
    }
    found.errors.extend(s.notes());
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
    fn each_group_runs_on_one_chain_with_its_fields_after() {
        let c = chains(SYMBOLS, FIELDS);
        let group_of = |j: &Job| match *j { Job::Sym(i) => Some(SYMBOLS[i].1), Job::Fields(k) => FIELDS[k].1 };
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
        assert_eq!(jobs, SYMBOLS.len() + FIELDS.len());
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
    fn symbols_are_unique_and_89() {
        let mut n: Vec<_> = SYMBOLS.iter().map(|s| s.0).collect();
        assert_eq!(n.len(), 89);
        n.sort();
        n.dedup();
        assert_eq!(n.len(), 89);
    }

    #[test]
    fn windows_symbols_are_unique() {
        let mut n: Vec<_> = windows::symbols().iter().map(|s| s.0).collect();
        n.sort();
        n.dedup();
        assert_eq!(n.len(), windows::symbols().len());
    }
}
