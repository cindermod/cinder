//! Ports `sym_icon_names` and `_linux_settings` (phxpatch.py): the Cinder category in User Settings.
//! See the Python docstring (and runtime/core/settings_entry.cpp) for what each value is.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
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
    /// Python fills its cache before raising "jump table not found", so only the first caller of
    /// `_linux_settings` sees that error; later ones get the cached values with the jump table 0.
    jump_raised: std::sync::atomic::AtomicBool,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name == "icon_names" {
        return icon_names(s);
    }
    if name == "settings_subnav" {
        return subnav(s);
    }
    if name == "settings_search_match" {
        return search_match(s);
    }
    if name == "settings_search_results" {
        return Ok(search_results(s)?.0);
    }
    let t = find(s)?;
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

/// The rows a page has under its own in the sidebar ("Overrides" and "Logging" under Developer Options), only in
/// cinder-scan: subnav(out, state, page: dl, ..), the one function with the ids of several pages' lists. It takes pages
/// from 1 and answers "none" for any other: `movzx eax, dl; ..; dec eax; cmp eax, last; ja none`.
fn subnav(s: &Scan) -> R<u64> {
    let of = |id: &str| -> R<BTreeSet<u64>> { Ok(s.funcs_referencing(id)?.into_iter().map(|f| f.0).collect()) };
    let f = one(of("us-developer-options-subnav")?.intersection(&of("us-gift-subnav")?).copied(), "settings subnav")?;
    let (b, e) = s.func_of(f)?;
    if !takes_page_from_one(&s.disasm(b, e)?) {
        miss!("settings subnav: the page argument is not recognised");
    }
    Ok(f)
}

fn takes_page_from_one(ins: &[Ins]) -> bool {
    let mut steps = ["movzx eax, dl", "dec eax", "cmp eax, ", "ja 0x"].iter().peekable();
    for x in ins.iter().take(32) {
        let line = format!("{} {}", x.mnemonic, x.op_str);
        if steps.peek().is_some_and(|want| line.starts_with(**want)) {
            steps.next();
            if steps.peek().is_none() {
                return true;
            }
        } else if line.starts_with("call") || line.starts_with('j') {
            return false;
        }
    }
    false
}

/// Whether a page stays in the sidebar while something is typed in its search box, only in cinder-scan:
/// search_match(&{state, &SmolStr query}, page: sil). The filter of the sidebar's rows asks it, then jumps to
/// page_visible: `call search_match; test al, al; je; ..; jmp visible`. It compares the query with the page's title.
fn search_match(s: &Scan) -> R<u64> {
    let t = find(s)?;
    let mut hits = BTreeSet::new();
    for at in s.rel32_sites(0xE9, t.visible) {
        let Some((b, e)) = s.lx_fn(at) else { continue };
        if e - b > 0x80 { continue; }
        let ins = s.disasm(b, e)?;
        for k in 0..ins.len().saturating_sub(2) {
            if ins[k].mnemonic != "call" || (ins[k + 1].mnemonic.as_str(), ins[k + 1].op_str.as_str()) != ("test", "al, al") || ins[k + 2].mnemonic != "je" { continue; }
            let Some(f) = parse_int(&ins[k].op_str).map(|v| v as u64) else { continue };
            let Some((fb, fe)) = s.lx_fn(f) else { continue };
            let body = s.disasm(fb, fe)?;
            let Some(as_str) = takes_state_and_query(&body) else { continue };
            let Some((ab, ae)) = s.lx_fn(as_str) else { continue };
            if fb == f && ae - ab < 0x80 && is_smol_as_str(&s.disasm(ab, ae)?) && callees(s, f)?.contains(&t.title) {
                hits.insert(f);
            }
        }
    }
    one(hits, "settings search: the check of one page")
}

/// What the search box found, only in cinder-scan: search_results(out, state, cx) and the offset of the query (a
/// SmolStr) in the state. The sidebar calls it and says "No search results found" when the byte at out + 0x61 is set:
/// `lea rdi, [rsp + O]; ..; call f; cmp byte ptr [rsp + O + 0x61], 0; je; ..; lea .., "No search results found"`.
fn search_results(s: &Scan) -> R<(u64, u64)> {
    let mut hits = BTreeSet::new();
    for (b, e) in s.funcs_referencing("No search results found")? {
        let ins = s.disasm(b, e)?;
        let texts: BTreeSet<u64> = s.strings("No search results found").into_iter().collect();
        for k in 0..ins.len() {
            if ins[k].mnemonic != "lea" || !rip_target(&ins[k]).is_some_and(|t| texts.contains(&t)) { continue; }
            let Some(f) = result_call(&ins[k.saturating_sub(60)..k]) else { continue };
            let Some((fb, fe)) = s.lx_fn(f) else { continue };
            if fb != f { continue; }
            if let Some(q) = query_offset(&s.disasm(fb, fe)?) {
                hits.insert((f, q));
            }
        }
    }
    one(hits, "settings search: the results")
}

/// `[r.. + off]` as (register, off).
fn mem(op: &str) -> Option<(String, i64)> {
    let c = rmatch(r"(?:byte ptr )?\[(r\w+) \+ (0x[0-9a-f]+)\]$", op)?;
    Some((c[1].to_string(), parse_int(&c[2])?))
}

/// The last `lea rdi, [rsp + O]; ..; call f; cmp byte ptr [rsp + O + 0x61], 0; je` of these: f.
fn result_call(ins: &[Ins]) -> Option<u64> {
    let k = (4..ins.len().saturating_sub(1)).rev().find(|&k| {
        ins[k].mnemonic == "cmp" && ins[k].op_str.starts_with("byte ptr [rsp + ") && ins[k - 1].mnemonic == "call" && ins[k + 1].mnemonic == "je"
    })?;
    let (flag, zero) = ins[k].op_str.split_once(", ")?;
    let out = ins[k - 4..k - 1].iter().find(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdi, "))?;
    let (o, x) = (mem(out.op_str.strip_prefix("rdi, ")?)?, mem(flag)?);
    (zero == "0" && o.0 == "rsp" && x.1 == o.1 + 0x61).then(|| parse_int(&ins[k - 1].op_str).map(|v| v as u64)).flatten()
}

/// The query's offset in search_results: `mov OUT, rdi; ..; cmp byte ptr [STATE + off], 0x19` (the tag of a shared text, before a clone) with
/// STATE from rsi, and `mov byte ptr [OUT + 0x60], 1` (something is searched for) next to one to [OUT + 0x61].
fn query_offset(ins: &[Ins]) -> Option<u64> {
    let head = &ins[..ins.len().min(20)];
    let copy = |from: &str| head.iter().find(|x| x.mnemonic == "mov" && x.op_str.ends_with(from)).map(|x| x.op_str.trim_end_matches(from).to_string());
    let (out, state) = (copy(", rdi")?, copy(", rsi")?);
    let off = head.iter().filter(|x| x.mnemonic == "cmp").find_map(|x| {
        let (r, o) = mem(x.op_str.strip_suffix(", 0x19")?)?;
        (r == state).then_some(o)
    })?;
    let writes = |at: &str, v: Option<&str>| ins.iter().any(|x| x.mnemonic == "mov"
        && x.op_str.strip_prefix(&format!("byte ptr [{out} + {at}], ")).is_some_and(|w| v.is_none_or(|v| v == w)));
    (writes("0x60", Some("1")) && writes("0x61", None)).then_some(off as u64)
}

pub fn search_fields(s: &Scan) -> R<Fields> {
    Ok(vec![("settings_query_off".into(), search_results(s)?.1 as i64)])
}

/// `mov X, esi; mov Y, [rdi]; mov rdi, [rdi + 8]; call f; ..; cmp byte ptr [Y + 0x60], 1`: f, which the second capture
/// goes to. The byte in the first says that something is searched for.
fn takes_state_and_query(ins: &[Ins]) -> Option<u64> {
    let k = ins.iter().take(16).position(|x| x.mnemonic == "call")?;
    let has = |p: &str| ins[..k].iter().any(|x| x.mnemonic == "mov" && rmatch(p, &x.op_str).is_some());
    let state = ins[..k].iter().find(|x| x.mnemonic == "mov" && rmatch(r"r\w+, qword ptr \[rdi\]$", &x.op_str).is_some())?.op_str.split(',').next()?;
    let typed = format!("byte ptr [{state} + 0x60], 1");
    if !ins[k..].iter().take(4).any(|x| x.mnemonic == "cmp" && x.op_str == typed) { return None; }
    (ins[k - 1].mnemonic == "mov" && ins[k - 1].op_str == "rdi, qword ptr [rdi + 8]"
        && has(r"(e[a-z]+|r\d+d), esi$"))
        .then(|| parse_int(&ins[k].op_str).map(|v| v as u64)).flatten()
}

/// SmolStr::as_str(rdi): the tag at 0 (up to 0x17: the length of the text behind it), else ptr at 8 and len at 0x10.
fn is_smol_as_str(ins: &[Ins]) -> bool {
    let has = |m: &str, p: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(p, &x.op_str).is_some());
    has("movzx", r"e\w+, byte ptr \[rdi\]$") && has("lea", r"r\w+, \[r\w+ - 0x17\]$") && has("cmp", r"r\w+, 0x18$")
        && has("mov", r"rdx, qword ptr \[r\w+ \+ 0x10\]$") && has("mov", r"rax, qword ptr \[r\w+ \+ 8\]$") && has("add", r"rax, 0x10$")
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

    let off = section_page_offset(s)?;
    let dispatch = settings_page_dispatch(s)?;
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
    // Its captures: `mov rX, rdx` then state at [rX], window at [rX + 0x18], cx at [rX + 0x20].
    let ops: Vec<(&str, &str)> = xs.iter().take(80).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    let capt = ops.iter().find(|&&(m, o)| m == "mov" && o.ends_with(", rdx")).map(|&(_, o)| o.split(',').next().unwrap());
    let ok = capt.is_some_and(|c| !c.is_empty() && ["", " + 0x18", " + 0x20"].iter().all(|d| {
        let want = format!("qword ptr [{c}{d}]");
        ops.iter().any(|&(m, o)| m == "mov" && o.ends_with(&want))
    }));
    if !ok {
        miss!("settings body dispatcher: captures {{state, .., window, cx}} not recognised");
    }

    // on_page_changed(state, cx): reads the page and compares it with the previous one.
    let (mut changed, mut prev) = (BTreeSet::new(), BTreeSet::new());
    for (f, _) in s.funcs_referencing("account_paneldata_and_privacy_panel")? {
        let (yb, ye) = s.func_of(f)?;
        let ys = s.disasm(yb, ye)?;
        for k in 0..ys.len().saturating_sub(3) {
            let y = &ys[k];
            if !((y.mnemonic == "mov" || y.mnemonic == "movzx") && y.op_str.ends_with(&tail)) { continue; }
            let reg = y.op_str.split(',').next().unwrap();
            let lead = format!("{reg},");
            for z in &ys[k + 1..k + 4] {
                if z.mnemonic == "cmp" && z.op_str.starts_with(&lead) {
                    let Some((_, rhs)) = z.op_str.split_once(", ") else { continue };
                    if let Some(m) = rmatch(r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", rhs) {
                        changed.insert(f);
                        prev.insert(parse_int(&m[2]).unwrap() as u64);
                    }
                }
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

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").map(|l| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: 0, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn search_match_and_its_query() {
        // 2.0.102170's
        const MATCH: &str = "push rbx; sub rsp, 0x148; mov ebp, esi; mov rbx, qword ptr [rdi]; mov rdi, qword ptr [rdi + 8]; \
            call 0x16764220; mov r14b, 1; cmp byte ptr [rbx + 0x60], 1";
        assert_eq!(takes_state_and_query(&ins(MATCH)), Some(0x16764220));
        for (from, to) in [("[rdi + 8]", "[rdi + 0x10]"), ("ebp, esi", "ebp, edx"), ("[rdi];", "[rsi];"), ("+ 0x60]", "+ 0x61]"), ("call 0x", "call rax; call 0x")] {
            assert_eq!(takes_state_and_query(&ins(&MATCH.replacen(from, to, 1))), None, "{from} -> {to}");
        }
        const AS_STR: &str = "mov rax, rdi; movzx edx, byte ptr [rdi]; lea rsi, [rdx - 0x17]; xor ecx, ecx; cmp rdx, 0x18; cmovae rcx, rsi; \
            test rcx, rcx; je 0x47; cmp ecx, 1; jne 0x4b; mov rdx, qword ptr [rax + 0x10]; mov rax, qword ptr [rax + 8]; ret; inc rax; ret; \
            mov rdx, qword ptr [rax + 0x10]; mov rax, qword ptr [rax + 8]; add rax, 0x10; ret";
        assert!(is_smol_as_str(&ins(AS_STR)));
        for (from, to) in [("- 0x17]", "- 0x16]"), ("rdx, 0x18", "rdx, 0x19"), ("add rax, 0x10", "add rax, 0x18")] {
            assert!(!is_smol_as_str(&ins(&AS_STR.replacen(from, to, 1))), "{from} -> {to}");
        }
    }

    #[test]
    fn search_results_and_their_query() {
        // 2.0.102170's
        const CALL: &str = "mov r12b, 1; lea rdi, [rsp + 0x1420]; mov rsi, qword ptr [rsp + 0x18]; mov rdx, qword ptr [rsp + 0x58]; \
            call 0xb09dab7; cmp byte ptr [rsp + 0x1481], 0; je 0xb0c7b52; mov r12b, 1";
        assert_eq!(result_call(&ins(CALL)), Some(0xb09dab7));
        for (from, to) in [("0x1481", "0x1480"), ("lea rdi", "lea rsi"), ("je ", "jne "), ("], 0;", "], 1;")] {
            assert_eq!(result_call(&ins(&CALL.replacen(from, to, 1))), None, "{from} -> {to}");
        }
        const RESULTS: &str = "push rbp; mov r12, rdx; mov r14, rsi; mov rbx, rdi; add rsi, 0x198; cmp byte ptr [r14 + 0x198], 0x19; je 0x40; \
            mov byte ptr [rbx + 0x60], 1; mov byte ptr [rbx + 0x61], bpl";
        assert_eq!(query_offset(&ins(RESULTS)), Some(0x198));
        for (from, to) in [("[r14", "[r13"), (", 0x19;", ", 0x18;"), ("0x60], 1", "0x60], cl"), ("[rbx + 0x61]", "[rbx + 0x62]")] {
            assert_eq!(query_offset(&ins(&RESULTS.replacen(from, to, 1))), None, "{from} -> {to}");
        }
    }

    #[test]
    fn subnav_takes_pages_from_one() {
        // 2.0.102170's
        const SUBNAV: &str = "push rbx; sub rsp, 0x1e8; mov rbx, rdi; movzx eax, dl; mov r12d, 0x20; dec eax; cmp eax, 0x1d; \
            ja 0xb09b7eb; mov r13, r8; jmp rax";
        assert!(takes_page_from_one(&ins(SUBNAV)));
        for (from, to) in [("eax, dl", "eax, sil"), ("dec eax; ", ""), ("ja 0x", "je 0x"), ("mov rbx, rdi", "call 0x1000")] {
            assert!(!takes_page_from_one(&ins(&SUBNAV.replacen(from, to, 1))), "{from} -> {to}");
        }
    }
}
