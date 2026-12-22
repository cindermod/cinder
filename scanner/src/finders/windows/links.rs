//! Ports the link finders (phxpatch.py): AlwaysTrust's checks of a clicked link, NoMaskedUrlPaste's
//! paste hook, NoUnblockToJump's check before a jump, and the handler for discord:// links.
use super::{callee, callees, callers, calls_in, has, is, naming, small};
use crate::dis::Ins;
use crate::finders::util::{one, parse_int, rmatch, Miss, Scan, DESKTOP, R};
use crate::image::find_all;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "masked_link_paste" => paste(s),
        "masked_link_domain_trusted" => Ok(domain(s)?.0),
        "masked_link_domain_trusted_ret" => Ok(domain(s)?.1[0]),
        "masked_link_domain_trusted_ret2" => match domain(s)?.1.get(1) {
            Some(&r) => Ok(r),
            None => Err(Miss::Absent("getOnClick calls the trusted domain check once on this build".into())),
        },
        "masked_link_download_warning" => download_warning(s),
        "masked_link_download_ret" => match download_call_ret(s, get_on_click(s)?, download_warning(s)?)? {
            Some(r) => Ok(r),
            None => miss!("getOnClick's call of the suspicious download check is not in its expected shape"),
        },
        "masked_link_download_attachment_ret" => match download_call_ret(s, attachment_classifier(s)?, download_warning(s)?)? {
            Some(r) => Ok(r),
            None => miss!("the attachment classifier's call of the suspicious download check is not in its expected shape"),
        },
        "jump_rejection_for_message" => jump_rejection(s),
        "deep_link_open" => deep_link_open(s),
        _ => Err(Miss::Error(format!("the links group has no {name}"))),
    }
}

/// Where the function keeps its first argument: the one `mov R, rcx` among its first 24 instructions.
fn keeps_rcx(ins: &[Ins]) -> Option<String> {
    let kept: Vec<_> = ins.iter().take(24).filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(r"(r\w+), rcx$", &x.op_str).map(|m| m[1].to_string())).collect();
    <[String; 1]>::try_from(kept).ok().map(|[r]| r)
}

// ---------------------------------------------------------------- a masked link pasted over text

/// The format "[{}]({})" as Rust packs it.
const TEMPLATE: &[u8] = b"\x01[\xc0\x02](\xc0\x01)\x00";
/// The vtable thunk before the hook: it drops its self (rdx) and passes the other five arguments on.
const THUNK: &[(&str, &str)] = &[
    ("push", "rsi"), ("sub", "rsp, 0x30"), ("mov", "rax, r9"), ("mov", "rdx, r8"), ("mov", "rsi, rcx"), ("mov", "r9, qword ptr [rsp + 0x60]"),
    ("mov", "rcx, qword ptr [rsp + 0x68]"), ("mov", "qword ptr [rsp + 0x20], rcx"), ("mov", "rcx, rsi"), ("mov", "r8, rax"), ("call", ""),
    ("mov", "rax, rsi"), ("add", "rsp, 0x30"), ("pop", "rsi"), ("ret", ""),
];

/// `_masked_link_paste`: masked(out, selection, pasted) -> Option<String>, the text editor's hook for a
/// link pasted over a selection: the function using the template that asks one parser about both texts
/// and can answer None. Only a thunk in a vtable calls it.
fn paste(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for f in find_all(s.img.rodata_bytes(), s.img.rdata().0, TEMPLATE).into_iter().flat_map(|t| s.refs(t)).filter_map(|r| s.lx_fn(r)).map(|r| r.0).collect::<BTreeSet<_>>() {
        let ins = s.lx_body(f, None)?;
        if !has(&ins[..ins.len().min(12)], "mov", |o| o == "rsi, rcx") || !has(&ins, "mov", |o| o == "qword ptr [rsi], 0xffffffffffffffff") { continue; }
        let rets: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "ret").collect();
        let [ret] = rets[..] else { continue };
        if !has(&ins[ret.saturating_sub(8)..ret], "mov", |o| o == "rax, rsi") { continue; }
        let mut checked: BTreeMap<u64, usize> = BTreeMap::new();
        for (k, x) in ins.iter().enumerate() {
            let Some(t) = callee(x) else { continue };
            if has(&ins[k + 1..ins.len().min(k + 4)], "cmp", |o| o.starts_with("qword ptr [rbp") && o.ends_with(", -1")) { *checked.entry(t).or_default() += 1; }
        }
        if checked.into_values().collect::<Vec<_>>() == [2] { hits.insert(f); }
    }
    let f = one(hits, "masked_link_paste: the paste-a-link hook (format!(\"[{}]({})\"))")?;
    let thunks: Vec<u64> = callers(s, f).into_iter().collect();
    let [thunk] = thunks[..] else { miss!("masked_link_paste: expected one caller, a thunk with no direct callers, found {thunks:x?}") };
    if !callers(s, thunk).is_empty() { miss!("masked_link_paste: expected one caller, a thunk with no direct callers, found {thunks:x?}"); }
    let ins = s.lx_body(thunk, None)?;
    if ins.len() != THUNK.len() || !ins.iter().zip(THUNK).all(|(x, t)| x.mnemonic == t.0 && (t.0 == "call" || x.op_str == t.1)) {
        miss!("masked_link_paste: the thunk at {thunk:#x} does not pass (out, selection, pasted) as five arguments");
    }
    Ok(f)
}

// ---------------------------------------------------------------- a clicked link

/// `_get_on_click`: chat::links' getOnClick, which sorts a clicked link into what is done with it.
fn get_on_click(s: &Scan) -> R<u64> { one(naming(s, "getOnClick")?, "getOnClick") }

/// `sym_masked_link_download_warning`: markup's check(out, url, url_len) for a file that can run code:
/// of the functions with a panic Location in suspicious_download.rs, the one getOnClick calls that
/// answers None as -1 in out's first qword.
fn download_warning(s: &Scan) -> R<u64> {
    let r = s.memo("_masked_link_download", || {
        let goc = get_on_click(s)?;
        let mut hits = Vec::new();
        for f in s.location_funcs_any("external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/markup/src\\suspicious_download.rs") {
            if !callers(s, f).contains(&goc) { continue; }
            let ins = s.lx_body(f, None)?;
            let Some(r) = keeps_rcx(&ins) else { continue };
            if has(&ins, "mov", |o| o == format!("qword ptr [{r}], 0xffffffffffffffff")) && has(&ins, "mov", |o| o == format!("rax, {r}")) { hits.push(f); }
        }
        one(hits, "suspicious download check")
    })?;
    Ok(*r)
}

/// `_download_call_ret`: where the function's one call of the check returns to, when its out is set just
/// before (`lea rcx, [M]` or `mov rcx, R`) and the same out is tested for None within the next 8
/// instructions: `cmp qword ptr [out], -1`, or its first qword loaded and then compared (2.0.101321).
fn download_call_ret(s: &Scan, f: u64, check: u64) -> R<Option<u64>> {
    let ins = s.lx_body(f, None)?;
    let sites: Vec<usize> = (0..ins.len()).filter(|&k| callee(&ins[k]) == Some(check)).collect();
    let [k] = sites[..] else { return Ok(None) };
    let mut out = None;
    for x in ins[k.saturating_sub(6)..k].iter().rev() {
        let m = &x.op_str;
        if x.mnemonic == "lea" && m.starts_with("rcx, [") { out = Some(m[5..].to_string()); break; }
        if x.mnemonic == "mov" && rmatch(r"rcx, r\w+$", m).is_some() { out = Some(format!("[{}]", &m[5..])); break; }
        if m.starts_with("rcx") || x.mnemonic == "call" { return Ok(None); }
    }
    let Some(out) = out else { return Ok(None) };
    let (mut at, mut loaded) = (BTreeSet::from([out.clone()]), BTreeSet::new());
    for x in &ins[k + 1..ins.len().min(k + 9)] {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        if x.mnemonic == "cmp" && src == "-1" && (dst == format!("qword ptr {out}") || loaded.contains(dst)) { return Ok(Some(ins[k].address + ins[k].size as u64)); }
        if x.mnemonic == "lea" && src == out { at.insert(format!("[{dst}]")); }
        else if x.mnemonic == "mov" && src.strip_prefix("qword ptr ").is_some_and(|m| at.contains(m)) { loaded.insert(dst.to_string()); }
    }
    Ok(None)
}

/// `_attachment_classifier`: the small function an attachment link's click calls that calls the check.
fn attachment_classifier(s: &Scan) -> R<u64> {
    let check = download_warning(s)?;
    let mut hits = BTreeSet::new();
    for f in naming(s, "attachment link: URL refresh failed")? {
        for t in callees(s, f)? { if small(s, t, 0x100).is_some() && callees(s, t)?.contains(&check) { hits.insert(t); } }
    }
    one(hits, "attachment link classifier")
}

/// `_masked_link_trusted`: the trusted-protocol check, trusted(ctx, url, url_len), which getOnClick asks
/// right after testing whether the scheme is http(s). Not hooked: it leads to the domain check.
fn protocol(s: &Scan, goc: u64) -> R<u64> {
    let ins = s.lx_body(goc, None)?;
    // after the call at k: (nop) `mov r, eax`, or 2.0.102033 `mov [rbp + x], eax` or `.., al`
    let result = |k: usize| {
        let k = if ins.get(k + 1).is_some_and(|x| x.mnemonic == "nop") { k + 2 } else { k + 1 };
        ins.get(k).filter(|x| x.mnemonic == "mov" && (x.op_str.ends_with(", eax") || x.op_str.ends_with(", al"))).map(|_| k)
    };
    // the bool a call returned: in al, or where it was stored
    let tests = |stored: &Ins, test: &Ins| is(test, "test", "al, al") || (test.mnemonic == "cmp" && stored.op_str.strip_suffix(", al").is_some_and(|m| test.op_str == format!("{m}, 0")));
    let mut hits = BTreeSet::new();
    for k in (0..ins.len()).filter(|&k| callee(&ins[k]).is_some()) {
        let Some(j) = result(k) else { continue };
        if j + 2 >= ins.len() || !tests(&ins[j], &ins[j + 1]) || ins[j + 2].mnemonic != "je" { continue; }
        let Some(n) = (j + 3..ins.len().min(j + 9)).find(|&n| ins[n].mnemonic == "call") else { continue };
        let Some(f) = callee(&ins[n]) else { continue };
        if result(n).is_some() && is_protocol_check(s, f, goc)? { hits.insert(f); }
    }
    one(hits, "trusted link protocol check")
}

/// `_masked_link_trusted_shape`: a small function whose third call's answer it returns, with two
/// callers: getOnClick, and the dialog's save, which does nothing when the protocol is trusted.
fn is_protocol_check(s: &Scan, f: u64, goc: u64) -> R<bool> {
    let Some((b, e)) = small(s, f, 0x100) else { return Ok(false) };
    let ins = s.disasm(b, e)?;
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").collect();
    if calls.len() < 3 || !has(&ins, "mov", |o| o == "eax, ebx") || ins.last().unwrap().mnemonic != "ret" { return Ok(false); }
    let k = calls[2] + 1;
    let k = if ins.get(k).is_some_and(|x| x.mnemonic == "nop") { k + 1 } else { k };
    if !ins.get(k).is_some_and(|x| is(x, "mov", "bl, al")) { return Ok(false); }
    let mut others = callers(s, f);
    if !others.remove(&goc) || others.len() != 1 { return Ok(false); }
    let Some((b, e)) = s.lx_fn(others.pop_first().unwrap()).filter(|r| r.1 - r.0 <= 0x100) else { return Ok(false) };
    let save = s.disasm(b, e)?;
    let at = save.iter().position(|x| callee(x) == Some(f));
    Ok(at.is_some_and(|k| save.get(k + 1).is_some_and(|x| is(x, "test", "al, al")) && save.get(k + 2).is_some_and(|x| x.mnemonic == "jne")))
}

/// `_masked_link_domain`: (the trusted-domain check, where getOnClick's one or two calls of it return
/// to). The two dialogs save their choice through sibling functions with the same callers; the
/// domain's asks this check first, and getOnClick calls it too.
fn domain(s: &Scan) -> R<Arc<(u64, Vec<u64>)>> {
    s.memo("_masked_link_domain", || {
        let goc = get_on_click(s)?;
        let mut saves = callers(s, protocol(s, goc)?);
        saves.remove(&goc);
        let save = one(saves, "trusted protocol save")?;
        let confirm = callers(s, save);
        if confirm.is_empty() { miss!("the trusted protocol save has no callers"); }
        let click = s.lx_body(goc, None)?;
        let asked: BTreeSet<u64> = calls_in(&click).collect();
        // after the call at k: (nop) (in getOnClick, a jmp to) `test al, al; jne`
        let tested = |ins: &[Ins], k: usize, follow: bool| {
            let mut k = if ins.get(k + 1).is_some_and(|x| x.mnemonic == "nop") { k + 2 } else { k + 1 };
            if let Some(x) = ins.get(k).filter(|x| follow && x.mnemonic == "jmp" && x.op_str.starts_with("0x")) {
                let to = parse_int(&x.op_str).map(|t| t as u64);
                k = ins.iter().position(|y| Some(y.address) == to).unwrap_or(ins.len());
            }
            ins.get(k).is_some_and(|x| is(x, "test", "al, al")) && ins.get(k + 1).is_some_and(|x| x.mnemonic == "jne")
        };
        let mut shared: Option<BTreeSet<u64>> = None;
        for &c in &confirm { let n = callees(s, c)?; shared = Some(shared.map_or_else(|| n.clone(), |m| &m & &n)); }
        let mut found = BTreeSet::new();
        for f in shared.unwrap_or_default().into_iter().filter(|&f| f != save) {
            let Some((b, e)) = small(s, f, 0x80) else { continue };
            if callers(s, f) != confirm { continue; }
            let ins = s.disasm(b, e)?;
            found.extend((0..ins.len()).filter(|&k| tested(&ins, k, false)).filter_map(|k| callee(&ins[k])).filter(|t| asked.contains(t)));
        }
        let f = one(found, "trusted domain check")?;
        let sites: Vec<usize> = (0..click.len()).filter(|&k| callee(&click[k]) == Some(f)).collect();
        if !(1..=2).contains(&sites.len()) || !sites.iter().all(|&k| tested(&click, k, true)) { miss!("getOnClick's calls of the trusted domain check are not in their expected shape ({})", sites.len()); }
        Ok((f, sites.into_iter().map(|k| click[k].address + click[k].size as u64).collect()))
    })
}

// ---------------------------------------------------------------- jumps and deep links

/// `sym_jump_rejection_for_message`: for_message(out, store, message), which answers why a jump to a
/// message is refused: a function that nav/pins.rs calls with that shape.
fn jump_rejection(s: &Scan) -> R<u64> {
    let mut called = BTreeSet::new();
    for f in s.location_funcs_any(&format!("{DESKTOP}discord-desktop-chat/src\\nav\\pins.rs")) { called.extend(callees(s, f)?); }
    let mut hits = Vec::new();
    for t in called { if rejects_jumps(s, t)? { hits.push(t); } }
    one(hits, "the jump rejection check")
}

/// `_jump_rejection_shape`: it writes exactly the tags of Allowed, Blocked and Ignored to its result,
/// tests the author's spammer flag and returns the result's address. Another tag would be a reason
/// added, which would move them.
fn rejects_jumps(s: &Scan, f: u64) -> R<bool> {
    let Some((b, e)) = s.lx_fn(f).filter(|r| r.1 - r.0 <= 0x2000) else { return Ok(false) };
    let ins = s.disasm(b, e)?;
    let Some(r) = keeps_rcx(&ins) else { return Ok(false) };
    let mut tags = BTreeSet::new();
    for (k, x) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "movabs") {
        let Some(m) = rmatch(r"(\w+), 0x80000000000000([0-9a-f]{2})$", &x.op_str) else { continue };
        if has(&ins[k + 1..ins.len().min(k + 3)], "mov", |o| o == format!("qword ptr [{r}], {}", &m[1])) { tags.insert(m[2].to_string()); }
    }
    let spammer = ins.iter().any(|x| matches!(x.mnemonic.as_str(), "and" | "test") && x.op_str.ends_with(", 0x100000"));
    Ok(tags.iter().map(String::as_str).eq(["00", "01", "02"]) && spammer && has(&ins, "mov", |o| o == format!("rax, {r}")))
}

/// `sym_deep_link_open`: open(url, len, App*): the launch handler's callee that calls the dispatcher of
/// discord:// links.
fn deep_link_open(s: &Scan) -> R<u64> {
    let dispatch = s.string_funcs("deep link: nothing in the app");
    if dispatch.len() != 1 { miss!("deep link dispatcher: {} functions", dispatch.len()); }
    let dispatch = dispatch.into_iter().next().unwrap();
    let launch = s.string_funcs("a background launch: the app stays");
    if launch.is_empty() { miss!("deep link: no launch handler"); }
    let mut called = BTreeSet::new();
    for f in launch { called.extend(callees(s, f)?); }
    let hits: Vec<u64> = callers(s, dispatch).intersection(&called).copied().collect();
    let [f] = hits[..] else { miss!("deep link open: {hits:x?}") };
    if small(s, f, 0x200).is_none() { miss!("deep link open: {f:#x} is not the dispatcher's wrapper"); }
    Ok(f)
}
