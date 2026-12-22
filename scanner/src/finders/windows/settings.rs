//! Ports `_settings` and the settings finders around it (phxpatch.py): the "Cinder" row in Discord's
//! User Settings, which borrows the page Developer Options (runtime/core/settings_entry.cpp).
use super::{calls, calls_in, has, jumps_through};
use crate::finders::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

/// phxpatch's SETTINGS_BORROWED_PAGE.
const BORROWED_PAGE: u64 = 24;
/// phxpatch's SETTINGS_SECTION_RS, as (crate, path).
const SECTION: (&str, &str) = ("discord-desktop-user-settings", "nav/settings/user/host/section.rs");
/// A string only on_page_changed's functions refer to.
const PANELS: &str = "account_paneldata_and_privacy_panel";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "settings_sidebar" => Ok(sidebar(s)?.sidebar),
        "settings_page_vec" => Ok(sidebar(s)?.vec),
        "settings_page_icons" => Ok(sidebar(s)?.icons),
        "settings_page_title" => page_title(s),
        "settings_set_page" => set_page(s),
        "settings_page_changed" => page_changed(s),
        "settings_page_visible" => page_visible(s),
        "settings_category_header" => category_header(s),
        "settings_page_dispatch" => page_dispatch(s),
        _ => Err(Miss::Error(format!("the settings group has no {name}"))),
    }
}

struct Sidebar { sidebar: u64, vec: u64, icons: u64, calls: BTreeSet<u64> }

/// `_settings_title_fn`.
fn title_fn(s: &Scan) -> R<u64> {
    let names = |t: &str| -> R<BTreeSet<u64>> { Ok(s.funcs_referencing(t)?.into_iter().map(|f| f.0).collect()) };
    one(&names("DESKTOP_PHOENIX_DEV")? & &names("USER_SETTINGS_PROFILES")?, "settings page title")
}

/// `_settings`: of the functions using the category table, the one that calls the page title
/// function; what it reads of the table goes to the page list's builder, and the icon table next to it.
fn sidebar(s: &Scan) -> R<Arc<Sidebar>> {
    s.memo("_settings", || {
        const KEY: &str = "USER_SETTINGS_USER_SECTION";
        let title = title_fn(s)?;
        let mut used = Vec::new();
        for text in s.strings(KEY) {
            for at in s.pointers_to(text) {
                let is = |k: i64, ok: &dyn Fn(u64) -> bool| s.qword_after(at, k).is_some_and(ok);
                if !(is(1, &|n| n == KEY.len() as u64) && is(3, &|n| n == 7) && is(6, &|n| n < 32)) { continue; }
                let users: BTreeSet<u64> = s.refs(at - 8).into_iter().filter_map(|r| s.lx_fn(r)).map(|f| f.0).collect();
                let mut bars = Vec::new();
                for u in users { if calls_in(&s.lx_body(u, None)?).any(|t| t == title) { bars.push(u); } }
                if !bars.is_empty() { used.push(bars); }
            }
        }
        let [bars] = &used[..] else { miss!("settings sidebar: expected 1 category table used by the sidebar, found {}", used.len()) };
        let [sidebar] = bars[..] else { miss!("settings sidebar: expected 1 category table used by the sidebar, found 1") };
        let ins = s.lx_body(sidebar, None)?;
        let (mut vec, mut icons) = (None, None);
        for (k, w) in ins.windows(2).enumerate() {
            let (x, next) = (&w[0], &w[1]);
            // the page list's (start, len) read from the table (its base in any register), then the
            // call that builds the list
            if vec.is_none() && x.mnemonic == "mov" {
                let pair = rmatch(r"\w+, qword ptr \[(\w+) \+ (\w+) \+ 0x30\]$", &x.op_str)
                    .is_some_and(|m| next.op_str.ends_with(&format!("[{} + {} + 0x38]", &m[1], &m[2])));
                let old = x.op_str.ends_with("+ 0x30]") && x.op_str.contains("rcx") && next.op_str.ends_with("+ 0x38]");
                if pair || old { vec = calls_in(&ins[k..ins.len().min(k + 20)]).next(); }
            }
            if icons.is_none() && x.mnemonic == "lea" && next.mnemonic == "mov" && next.op_str.ends_with("word ptr [rcx + rax*2]") {
                icons = rip_target(x);
            }
        }
        let (Some(vec), Some(icons)) = (vec, icons) else { miss!("settings sidebar: page-vec builder or icon table not found") };
        Ok(Sidebar { sidebar, vec, icons, calls: calls_in(&ins).collect() })
    })
}

/// `sym_settings_page_title`: also checks that Developer Options is the page Cinder borrows.
fn page_title(s: &Scan) -> R<u64> {
    let title = title_fn(s)?;
    if !sidebar(s)?.calls.contains(&title) { miss!("settings page title: not called by the sidebar"); }
    let ins = s.lx_body(title, None)?;
    let head = &ins[..ins.len().min(13)];
    let Some(table) = head.windows(2).find(|w| w[0].mnemonic == "lea" && w[1].mnemonic == "movsxd").and_then(|w| rip_target(&w[0])) else {
        miss!("settings page title: no jump table")
    };
    let dev = s.strings("Developer Options");
    let mut pages = Vec::new();
    for page in 0..31 {
        let Some(case) = jumps_through(s, table, page) else { miss!("settings page title: the jump table is not in the image") };
        for x in s.disasm(case, case + 0x60)?.iter().take(16) {
            if rip_target(x).is_some_and(|t| dev.contains(&t)) { pages.push(page); break; }
            if x.mnemonic == "jmp" || x.mnemonic == "ret" { break; }
        }
    }
    if pages != [BORROWED_PAGE] { miss!("settings page title: Developer Options is page {pages:?}, Cinder borrows {BORROWED_PAGE}"); }
    Ok(title)
}

/// The page switches of section.rs's functions, `movzx r, byte ptr [state + PAGE]; lea; movsxd`:
/// (function, PAGE as printed).
fn page_reads(s: &Scan) -> R<Arc<Vec<(u64, String)>>> {
    s.memo("section.rs page reads", || {
        let mut out = Vec::new();
        for f in s.crate_location_funcs(SECTION.0, SECTION.1) {
            for w in s.lx_body(f, None)?.windows(3) {
                if w[0].mnemonic == "movzx" && w[1].mnemonic == "lea" && w[2].mnemonic == "movsxd" { out.push((f, w[0].op_str.clone())); }
            }
        }
        Ok(out)
    })
}

/// `_section_page_offset`: where HostState keeps the selected page.
pub fn page_offset(s: &Scan) -> R<u64> {
    let offs = page_reads(s)?.iter().filter(|r| r.1.contains("byte ptr [r") && r.1.contains("+ 0x"))
        .filter_map(|r| parse_int(r.1.split("+ ").nth(1)?.trim_end_matches(']'))).map(|v| v as u64).collect::<Vec<_>>();
    one(offs, "settings page offset (section.rs dispatcher)")
}

/// `sym_settings_set_page`: the small function doing `mov byte ptr [rcx + PAGE], dl`.
fn set_page(s: &Scan) -> R<u64> {
    let off = crate::finders::util::le32(page_offset(s)? as i64, "settings page offset")?;
    let mut hits = BTreeSet::new();
    for at in s.find_code(&[&b"\x88\x91"[..], &off].concat()) {
        if let Some((b, e)) = s.lx_fn(at) { if e - b < 0x80 { hits.insert(b); } }
    }
    one(hits, "settings set_page")
}

/// `sym_settings_page_changed`: what set_page calls right after storing the page.
fn page_changed(s: &Scan) -> R<u64> {
    let ins = s.lx_body(set_page(s)?, None)?;
    let keyed: BTreeSet<u64> = s.funcs_referencing(PANELS)?.into_iter().map(|f| f.0).collect();
    let goes = ins.iter().filter(|x| (x.mnemonic == "call" || x.mnemonic == "jmp") && x.op_str.starts_with("0x"))
        .filter_map(|x| parse_int(&x.op_str)).map(|t| t as u64).filter(|t| keyed.contains(t));
    one(goes, "settings on_page_changed")
}

/// `_settings_prev_off`: the page on_page_changed compares the selected one with.
pub fn previous_page_offset(s: &Scan) -> R<u64> {
    let page = page_offset(s)?;
    let read = |x: &crate::dis::Ins| rmatch(r"cl, byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &x.op_str).map(|m| (m[1].to_string(), parse_int(&m[2]).unwrap() as u64));
    let mut found = BTreeSet::new();
    for (b, e) in s.funcs_referencing(PANELS)? {
        let ins = s.disasm(b, e.min(b + 0x600))?;
        for (k, x) in ins.iter().enumerate() {
            let Some((reg, off)) = read(x).filter(|_| x.mnemonic == "mov") else { continue };
            if off != page { continue; }
            found.extend(ins[k + 1..ins.len().min(k + 4)].iter().filter(|y| y.mnemonic == "cmp").filter_map(read).filter(|m| m.0 == reg).map(|m| m.1));
        }
    }
    one(found, "settings previous page (on_page_changed)")
}

/// `sym_settings_page_visible`: the sidebar's visibility filter, a leaf without unwind info.
fn page_visible(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for t in calls_in(&s.lx_body(sidebar(s)?.sidebar, None)?) {
        let Ok(ins) = s.disasm(t, t + 0x90) else { continue };
        let reads_gate = has(&ins, "shr", |o| o == "rdx, 0x30" || o == "rdx, 0x38");
        if has(&ins, "cmp", |o| o == "ecx, 0x19") && reads_gate && ins[0].mnemonic == "movabs" { hits.insert(t); }
    }
    one(hits, "settings page_visible")
}

/// `sym_settings_category_header`: the sidebar's category title.
fn category_header(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for t in calls_in(&s.lx_body(sidebar(s)?.sidebar, None)?) {
        let Some((b, e)) = s.lx_fn(t) else { continue };
        if b != t || e - b >= 0x80 { continue; }
        let ins = s.disasm(b, e)?;
        let called: BTreeSet<&str> = calls(&ins).map(|x| x.op_str.as_str()).collect();
        if has(&ins, "cmp", |o| o == "dword ptr [rdx], 1") && has(&ins, "mov", |o| o == "eax, 3") && has(&ins, "mov", |o| o == "eax, 2") && called.len() == 1 {
            hits.insert(t);
        }
    }
    one(hits, "settings category header")
}

/// `sym_settings_page_dispatch`: the settings body's switch on the page.
fn page_dispatch(s: &Scan) -> R<u64> {
    let end = format!("+ {:#x}]", page_offset(s)?);
    one(page_reads(s)?.iter().filter(|r| r.1.ends_with(&end)).map(|r| r.0), "settings body dispatcher")
}
