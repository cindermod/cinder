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
    let named: Vec<u64> = s.funcs_referencing("account_paneldata_and_privacy_panel")?.into_iter().map(|f| f.0).collect();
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
    fn the_names_of_the_pages_come_from_a_leaf() {
        let leaf = "mov edx, 0xd\nmovzx eax, dil\nlea rcx, [rip - 0x9a71985]\nmovsxd rax, dword ptr [rcx + rax*4]\nadd rax, rcx\njmp rax";
        assert!(is_name_of_page(&code(leaf)));
        assert!(is_name_of_page(&code(leaf.split_once('\n').unwrap().1)));
        assert!(!is_name_of_page(&code(&format!("{leaf}\ncall 0x100"))));
        assert!(!is_name_of_page(&code(&leaf.replace("eax, dil", "eax, byte ptr [rdi]"))));
    }
}
