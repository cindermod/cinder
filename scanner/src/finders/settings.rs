//! Ports `sym_icon_names` and `_linux_settings` (phxpatch.py): the Cinder category in User Settings.
//! See the Python docstring (and runtime/core/settings_entry.cpp) for what each value is.
use super::util::{esc, le32, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

/// phxpatch's SETTINGS_BORROWED_PAGE: the page Cinder borrows (Developer Options).
const SETTINGS_BORROWED_PAGE: u8 = 24;
/// phxpatch's SETTINGS_SECTION_RS, as (crate, path) for `crate_location_funcs`.
const SECTION_CRATE: &str = "discord-desktop-user-settings";
const SECTION_PATH: &str = "nav/settings/user/host/section.rs";

pub struct Settings {
    pub title: u64,
    pub visible: u64,
    pub header: u64,
    pub icons: u64,
    pub dispatch: u64,
    pub changed: u64,
    pub page_off: u64,
    pub prev_off: u64,
    pub category_table: u64,
    pub jump_table: u64,
    pub keep_page: u8,
    /// The pages of the category Cinder borrows (Staff Only).
    pub staff: Vec<u8>,
    /// Python fills its cache before raising "jump table not found", so only the first caller of
    /// `_linux_settings` sees that error; later ones get the cached values with the jump table 0.
    jump_raised: std::sync::atomic::AtomicBool,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name == "icon_names" {
        return icon_names(s);
    }
    if name == "settings_page_subnav" {
        return page_subnav(s);
    }
    let t = find(s)?;
    if name == "settings_page_has_view" {
        return page_has_view(s, &t);
    }
    Ok(match name {
        "settings_page_title" => t.title,
        "settings_page_visible" => t.visible,
        "settings_category_header" => t.header,
        "settings_page_icons" => t.icons,
        "settings_page_dispatch" => t.dispatch,
        "settings_page_changed" => t.changed,
        _ => return Err(Miss::Error(format!("_linux_settings has no {name}"))),
    })
}

/// `_linux_settings(img)["fields"]`.
pub fn fields(s: &Scan) -> R<Fields> {
    let t = find(s)?;
    Ok(vec![
        ("settings_page_off".into(), t.page_off as i64),
        ("settings_prev_off".into(), t.prev_off as i64),
        ("settings_category_table".into(), t.category_table as i64),
        ("settings_jump_table".into(), t.jump_table as i64),
        ("settings_keep_page".into(), t.keep_page as i64),
    ])
}

/// `sym_icon_names`: the icon enum's variant names, from variant 1.
pub fn icon_names(s: &Scan) -> R<u64> {
    let hits = s.strings("A Accessibility Achievements Activities ");
    let Some(&h) = hits.first() else { miss!("icon_names: icon name list not found") };
    Ok(h + 2)
}

/// The settings sidebar's sub-entries, `(out: rdi, state: rsi, page: dl, window: rcx, cx: r8) -> out`, an Option: the
/// one function that names both Developer Options' own list and Appearance's (since 2.0.102218 the views of these pages
/// name their list too). Older builds list no sub-entries (Absent). It has to begin with
/// `movzx eax, dl; dec eax; cmp eax, <last page - 1>; ja <none>`, so that page 0, which Cinder asks it for, gets None.
fn page_subnav(s: &Scan) -> R<u64> {
    const LIST: &str = "us-developer-options-subnav";
    if s.strings(LIST).is_empty() {
        return Err(Miss::Absent("settings sub-entries: this build has none".into()));
    }
    let f = one(&s.string_funcs(LIST) & &s.string_funcs("us-appearance-subnav"), "settings sub-entries")?;
    let (b, e) = s.func_of(f)?;
    let ins = s.disasm(b, e.min(b + 0x80))?;
    let ops: Vec<(&str, &str)> = ins.iter().take(24).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    let page = ops.iter().position(|&o| o == ("movzx", "eax, dl"));
    let dec = ops.iter().position(|&o| o == ("dec", "eax"));
    let bound = ops.iter().position(|&(m, o)| m == "cmp" && o.strip_prefix("eax, ").and_then(parse_int)
        .is_some_and(|n| (SETTINGS_BORROWED_PAGE as i64 - 1..32).contains(&n)));
    let none = match (page, dec, bound) {
        (Some(p), Some(d), Some(c)) if p < d && d < c && ops.get(c + 1).is_some_and(|o| o.0 == "ja") => parse_int(ops[c + 1].1),
        _ => None,
    };
    let Some(none) = none else { miss!("settings sub-entries: the page's bound check is not recognised") };
    // Out of bounds: the -1 of an empty Option and the way out, no call.
    let out = s.disasm(none as u64, none as u64 + 0x30)?;
    let ret = out.iter().position(|x| x.mnemonic == "ret");
    if !ops.iter().any(|&(m, o)| m == "mov" && o.ends_with(", 0xffffffffffffffff")) || out.first().is_none_or(|x| x.mnemonic != "mov")
        || ret.is_none_or(|r| out[..r].iter().any(|x| x.mnemonic == "call" || x.mnemonic == "jmp"))
    {
        miss!("settings sub-entries: page 0 is not known to have none");
    }
    Ok(b)
}

/// `_linux_settings(img)`, cached like Python's (see `jump_raised`).
pub fn find(s: &Scan) -> R<Arc<Settings>> {
    let t = s.memo("_linux_settings", || search(s))?;
    if t.jump_table == 0 && !t.jump_raised.swap(true, std::sync::atomic::Ordering::SeqCst) {
        miss!("settings body dispatcher: jump table not found");
    }
    Ok(t)
}

/// `_callees(img, func)`: targets of the direct `call 0x..` in the function covering `func`.
fn callees(s: &Scan, func: u64) -> R<BTreeSet<u64>> {
    let Some((b, e)) = s.lx_fn(func) else { return Ok(BTreeSet::new()) };
    Ok(s.disasm(b, e)?.iter()
        .filter(|x| x.mnemonic == "call" && x.op_str.starts_with("0x"))
        .filter_map(|x| parse_int(&x.op_str).map(|v| v as u64))
        .collect())
}

/// The functions with a panic Location in host/section.rs, as (start, end): the `funcs` both
/// `_section_page_offset` and `sym_settings_page_dispatch` collect from `_qwords`.
fn section_funcs(s: &Scan) -> R<Vec<(u64, u64)>> {
    s.crate_location_funcs(SECTION_CRATE, SECTION_PATH).into_iter().map(|b| s.func_of(b)).collect()
}

/// `movzx ..., byte ptr [r.. + off]; lea; movsxd` at `k`.
fn is_dispatch_at(ins: &[Ins], k: usize) -> bool {
    ins[k].mnemonic == "movzx" && ins[k + 1].mnemonic == "lea" && ins[k + 2].mnemonic == "movsxd"
}

/// The selected page's offset and the body dispatcher, from their code alone: in 2.0.102253 nothing names host/section.rs
/// any more. on_page_changed says the offset (`remembered_page`); the dispatcher is the one function that jumps by the
/// page there and has the captures of its closure (`has_captures`).
pub fn page_and_dispatch(s: &Scan) -> R<(u64, u64)> {
    let mut offs = BTreeSet::new();
    for f in name_the_panels(s)? {
        for g in with_callers_if_names(s, f)? { offs.extend(remembered_page(&s.lx_body(g, None)?)); }
    }
    let off = one(offs, "settings page offset (on_page_changed)")?;
    let tail = format!("+ {off:#x}]");
    let mut hits = BTreeSet::new();
    let pattern = r"\x0f\xb6[\x80-\xbf]\x24?".to_string() + &esc(&le32(off as i64, "settings page offset")?) + r"[\x48\x4c]\x8d";
    for &f in s.lx_scan(&pattern, None, None).keys() {
        let ins = s.lx_body(f, None)?;
        if has_captures(&ins) && (0..ins.len().saturating_sub(2)).any(|k| is_dispatch_at(&ins, k) && ins[k].op_str.ends_with(&tail)) { hits.insert(f); }
    }
    Ok((off, one(hits, "settings body dispatcher (a jump by the page, with its captures)")?))
}

/// The functions with the names of the panels.
fn name_the_panels(s: &Scan) -> R<Vec<u64>> {
    Ok(s.funcs_referencing("account_paneldata_and_privacy_panel")?.into_iter().map(|f| f.0).collect())
}

/// `f`, or its callers where `f` only gives a panel's name.
fn with_callers_if_names(s: &Scan, f: u64) -> R<BTreeSet<u64>> {
    if !is_name_of_page(&s.lx_body(f, None)?) { return Ok(BTreeSet::from([f])); }
    Ok(s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect())
}

/// Where a function keeps the page it compares with the one of the last time, and then writes over that:
/// `mov r, byte ptr [state + page]; cmp r, byte ptr [state + previous]; je; ..; mov byte ptr [state + previous], r`.
fn remembered_page(ins: &[Ins]) -> BTreeSet<u64> {
    let mut out = BTreeSet::new();
    for (k, w) in ins.windows(3).enumerate() {
        if w[0].mnemonic != "mov" || w[1].mnemonic != "cmp" || w[2].mnemonic != "je" { continue; }
        let Some(page) = rmatch(r"(\w+), byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &w[0].op_str) else { continue };
        let Some(prev) = rmatch(r"(\w+), (byte ptr \[(r\w+) \+ 0x[0-9a-f]+\])$", &w[1].op_str) else { continue };
        if page[1] != prev[1] || page[2] != prev[3] { continue; }
        let keeps = format!("{}, {}", &prev[2], &prev[1]);
        if ins[k + 3..].iter().take(3).any(|x| x.mnemonic == "mov" && x.op_str == keeps) { out.insert(parse_int(&page[3]).unwrap() as u64); }
    }
    out
}

/// The body dispatcher's captures: `mov rX, rdx`, then state at [rX], window at [rX + 0x18], cx at [rX + 0x20].
fn has_captures(ins: &[Ins]) -> bool {
    let ops: Vec<(&str, &str)> = ins.iter().take(80).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    let capt = ops.iter().find(|&&(m, o)| m == "mov" && o.ends_with(", rdx")).map(|&(_, o)| o.split(',').next().unwrap());
    capt.is_some_and(|c| !c.is_empty() && ["", " + 0x18", " + 0x20"].iter().all(|d| {
        let want = format!("qword ptr [{c}{d}]");
        ops.iter().any(|&(m, o)| m == "mov" && o.ends_with(&want))
    }))
}

/// `_section_page_offset(img)`: the selected page's offset in HostState, from the body dispatcher.
fn section_page_offset(s: &Scan) -> R<u64> {
    let mut offs = BTreeSet::new();
    for (b, e) in section_funcs(s)? {
        let ins = s.disasm(b, e)?;
        for k in 0..ins.len().saturating_sub(2) {
            let x = &ins[k];
            if is_dispatch_at(&ins, k) && x.op_str.contains("byte ptr [r") && x.op_str.contains("+ 0x") {
                // int(x.op_str.split("+ ")[1].rstrip("]"), 16)
                let piece = x.op_str.split("+ ").nth(1).unwrap_or("").trim_end_matches(']');
                let Some(v) = parse_int(piece) else {
                    miss!("settings page offset: cannot read {:?}", x.op_str)
                };
                offs.insert(v as u64);
            }
        }
    }
    one(offs, "settings page offset (section.rs dispatcher)")
}

/// `sym_settings_page_dispatch(img)`: the settings body dispatcher (host/section.rs).
fn settings_page_dispatch(s: &Scan) -> R<u64> {
    let off = section_page_offset(s)?;
    let tail = format!("+ {off:#x}]");
    let mut hits = BTreeSet::new();
    for (b, e) in section_funcs(s)? {
        let ins = s.disasm(b, e)?;
        for k in 0..ins.len().saturating_sub(2) {
            if is_dispatch_at(&ins, k) && ins[k].op_str.ends_with(&tail) {
                hits.insert(b);
            }
        }
    }
    one(hits, "settings body dispatcher")
}

/// The case of jump table `jt` for `page`: `(jt + i32 [jt + 4 * page]) & 0xFFFFFFFF`.
fn case_of(s: &Scan, jt: u64, page: u8) -> u64 {
    let r = s.img.read(jt + 4 * page as u64, 4);
    let d = if r.len() == 4 { i32::from_le_bytes(r[..4].try_into().unwrap()) } else { 0 };
    ((jt as i64 + d as i64) as u64) & 0xFFFF_FFFF
}

/// Whether one of the first 16 instructions of `case` refers to a string in `set`.
fn case_names(s: &Scan, case: u64, set: &BTreeSet<u64>) -> R<bool> {
    let xs = s.disasm(case, case + 0x60)?;
    Ok(xs.iter().take(16).any(|x| rip_target(x).is_some_and(|t| set.contains(&t))))
}

/// `has(views, &page) -> bool`: what User Settings asks to know whether a page is drawn by a view of its own
/// (then the body dispatcher is not called). 2.0.102218 has such views for the staff pages, whose cases in the
/// dispatcher are the empty one all these pages share (Account's, page 1). Before, the dispatcher draws them.
fn page_has_view(s: &Scan, t: &Settings) -> R<u64> {
    if t.jump_table == 0 { miss!("settings_page_has_view: no jump table"); }
    if !t.staff.iter().any(|&p| case_of(s, t.jump_table, p) == case_of(s, t.jump_table, 1)) {
        return Err(Miss::Absent("settings_page_has_view: the body dispatcher draws the staff pages".into()));
    }
    let bodies = &s.string_funcs("us-sidebar-native") & &s.string_funcs("dom-user-settings");
    let body = one(bodies, "settings_page_has_view: functions that draw User Settings")?;
    let mut hits = BTreeSet::new();
    for f in asked_for_a_view(&s.lx_body(body, None)?) {
        if is_lookup(&s.lx_body(f, None)?) && s.lx_callers(f).len() == 1 { hits.insert(f); }
    }
    one(hits, "settings_page_has_view")
}

/// The functions `ins` asks `f(&self.views, &page)` and, if they say yes, the settings `[vtable + 0x38](page)`;
/// further on it passes the struct with the views in it (at + 0x48, or + 0x50 on Canary 2.0.102347) to the function
/// that makes the page's view.
fn asked_for_a_view(ins: &[Ins]) -> Vec<u64> {
    let mut out = Vec::new();
    for (k, x) in ins.iter().enumerate() {
        let tested = |k: usize| ins.get(k + 1).is_some_and(|y| y.mnemonic == "test" && y.op_str == "al, al")
            && ins.get(k + 2).is_some_and(|y| y.mnemonic == "je");
        if x.mnemonic != "call" || !tested(k) { continue; }
        let Some(f) = x.op_str.strip_prefix("0x").and_then(|h| u64::from_str_radix(h, 16).ok()) else { continue };
        let args = &ins[k.saturating_sub(4)..k];
        if !args.iter().any(|y| y.mnemonic == "mov" && y.op_str == "byte ptr [rsi], al") { continue; }
        let Some(views) = args.iter().filter(|y| y.mnemonic == "lea")
            .find_map(|y| rmatch(r"rdi, \[(r\w+) \+ (0x[0-9a-f]+)\]$", &y.op_str)) else { continue };
        let Some(asks) = (k + 1..ins.len().min(k + 20)).find(|&j| ins[j].mnemonic == "call") else { continue };
        if rmatch(r"qword ptr \[r\w+ \+ 0x38\]$", &ins[asks].op_str).is_none() || !tested(asks) { continue; }
        let Some(views_at) = parse_int(&views[2]) else { continue };
        let of = [0x48, 0x50].map(|in_it| format!("rsi, [{} + {:#x}]", &views[1], views_at - in_it));
        if ins[asks..].iter().any(|y| y.mnemonic == "lea" && of.contains(&y.op_str)) { out.push(f); }
    }
    out
}

/// A hash map's `contains_key(rdi: &map, rsi: &key) -> bool`: false for an empty map (its count is at + 0x18).
fn is_lookup(ins: &[Ins]) -> bool {
    let is = |k: usize, m: &str, o: &str| ins.get(k).is_some_and(|x| x.mnemonic == m && (o.is_empty() || x.op_str == o));
    is(0, "cmp", "qword ptr [rdi + 0x18], 0") && is(1, "je", "")
        && (2..ins.len()).any(|k| is(k, "xor", "eax, eax") && is(k + 1, "ret", ""))
}

/// Where the previous page is that `ins` compares the current one (its operand ends with `tail`) with:
/// `mov r, byte ptr [state + page]` and, within three instructions, `cmp r, byte ptr [state + previous]`.
fn previous_page(ins: &[Ins], tail: &str) -> BTreeSet<u64> {
    let mut prev = BTreeSet::new();
    for (k, y) in ins.iter().enumerate() {
        if !((y.mnemonic == "mov" || y.mnemonic == "movzx") && y.op_str.ends_with(tail)) { continue; }
        let lead = format!("{}, ", y.op_str.split(',').next().unwrap());
        for z in ins[k + 1..].iter().take(3).filter(|z| z.mnemonic == "cmp") {
            let Some(rhs) = z.op_str.strip_prefix(&lead) else { continue };
            if let Some(m) = rmatch(r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", rhs) { prev.insert(parse_int(&m[2]).unwrap() as u64); }
        }
    }
    prev
}

/// A leaf that gives a page's name: `movzx eax, dil` in its head, a jump table, no calls.
fn is_name_of_page(ins: &[Ins]) -> bool {
    ins.iter().take(3).any(|x| x.mnemonic == "movzx" && x.op_str == "eax, dil")
        && ins.iter().any(|x| x.mnemonic == "movsxd") && !ins.iter().any(|x| x.mnemonic == "call")
}

fn search(s: &Scan) -> R<Settings> {
    let a: BTreeSet<u64> = s.funcs_referencing("DESKTOP_PHOENIX_DEV")?.into_iter().map(|f| f.0).collect();
    let b: BTreeSet<u64> = s.funcs_referencing("USER_SETTINGS_PROFILES")?.into_iter().map(|f| f.0).collect();
    let title = one(a.intersection(&b).copied(), "settings page title")?;
    // title(out, page: sil): `movzx eax, sil; lea rcx, [rip + table]; movsxd` into 31 cases.
    let (tb, te) = s.func_of(title)?;
    let ins = s.disasm(tb, te)?;
    let mut jt = None;
    for k in 0..ins.len().min(12) {
        if ins[k].mnemonic == "lea" && k + 1 < ins.len() && ins[k + 1].mnemonic == "movsxd" {
            jt = rip_target(&ins[k]);
            break;
        }
    }
    let Some(jt) = jt else { miss!("settings page title: no jump table") };
    let dev: BTreeSet<u64> = s.strings("Developer Options").into_iter().collect();
    if !case_names(s, case_of(s, jt, SETTINGS_BORROWED_PAGE), &dev)? {
        miss!("settings page title: page {SETTINGS_BORROWED_PAGE} is not Developer Options");
    }

    // The sidebar: calls title and reads the category table (first entry keyed USER_SETTINGS_USER_SECTION).
    let key = "USER_SETTINGS_USER_SECTION";
    let secs = s.qword_sections();
    let mut tables = Vec::new();
    for srva in s.strings(key) {
        for at in s.qword_hits(srva) {
            let (sec, size) = *secs.iter().find(|(a, n)| at >= *a && at < a + n).unwrap();
            let end = sec + size;
            // q[:-1] == want, then q[i + 1] == len(key) and i + 6 < len(q) and q[i + 3] == 7 and q[i + 6] < 32
            if at + 16 > end { continue; }
            if s.qword(at + 8) == key.len() as u64 && at + 56 <= end && s.qword(at + 24) == 7 && s.qword(at + 48) < 32 {
                tables.push(at - 8);
            }
        }
    }
    let mut found = Vec::new();
    for &t in &tables {
        for r in s.refs(t) {
            let Some((f, _)) = s.lx_fn(r) else { continue };
            if callees(s, f)?.contains(&title) {
                found.push((t, f));
            }
        }
    }
    let nt = found.iter().map(|x| x.0).collect::<BTreeSet<_>>().len();
    let nf = found.iter().map(|x| x.1).collect::<BTreeSet<_>>().len();
    if nt != 1 || nf != 1 {
        miss!("settings sidebar: expected 1 category table read by the sidebar, found {}", found.len());
    }
    let (table, sidebar) = found[0];
    // Staff Only (holds Developer Options) must be among its six entries.
    let mut pages: Vec<Vec<u8>> = Vec::new();
    for k in 0..6u64 {
        let e = table + 0x40 * k;
        let (pp, n) = (s.qword(e + 0x30), s.qword(e + 0x38));
        pages.push(if n < 32 { s.img.read(pp, n).into_owned() } else { Vec::new() });
    }
    let Some(staff) = pages.iter().find(|p| p.contains(&SETTINGS_BORROWED_PAGE)) else {
        miss!("settings sidebar: no category holds Developer Options")
    };
    // The staff page Cinder leaves alone: the one whose title case names "Experiments".
    let exp: BTreeSet<u64> = s.strings("Experiments").into_iter().collect();
    let mut keep = Vec::new();
    for &pg in staff {
        if pg != SETTINGS_BORROWED_PAGE && case_names(s, case_of(s, jt, pg), &exp)? {
            keep.push(pg);
        }
    }
    if keep.len() != 1 {
        miss!("settings sidebar: expected 1 Experiments page among {:?}, found {:?}", staff, keep);
    }

    let (mut visible, mut header, mut icons) = (BTreeSet::new(), BTreeSet::new(), BTreeSet::<Option<u64>>::new());
    for t in callees(s, sidebar)? {
        let Some((b, e)) = s.lx_fn(t) else { continue };
        if e - b > 0x200 { continue; }
        let xs = s.disasm(b, e)?;
        let ops: Vec<(&str, &str)> = xs.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
        let has = |m: &str, o: &str| ops.iter().any(|&p| p == (m, o));
        // page_visible(page: dil, gates: rsi) -> bool
        if !ops.is_empty() && ops[0].0 == "movabs" && ops.iter().any(|&(m, o)| m == "cmp" && o.ends_with(", 0x19"))
            && (has("shr", "rsi, 0x38") || has("shr", "rsi, 0x30"))
        {
            visible.insert(t);
        }
        // header(out, &Category): kind 3 or 2 at [out], text at out + 8.
        if has("cmp", "dword ptr [rsi], 1") && has("mov", "eax, 3") && has("mov", "eax, 2")
            && ops.iter().filter(|p| p.0 == "call").map(|p| p.1).collect::<BTreeSet<_>>().len() == 1
        {
            header.insert(t);
        }
        // icon(page) = table[page]
        if xs.len() == 4 && ops[0] == ("movzx", "eax, dil") && xs[1].mnemonic == "lea"
            && ops[2] == ("movzx", "eax, word ptr [rcx + rax*2]") && ops[3].0 == "ret"
        {
            icons.insert(rip_target(&xs[1]));
        }
    }
    if icons.is_empty() {
        icons = inline_icons(s, sidebar, title)?;
    }

    let (off, dispatch) = if section_funcs(s)?.is_empty() { page_and_dispatch(s)? } else { (section_page_offset(s)?, settings_page_dispatch(s)?) };
    let tail = format!("+ {off:#x}]");
    let (db, de) = s.func_of(dispatch)?;
    let xs = s.disasm(db, de)?;
    let mut jump = None;
    for k in 0..xs.len().saturating_sub(2) {
        if is_dispatch_at(&xs, k) && xs[k].op_str.ends_with(&tail) {
            jump = rip_target(&xs[k + 1]);
            break;
        }
    }
    if !has_captures(&xs) {
        miss!("settings body dispatcher: captures {{state, .., window, cx}} not recognised");
    }

    // on_page_changed(state, cx): reads the page and compares it with the previous one.
    let (mut changed, mut prev) = (BTreeSet::new(), BTreeSet::new());
    let named = name_the_panels(s)?;
    for &f in &named {
        for p in previous_page(&s.lx_body(f, None)?, &tail) { changed.insert(f); prev.insert(p); }
    }
    // 2.0.102218 has the names of the panels in a function of their own, `name(page) -> &str`: on_page_changed
    // is the one of its callers that compares the pages.
    if changed.is_empty() {
        for &f in &named {
            if !is_name_of_page(&s.lx_body(f, None)?) { continue; }
            for (g, _) in s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).collect::<BTreeSet<_>>() {
                for p in previous_page(&s.lx_body(g, None)?, &tail) { changed.insert(g); prev.insert(p); }
            }
        }
    }
    let visible = one(visible, "settings page_visible")?;
    let header = one(header, "settings category header")?;
    let Some(icons) = one(icons, "settings page icons")? else { miss!("settings page icons: no table address") };
    let changed = one(changed, "settings on_page_changed")?;
    let prev = one(prev, "settings previous page")?;
    Ok(Settings {
        title, visible, header, icons, dispatch, changed,
        page_off: off, prev_off: prev, category_table: table, jump_table: jump.unwrap_or(0), keep_page: keep[0],
        staff: staff.clone(),
        jump_raised: std::sync::atomic::AtomicBool::new(false),
    })
}

/// `_lx_inline_icons(img, sidebar, title)`: the icon table where the sidebar reads it itself
/// (2.0.102033): right after a call of title, `movzx eax, <the page it passed in esi>;
/// lea rcx, [rip + icons]; movzx r, word ptr [rcx + rax*2]`.
fn inline_icons(s: &Scan, sidebar: u64, title: u64) -> R<BTreeSet<Option<u64>>> {
    let (b, e) = s.func_of(sidebar)?;
    let ins = s.disasm(b, e)?;
    let want = format!("{title:#x}");
    let mut found = BTreeSet::new();
    for k in 0..ins.len().saturating_sub(3) {
        if ins[k].mnemonic != "call" || ins[k].op_str != want {
            continue;
        }
        let page = ins[k.saturating_sub(4)..k].iter().rev()
            .find(|y| y.mnemonic == "movzx" && y.op_str.starts_with("esi, byte ptr ["))
            .and_then(|y| y.op_str.split_once(", ").map(|(_, p)| p.to_string()));
        let Some(page) = page else { continue };
        let (a, l, c) = (&ins[k + 1], &ins[k + 2], &ins[k + 3]);
        if a.mnemonic == "movzx" && a.op_str == format!("eax, {page}") && l.mnemonic == "lea"
            && l.op_str.starts_with("rcx, [rip") && c.mnemonic == "movzx"
            && rmatch(r"\w+, word ptr \[rcx \+ rax\*2\]$", &c.op_str).is_some()
        {
            found.insert(rip_target(l));
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &str) -> Vec<Ins> {
        lines.lines().enumerate().map(|(k, l)| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: k as u64, size: 1, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }

    #[test]
    fn the_previous_page_is_what_the_page_is_compared_with() {
        let tail = "[r12 + 0x3c8]";
        // 2.0.102218's on_page_changed.
        let ins = "call 0x100\nmov bl, byte ptr [r12 + 0x3c8]\ncmp bl, byte ptr [r12 + 0x1e0]\nje 0x200";
        assert_eq!(previous_page(&code(ins), tail), BTreeSet::from([0x1e0]));
        assert!(previous_page(&code(&ins.replace("cmp bl", "cmp cl")), tail).is_empty());
        assert!(previous_page(&code(&ins.replace("byte ptr [r12 + 0x1e0]", "0x12")), tail).is_empty());
        assert!(previous_page(&code(&ins.replace("+ 0x3c8", "+ 0x3d0")), tail).is_empty());
    }

    #[test]
    fn the_page_is_what_is_kept_for_the_next_time() {
        let ins = "mov bl, byte ptr [r12 + 0x3c8]\ncmp bl, byte ptr [r12 + 0x1e0]\nje 0x200\nmovzx eax, bl\nmov byte ptr [r12 + 0x1e0], bl";
        assert_eq!(remembered_page(&code(ins)), BTreeSet::from([0x3c8]));
        assert!(remembered_page(&code(&ins.replace("[r12 + 0x1e0], bl", "[r12 + 0x1e8], bl"))).is_empty());     // kept elsewhere
        assert!(remembered_page(&code(&ins.replace("cmp bl, byte ptr [r12", "cmp bl, byte ptr [r13"))).is_empty());
        assert!(remembered_page(&code(&ins.replace("je 0x200\n", ""))).is_empty());
    }

    #[test]
    fn the_dispatcher_has_the_captures_of_its_closure() {
        let ins = "mov r14, rdx\nmov r12, qword ptr [r14]\nmov rdi, qword ptr [r14 + 0x18]\nmov r13, qword ptr [r14 + 0x20]";
        assert!(has_captures(&code(ins)));
        assert!(!has_captures(&code(&ins.replace("+ 0x18", "+ 0x10"))));
        assert!(!has_captures(&code(&ins.replace("rdx", "rsi"))));
    }

    #[test]
    fn the_names_of_the_pages_come_from_a_leaf() {
        let leaf = "mov edx, 0xd\nmovzx eax, dil\nlea rcx, [rip - 0x9a71985]\nmovsxd rax, dword ptr [rcx + rax*4]\nadd rax, rcx\njmp rax";
        assert!(is_name_of_page(&code(leaf)));
        assert!(is_name_of_page(&code(leaf.split_once('\n').unwrap().1)));
        assert!(!is_name_of_page(&code(&format!("{leaf}\ncall 0x100"))));
        assert!(!is_name_of_page(&code(&leaf.replace("eax, dil", "eax, byte ptr [rdi]"))));
    }

    // 2.0.102218: the function that draws User Settings.
    const BODY: &str = "mov al, byte ptr [rsp + 0x491]\nlea rsi, [rsp + 0x60]\nmov byte ptr [rsi], al\n\
        lea rdi, [rbx + 0xe8]\ncall 0x700\ntest al, al\nje 0x900\nmov rcx, qword ptr [rbx + 0x138]\n\
        movzx esi, byte ptr [rsp + 0x491]\ncall qword ptr [rcx + 0x38]\ntest al, al\nje 0x980\n\
        lea rsi, [rbx + 0xa0]\ncall 0x800";

    #[test]
    fn user_settings_ask_whether_a_page_has_a_view() {
        assert_eq!(asked_for_a_view(&code(BODY)), [0x700]);
        assert_eq!(asked_for_a_view(&code(&BODY.replace("[rbx + 0xe8]", "[rbx + 0xf0]"))), [0x700]);   // Canary 2.0.102347
        for (what, with) in [
            ("mov byte ptr [rsi], al\n", ""),                       // not a page
            ("[rcx + 0x38]", "[rcx + 0x40]"),                       // something else is asked
            ("lea rsi, [rbx + 0xa0]", "lea rsi, [rbx + 0xa8]"),     // not the same views
            ("test al, al\nje 0x900", "mov rdi, rax\nje 0x900"),    // no yes or no
        ] {
            assert!(BODY.contains(what));
            assert!(asked_for_a_view(&code(&BODY.replace(what, with))).is_empty(), "{what}");
        }
    }

    #[test]
    fn a_lookup_says_no_for_an_empty_map() {
        let f = "cmp qword ptr [rdi + 0x18], 0\nje 0x100\npush rbp\ncall 0x200\nret\nxor eax, eax\nret";
        assert!(is_lookup(&code(f)));
        assert!(!is_lookup(&code(&f.replace("+ 0x18", "+ 0x10"))));
        assert!(!is_lookup(&code(&f.replace("xor eax, eax\n", ""))));
    }
}
